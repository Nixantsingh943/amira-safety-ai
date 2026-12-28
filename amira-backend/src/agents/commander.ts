import crypto from 'node:crypto';
import {
  appendTraceStep,
  createIncidentState,
  getIncidentState,
  transitionIncidentPhase,
  updateIncidentState,
} from './incidentState';
import { withTimeout } from './resilience';
import { runTriageAgent } from './triageAgent';
import { runDispatchAgent } from './dispatchAgent';
import { runForensicAgent } from './forensicAgent';
import {
  IncidentState,
  OrchestrateIncidentInput,
  SimulationFlags,
} from './types';

/**
 * Supervisor / Orchestrator ("AMIRA Incident Commander")
 * Coordinates state transitions across TriageAgent -> DispatchAgent -> ForensicAgent
 * with explicit per-agent timeouts, persisted Redis state, and graceful degradation.
 */
export async function orchestrateIncident(
  input: OrchestrateIncidentInput
): Promise<IncidentState> {
  const tStart = Date.now();
  await createIncidentState(input);

  await appendTraceStep({
    sosId: input.sosId,
    agent: 'Commander',
    inputSummary: `Incident initiated via ${input.triggerSource} (${input.reason})`,
    decision: 'Persisted initial IncidentState in Redis -> routing to TriageAgent',
    toolName: 'initialize_incident_state',
    toolInput: {
      sosId: input.sosId,
      triggerSource: input.triggerSource,
      guardianCount: input.guardians.length,
      simulation: input.simulation ?? null,
    },
    toolOutput: { phase: 'TRIAGE' },
    latencyMs: 2,
    status: 'ok',
  });

  // ── Phase 1: Triage & Risk Agent ─────────────────────────────────────────
  let state = (await transitionIncidentPhase(input.sosId, 'TRIAGE'))!;
  let risk;
  try {
    risk = await withTimeout(runTriageAgent(state), 4000, 'TriageAgent');
  } catch (err) {
    // Fail-safe guardrail: if TriageAgent times out, assume CRITICAL & escalate immediately
    risk = {
      riskLevel: 'CRITICAL' as const,
      confidence: 0.75,
      reasoning: 'TriageAgent exceeded 4s timeout guardrail; defaulting to CRITICAL escalation.',
      recommendedAction: 'IMMEDIATE_ESCALATE' as const,
      signalsDetected: ['triage_timeout_failsafe'],
      evaluatedBy: 'deterministic_fallback' as const,
    };
    await appendTraceStep({
      sosId: input.sosId,
      agent: 'Commander',
      inputSummary: 'TriageAgent timeout guardrail tripped',
      decision: 'Failsafe -> escalating as CRITICAL immediately',
      toolName: 'supervisor_triage_failsafe',
      toolInput: { timeoutMs: 4000 },
      toolOutput: risk,
      latencyMs: Date.now() - tStart,
      status: 'fallback',
      errorReason: err instanceof Error ? err.message : 'Triage timeout',
    });
  }

  state = (await updateIncidentState(input.sosId, { riskAssessment: risk }))!;

  if (risk.recommendedAction === 'SILENT_CHECK_IN') {
    await transitionIncidentPhase(input.sosId, 'SILENT_CHECK_IN');
    await appendTraceStep({
      sosId: input.sosId,
      agent: 'Commander',
      inputSummary: `Triage returned LOW risk (${risk.confidence})`,
      decision: 'Routing to SILENT_CHECK_IN before guardian dispatch',
      toolName: 'route_state_transition',
      toolInput: { riskLevel: risk.riskLevel, recommendedAction: risk.recommendedAction },
      toolOutput: { nextPhase: 'SILENT_CHECK_IN' },
      latencyMs: 1,
      status: 'ok',
    });
    return (await getIncidentState(input.sosId))!;
  }

  // ── Phase 2: Dispatch & Fallback Agent ───────────────────────────────────
  state = (await transitionIncidentPhase(input.sosId, 'DISPATCH'))!;
  await appendTraceStep({
    sosId: input.sosId,
    agent: 'Commander',
    inputSummary: `Triage=${risk.riskLevel} (${risk.confidence} conf)`,
    decision: 'Routing to DispatchAgent for multi-channel guardian escalation',
    toolName: 'route_state_transition',
    toolInput: { from: 'TRIAGE', to: 'DISPATCH', riskLevel: risk.riskLevel },
    toolOutput: { guardianCount: state.guardians.length },
    latencyMs: 1,
    status: 'ok',
  });

  const dispatchOutcome = await withTimeout(
    runDispatchAgent(state, risk, input.simulation),
    12_000,
    'DispatchAgent'
  ).catch(async (err) => {
    await appendTraceStep({
      sosId: input.sosId,
      agent: 'Commander',
      inputSummary: 'DispatchAgent exceeded 12s supervisor SLA',
      decision: 'Transitioning to DEGRADED while preserving live GPS tracking',
      toolName: 'supervisor_dispatch_timeout',
      toolInput: { timeoutMs: 12_000 },
      toolOutput: { degraded: true },
      latencyMs: 12_000,
      status: 'failed',
      errorReason: err instanceof Error ? err.message : 'Dispatch timeout',
    });
    return null;
  });

  if (dispatchOutcome) {
    state = (await updateIncidentState(input.sosId, { dispatchOutcome }))!;
  }

  // ── Phase 3: Forensic Intelligence Agent ─────────────────────────────────
  state = (await transitionIncidentPhase(input.sosId, 'FORENSIC'))!;
  await appendTraceStep({
    sosId: input.sosId,
    agent: 'Commander',
    inputSummary: `Dispatch channels: ${dispatchOutcome?.channelsSucceeded.join(', ') || 'degraded'}`,
    decision: 'Routing to ForensicAgent for audio/transcript/GPS correlation',
    toolName: 'route_state_transition',
    toolInput: { from: 'DISPATCH', to: 'FORENSIC' },
    toolOutput: { trailPoints: state.trail.length },
    latencyMs: 1,
    status: 'ok',
  });

  const forensicSummary = await withTimeout(
    runForensicAgent(state, input.simulation),
    10_000,
    'ForensicAgent'
  ).catch(async (err) => {
    await appendTraceStep({
      sosId: input.sosId,
      agent: 'Commander',
      inputSummary: 'ForensicAgent timeout',
      decision: 'Continuing live tracking in ACTIVE_MONITORING',
      toolName: 'supervisor_forensic_timeout',
      toolInput: { timeoutMs: 10_000 },
      toolOutput: { status: 'degraded' },
      latencyMs: 10_000,
      status: 'fallback',
      errorReason: err instanceof Error ? err.message : 'Forensic timeout',
    });
    return null;
  });

  if (forensicSummary) {
    await updateIncidentState(input.sosId, { forensicSummary });
  }

  await transitionIncidentPhase(
    input.sosId,
    dispatchOutcome ? 'ACTIVE_MONITORING' : 'DEGRADED'
  );

  await appendTraceStep({
    sosId: input.sosId,
    agent: 'Commander',
    inputSummary: 'All specialized agents completed initial emergency pass',
    decision: `Pipeline stabilized in ${dispatchOutcome ? 'ACTIVE_MONITORING' : 'DEGRADED'}`,
    toolName: 'complete_orchestration_cycle',
    toolInput: { sosId: input.sosId },
    toolOutput: {
      totalOrchestrationMs: Date.now() - tStart,
      finalPhase: dispatchOutcome ? 'ACTIVE_MONITORING' : 'DEGRADED',
    },
    latencyMs: Date.now() - tStart,
    status: dispatchOutcome?.whatsappFallbackUsed ? 'fallback' : 'ok',
  });

  return (await getIncidentState(input.sosId))!;
}

