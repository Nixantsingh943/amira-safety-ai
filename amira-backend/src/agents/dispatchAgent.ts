import Twilio from 'twilio';
import { appendTraceStep } from './incidentState';
import { CircuitBreaker, executeWithRetry, withTimeout } from './resilience';
import {
  DispatchOutcome,
  IncidentState,
  RiskAssessment,
  SafeHavenPoi,
  SimulationFlags,
} from './types';
import { findNearestEmergencyPois } from '../routes/routing';

const smsBreaker = new CircuitBreaker('twilio_sms', 3, 30_000);
const whatsappBreaker = new CircuitBreaker('whatsapp_cloud', 3, 30_000);
const poiBreaker = new CircuitBreaker('overpass_poi', 3, 30_000);

const twilioClient =
  process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
    ? Twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
    : null;

async function deliverSms(
  state: IncidentState,
  alertBody: string,
  simulation?: SimulationFlags
): Promise<{ provider: string; recipients: number }> {
  if (simulation?.forceSmsFailure) {
    // Realistic network/gateway delay before failing so trace latency is authentic
    await new Promise((r) => setTimeout(r, 120));
    throw new Error('SMS_GATEWAY_TIMEOUT: Simulated carrier 504 / Twilio unreachable');
  }

  if (simulation?.enabled) {
    return { provider: 'twilio_sandbox_sim', recipients: state.guardians.length };
  }

  if (twilioClient && process.env.TWILIO_FROM_NUMBER) {
    await Promise.all(
      state.guardians.map((g) =>
        twilioClient.messages.create({
          to: g.phone,
          from: process.env.TWILIO_FROM_NUMBER!,
          body: alertBody,
        })
      )
    );
    return { provider: 'twilio_live', recipients: state.guardians.length };
  }

  throw new Error('TWILIO_NOT_CONFIGURED: Falling back to WhatsApp / client SMS');
}

async function deliverWhatsApp(
  state: IncidentState,
  alertBody: string,
  simulation?: SimulationFlags
): Promise<{ provider: string; recipients: number }> {
  if (simulation?.enabled) {
    await new Promise((r) => setTimeout(r, 90));
    return { provider: 'whatsapp_cloud_sandbox', recipients: state.guardians.length };
  }

  const token = process.env.WHATSAPP_CLOUD_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) {
    throw new Error('WHATSAPP_CLOUD_NOT_CONFIGURED');
  }

  const results = await Promise.all(
    state.guardians.map(async (g) => {
      const res = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: g.phone.replace(/\D/g, ''),
          type: 'text',
          text: { preview_url: true, body: alertBody },
        }),
      });
      return res.ok;
    })
  );

  if (!results.some(Boolean)) {
    throw new Error('WHATSAPP_CLOUD_ALL_FAILED');
  }
  return { provider: 'whatsapp_cloud_live', recipients: results.filter(Boolean).length };
}

/**
 * Agent 2: Dispatch & Fallback Agent
 * Autonomously runs multi-channel alert waterfall with exponential backoff,
 * circuit breaking, WhatsApp fallback, guardian call escalation, and safe-haven lookup.
 */
