import OpenAI from 'openai';
import { appendTraceStep } from './incidentState';
import { withTimeout } from './resilience';
import { IncidentState, RiskAssessment, RiskLevel } from './types';
import { extractThreatKeywords } from '../workers/forensicsWorker';

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

/**
 * Agent 1: Triage & Risk Agent
 * Evaluates kinematic, environmental, trigger-source, and acoustic/keyword signals
 * to produce a structured RiskAssessment and escalation decision.
 */
export async function runTriageAgent(state: IncidentState): Promise<RiskAssessment> {
  const t0 = Date.now();
  const { telemetry, triggerSource, reason } = state;

  // Tool 1: Deterministic Kinematic & Environmental Signal Scoring
  const signals: string[] = [];
  let score = 0;

  if (
    triggerSource === 'MANUAL_SOS' ||
    triggerSource === 'SILENT_FAKE_CALL' ||
    triggerSource === 'JUDGE_SIMULATION'
  ) {
    score += 55;
    signals.push(`explicit_trigger:${triggerSource}`);
  } else if (triggerSource === 'FALL' || triggerSource === 'VOICE_DISTRESS') {
    score += 50;
    signals.push(`sensor_distress:${triggerSource}`);
  } else if (triggerSource === 'SHAKE') {
    score += 38;
    signals.push('accelerometer_shake');
  } else if (triggerSource === 'SAFE_WALK_ANOMALY') {
    score += 30;
    signals.push('safe_walk_anomaly');
  }

  const isNight = telemetry.localHour >= 20 || telemetry.localHour < 6;
  if (isNight) {
    score += 15;
    signals.push(`night_hours:${telemetry.localHour}:00`);
  }

  if (telemetry.batteryPct !== null && telemetry.batteryPct <= 20) {
    score += 12;
    signals.push(`critical_battery:${telemetry.batteryPct}%`);
  }

  if ((telemetry.routeDeviationMeters ?? 0) > 120) {
    score += 20;
    signals.push(`route_deviation:${Math.round(telemetry.routeDeviationMeters!)}m`);
  }

  if ((telemetry.stationarySeconds ?? 0) >= 180) {
    score += 15;
    signals.push(`prolonged_stop:${telemetry.stationarySeconds}s`);
  }

  if (telemetry.speedMs !== null && telemetry.speedMs > 9.5) {
    score += 18;
    signals.push(`high_speed_spike:${Math.round(telemetry.speedMs * 3.6)}kmh`);
  }

  const kinematicToolOutput = {
    kinematicScore: score,
    isNight,
    signals,
    speedKmh: telemetry.speedMs !== null ? Math.round(telemetry.speedMs * 3.6) : 0,
    batteryPct: telemetry.batteryPct,
  };

  await appendTraceStep({
    sosId: state.sosId,
    agent: 'TriageAgent',
    inputSummary: `Evaluating ${triggerSource} (${reason}) at ${telemetry.latitude.toFixed(4)}, ${telemetry.longitude.toFixed(4)}`,
    decision: `Kinematic & environmental risk baseline = ${score}/100 (${signals.length} signals)`,
    toolName: 'evaluate_kinematics_and_environment',
    toolInput: {
      triggerSource,
      batteryPct: telemetry.batteryPct,
      localHour: telemetry.localHour,
      speedMs: telemetry.speedMs,
      routeDeviationMeters: telemetry.routeDeviationMeters ?? 0,
      stationarySeconds: telemetry.stationarySeconds ?? 0,
    },
    toolOutput: kinematicToolOutput,
    latencyMs: Math.max(1, Date.now() - t0),
    status: 'ok',
  });

  // Tool 2: Acoustic & Multilingual Keyword Signal Check
  const tAcoustic = Date.now();
  const reasonKeywords = extractThreatKeywords(reason);
  const allKeywords = Array.from(
    new Set([...(telemetry.matchedKeywords ?? []), ...reasonKeywords])
  );
  const highDecibels = (telemetry.audioPeakDb ?? 0) >= 82;

  if (allKeywords.length > 0) {
    score += 25;
    signals.push(`keywords:${allKeywords.join(',')}`);
  }
  if (highDecibels) {
    score += 15;
    signals.push(`acoustic_spike:${telemetry.audioPeakDb}dB`);
  }

  await appendTraceStep({
    sosId: state.sosId,
    agent: 'TriageAgent',
    inputSummary: `Inspecting acoustic peak (${telemetry.audioPeakDb ?? 'N/A'} dB) & keywords`,
    decision:
      allKeywords.length > 0 || highDecibels
        ? `Distress markers detected (${allKeywords.join(', ') || `${telemetry.audioPeakDb}dB`})`
        : 'No pre-trigger acoustic spike attached yet; deferring full audio scan to ForensicAgent',
    toolName: 'classify_acoustic_signals',
    toolInput: {
      audioPeakDb: telemetry.audioPeakDb ?? null,
      matchedKeywords: allKeywords,
    },
    toolOutput: {
      keywordHits: allKeywords,
      highDecibels,
      updatedRiskScore: Math.min(100, score),
    },
    latencyMs: Math.max(1, Date.now() - tAcoustic),
    status: 'ok',
  });

  // Determine deterministic baseline assessment
  const normalizedScore = Math.min(100, score);
  const riskLevel: RiskLevel =
    normalizedScore >= 70 ? 'CRITICAL' : normalizedScore >= 40 ? 'ELEVATED' : 'LOW';
  const confidence = Number(Math.min(0.99, 0.55 + normalizedScore / 220).toFixed(2));
  const recommendedAction =
    riskLevel === 'LOW' && triggerSource === 'SAFE_WALK_ANOMALY'
      ? 'SILENT_CHECK_IN'
      : 'IMMEDIATE_ESCALATE';

  let reasoning = `Risk ${riskLevel} (${normalizedScore}/100) driven by: ${
    signals.join(', ') || triggerSource
  }.`;
  let evaluatedBy: RiskAssessment['evaluatedBy'] = 'deterministic_fallback';

  // Optional bounded-latency LLM refinement (1500ms hard cap, falls back seamlessly)
  if (openai) {
    const tLlm = Date.now();
    try {
      const completion = await withTimeout(
        openai.chat.completions.create({
          model: 'gpt-4o-mini',
          temperature: 0.1,
          max_tokens: 90,
          messages: [
            {
              role: 'system',
              content:
                'You are AMIRA Triage Agent. Summarize the risk in 1-2 crisp sentences based strictly on the provided signals. Never downgrade a CRITICAL or MANUAL_SOS trigger.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                triggerSource,
                riskLevel,
                normalizedScore,
                signals,
              }),
            },
          ],
        }),
        1500,
        'triage_llm_reasoning'
      );
      const llmText = completion.choices[0]?.message?.content?.trim();
      if (llmText) {
        reasoning = llmText;
        evaluatedBy = 'deterministic+llm';
      }
      await appendTraceStep({
        sosId: state.sosId,
        agent: 'TriageAgent',
        inputSummary: `LLM risk narrative synthesis for ${riskLevel}`,
        decision: `Confirmed ${recommendedAction} with ${confidence} confidence`,
        toolName: 'synthesize_triage_reasoning',
        toolInput: { riskLevel, signals },
        toolOutput: { reasoning, evaluatedBy },
        latencyMs: Math.max(1, Date.now() - tLlm),
        status: 'ok',
      });
    } catch (err) {
      await appendTraceStep({
        sosId: state.sosId,
        agent: 'TriageAgent',
        inputSummary: 'LLM risk synthesis timed out or failed; invoking deterministic guardrail',
        decision: `Fallback to deterministic risk assessment (${riskLevel} -> ${recommendedAction})`,
        toolName: 'synthesize_triage_reasoning',
        toolInput: { riskLevel, signals },
        toolOutput: { reasoning, evaluatedBy: 'deterministic_fallback' },
        latencyMs: Math.max(1, Date.now() - tLlm),
        status: 'fallback',
        errorReason: err instanceof Error ? err.message : 'LLM unavailable',
      });
    }
  }

  return {
    riskLevel,
    confidence,
    reasoning,
    recommendedAction,
    signalsDetected: signals,
    evaluatedBy,
  };
}