/**
 * Isolated Judge / Demo Sandbox Simulation:
 * Creates a realistic incident with a multi-point GPS trail and forces SMS
 * failure by default so judges see autonomous WhatsApp fallback live.
 */
export async function runJudgeSimulation(options: {
  scenario?: SimulationFlags['scenario'];
  forceSmsFailure?: boolean;
  latitude?: number;
  longitude?: number;
}): Promise<IncidentState> {
  const scenario = options.scenario ?? 'forced_sms_failure';
  const forceSmsFailure =
    options.forceSmsFailure ?? scenario === 'forced_sms_failure';

  const sosId = `sim_${crypto.randomUUID().slice(0, 10)}`;
  const shareToken = crypto.randomBytes(20).toString('hex');
  const now = Date.now();
  const baseLat = options.latitude ?? 28.596944;
  const baseLng = options.longitude ?? 77.201444;

  const initialTrail = [
    { lat: baseLat - 0.0012, lng: baseLng - 0.0011, speed: 1.3, heading: 42, batteryPct: 18, timestamp: now - 45_000 },
    { lat: baseLat - 0.0006, lng: baseLng - 0.0005, speed: 1.5, heading: 45, batteryPct: 18, timestamp: now - 25_000 },
    { lat: baseLat, lng: baseLng, speed: 11.2, heading: 52, batteryPct: 17, timestamp: now },
  ];

  const reason =
    scenario === 'safe_walk_anomaly'
      ? 'Safe Walk Deviation + Speed Spike (Sandbox)'
      : scenario === 'silent_fake_call'
        ? 'Silent Fake Call Mute Hold (Sandbox)'
        : 'Voice Distress "Bachao" + Forced SMS Outage (Sandbox)';

  return orchestrateIncident({
    sosId,
    uid: 'judge_sandbox_user',
    shareToken,
    userName: 'AMIRA (Judge Demo)',
    userPhone: '+916307724525',
    reason,
    triggerSource:
      scenario === 'safe_walk_anomaly'
        ? 'SAFE_WALK_ANOMALY'
        : scenario === 'silent_fake_call'
          ? 'SILENT_FAKE_CALL'
          : 'VOICE_DISTRESS',
    telemetry: {
      latitude: baseLat,
      longitude: baseLng,
      speedMs: 11.2,
      headingDeg: 52,
      accuracyMeters: 12,
      batteryPct: 17,
      localHour: 22,
      routeDeviationMeters: scenario === 'safe_walk_anomaly' ? 185 : 40,
      stationarySeconds: 0,
      audioPeakDb: 89,
      matchedKeywords: ['bachao', 'help'],
      timestamp: now,
    },
    guardians: [
      { name: 'Mom (Sandbox)', phone: '+916307724525' },
      { name: 'Sister (Sandbox)', phone: '+916307724525' },
    ],
    initialTrail,
    simulation: {
      enabled: true,
      forceSmsFailure,
      scenario,
    },
  });
}