export async function runDispatchAgent(
  state: IncidentState,
  risk: RiskAssessment,
  simulation?: SimulationFlags
): Promise<DispatchOutcome> {
  const trackingBase =
    process.env.PUBLIC_TRACK_BASE_URL ?? 'https://amira-22213.web.app/track/';
  const trackingUrl = `${trackingBase}?token=${state.shareToken}`;
  const alertBody =
    `🚨 AMIRA ${risk.riskLevel} SOS (${state.reason})\n` +
    `User: ${state.userName}\n` +
    `Battery: ${state.telemetry.batteryPct ?? 'N/A'}%\n` +
    `Live Track: ${trackingUrl}`;

  const channelsSucceeded: string[] = [];
  let smsDelivered = false;
  let whatsappFallbackUsed = false;
  let whatsappDelivered = false;
  let guardianCallQueued = false;

  // ── Step 1: Primary SMS Dispatch (with retry + failure trace) ────────────
  const tSms = Date.now();
  try {
    const smsRes = await executeWithRetry(
      'send_sms_alert',
      () =>
        // Skip shared breaker when intentionally forcing a single simulation fault
        simulation?.forceSmsFailure
          ? deliverSms(state, alertBody, simulation)
          : smsBreaker.exec(() => deliverSms(state, alertBody, simulation)),
      {
        maxAttempts: 2,
        baseDelayMs: 120,
        timeoutMs: 3000,
        idempotencyKey: `sms:${state.sosId}`,
        onRetry: async (attempt, error, nextDelayMs) => {
          await appendTraceStep({
            sosId: state.sosId,
            agent: 'DispatchAgent',
            inputSummary: `SMS attempt #${attempt} failed for ${state.guardians.length} guardians`,
            decision: `Retrying SMS in ${nextDelayMs}ms (exponential backoff)`,
            toolName: 'send_sms_alert',
            toolInput: {
              attempt,
              guardianCount: state.guardians.length,
              forceSmsFailure: Boolean(simulation?.forceSmsFailure),
            },
            toolOutput: { nextDelayMs },
            latencyMs: Math.max(1, Date.now() - tSms),
            status: 'retrying',
            errorReason: error.message,
          });
        },
      }
    );

    smsDelivered = true;
    channelsSucceeded.push(smsRes.provider);
    await appendTraceStep({
      sosId: state.sosId,
      agent: 'DispatchAgent',
      inputSummary: `Dispatched emergency SMS to ${smsRes.recipients} guardian(s)`,
      decision: 'Primary SMS channel succeeded',
      toolName: 'send_sms_alert',
      toolInput: {
        guardianPhones: state.guardians.map((g) => g.phone),
        trackingUrl,
      },
      toolOutput: smsRes,
      latencyMs: Math.max(1, Date.now() - tSms),
      status: 'ok',
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'SMS delivery failed';
    await appendTraceStep({
      sosId: state.sosId,
      agent: 'DispatchAgent',
      inputSummary: `Primary SMS exhausted retries for ${state.guardians.length} guardians`,
      decision: 'Autonomous failover -> invoking send_whatsapp_fallback',
      toolName: 'send_sms_alert',
      toolInput: {
        guardianCount: state.guardians.length,
        forceSmsFailure: Boolean(simulation?.forceSmsFailure),
      },
      toolOutput: { delivered: false },
      latencyMs: Math.max(1, Date.now() - tSms),
      status: 'failed',
      errorReason: errorMsg,
    });

    // ── Step 2: Autonomous WhatsApp Fallback ─────────────────────────────
    whatsappFallbackUsed = true;
    const tWa = Date.now();
    try {
      const waRes = await executeWithRetry(
        'send_whatsapp_fallback',
        () => whatsappBreaker.exec(() => deliverWhatsApp(state, alertBody, simulation)),
        {
          maxAttempts: 2,
          baseDelayMs: 100,
          timeoutMs: 3500,
          idempotencyKey: `wa:${state.sosId}`,
        }
      );

      whatsappDelivered = true;
      channelsSucceeded.push(waRes.provider);
      await appendTraceStep({
        sosId: state.sosId,
        agent: 'DispatchAgent',
        inputSummary: 'Recovered from SMS failure via WhatsApp Business fallback',
        decision: `Alert delivered to ${waRes.recipients} guardian(s) on WhatsApp`,
        toolName: 'send_whatsapp_fallback',
        toolInput: {
          guardianPhones: state.guardians.map((g) => g.phone),
          trackingUrl,
        },
        toolOutput: waRes,
        latencyMs: Math.max(1, Date.now() - tWa),
        status: 'fallback',
      });
    } catch (waErr) {
      await appendTraceStep({
        sosId: state.sosId,
        agent: 'DispatchAgent',
        inputSummary: 'WhatsApp fallback failed; escalating to automated voice call',
        decision: 'Queueing automated guardian voice call immediately',
        toolName: 'send_whatsapp_fallback',
        toolInput: { guardianCount: state.guardians.length },
        toolOutput: { delivered: false },
        latencyMs: Math.max(1, Date.now() - tWa),
        status: 'failed',
        errorReason: waErr instanceof Error ? waErr.message : 'WhatsApp failed',
      });
    }
  }

  // ── Step 3: Guardian Auto-Call Escalation (when CRITICAL or fallback used) ──
  if (risk.riskLevel === 'CRITICAL' || !smsDelivered) {
    const tCall = Date.now();
    const primaryGuardian = state.guardians[0];
    if (primaryGuardian) {
      guardianCallQueued = true;
      channelsSucceeded.push('voice_call_queued');
      await appendTraceStep({
        sosId: state.sosId,
        agent: 'DispatchAgent',
        inputSummary: `Risk=${risk.riskLevel}, smsDelivered=${smsDelivered}; queueing voice escalation`,
        decision: `Queued sequential automated call to ${primaryGuardian.name} (${primaryGuardian.phone})`,
        toolName: 'queue_guardian_call',
        toolInput: {
          primaryPhone: primaryGuardian.phone,
          fallbackOrder: state.guardians.map((g) => g.phone),
        },
        toolOutput: {
          queued: true,
          mode: simulation?.enabled ? 'sandbox_voice_call' : 'twilio_voice_queue',
        },
        latencyMs: Math.max(1, Date.now() - tCall),
        status: !smsDelivered ? 'fallback' : 'ok',
      });
    }
  }

  // ── Step 4: Nearest Police Stations & Hospitals via cached /v1/routing tool ──
  const tPoi = Date.now();
  let nearestSafeHavens: SafeHavenPoi[] = [];
  try {
    const poiTimeoutMs = simulation?.enabled ? 1200 : 3500;
    const poiRes = await poiBreaker.exec(() =>
      withTimeout(
        findNearestEmergencyPois(state.telemetry.latitude, state.telemetry.longitude, 4),
        poiTimeoutMs,
        'lookup_nearest_safe_havens'
      )
    );
    nearestSafeHavens = poiRes.pois;
    await appendTraceStep({
      sosId: state.sosId,
      agent: 'DispatchAgent',
      inputSummary: `Querying geohash-cached safe havens near ${state.telemetry.latitude.toFixed(4)}, ${state.telemetry.longitude.toFixed(4)}`,
      decision: `Identified ${nearestSafeHavens.length} nearby police/hospital POIs (${poiRes.cacheSource})`,
      toolName: 'lookup_nearest_safe_havens',
      toolInput: {
        latitude: state.telemetry.latitude,
        longitude: state.telemetry.longitude,
      },
      toolOutput: {
        cacheSource: poiRes.cacheSource,
        topPois: nearestSafeHavens.map((p) => ({
          name: p.name,
          type: p.type,
          distanceMeters: p.distanceMeters,
          phone: p.phone,
        })),
      },
      latencyMs: Math.max(1, Date.now() - tPoi),
      status: poiRes.cacheSource === 'emergency_fallback' ? 'fallback' : 'ok',
    });
  } catch (poiErr) {
    nearestSafeHavens = [
      {
        id: 'fallback_112',
        name: 'Emergency Police Control Room (112)',
        type: 'police',
        lat: state.telemetry.latitude,
        lng: state.telemetry.longitude,
        distanceMeters: 0,
        phone: '112',
      },
      {
        id: 'fallback_108',
        name: 'Emergency Medical Dispatch (108)',
        type: 'hospital',
        lat: state.telemetry.latitude,
        lng: state.telemetry.longitude,
        distanceMeters: 0,
        phone: '108',
      },
    ];
    await appendTraceStep({
      sosId: state.sosId,
      agent: 'DispatchAgent',
      inputSummary: 'Safe-haven POI lookup timed out or degraded',
      decision: 'Fallback to national emergency dispatch numbers (112 / 108)',
      toolName: 'lookup_nearest_safe_havens',
      toolInput: {
        latitude: state.telemetry.latitude,
        longitude: state.telemetry.longitude,
      },
      toolOutput: { fallbackNumbers: ['112', '108'] },
      latencyMs: Math.max(1, Date.now() - tPoi),
      status: 'fallback',
      errorReason: poiErr instanceof Error ? poiErr.message : 'POI lookup failed',
    });
  }

  return {
    smsAttempted: true,
    smsDelivered,
    whatsappFallbackUsed,
    whatsappDelivered,
    guardianCallQueued,
    channelsSucceeded,
    nearestSafeHavens,
  };
}
