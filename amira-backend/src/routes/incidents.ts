import crypto from 'node:crypto';
import { Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  AuthedRequest,
  requireFirebaseAuth,
  requireIncidentAccess,
} from '../middleware/authGuard';
import {
  getIncidentState,
  getIncidentTrace,
} from '../agents/incidentState';
import { orchestrateIncident, runJudgeSimulation } from '../agents/commander';
import { store } from '../services/redisClient';
import { TriggerSource } from '../agents/types';

export const incidentsRouter = Router();

const simulateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Simulation rate limit exceeded. Wait 60s and retry.' },
});

const triggerIncidentSchema = z.object({
  userName: z.string().min(1).max(80),
  userPhone: z.string().max(24).optional(),
  reason: z.string().min(1).max(160),
  triggerSource: z
    .enum([
      'MANUAL_SOS',
      'VOICE_DISTRESS',
      'SHAKE',
      'FALL',
      'SAFE_WALK_ANOMALY',
      'SILENT_FAKE_CALL',
      'BATTERY_LOW',
      'GEOFENCE_EXIT',
    ])
    .default('MANUAL_SOS'),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  speedMs: z.number().nullable().optional(),
  batteryPct: z.number().min(0).max(100).nullable().optional(),
  routeDeviationMeters: z.number().min(0).optional(),
  stationarySeconds: z.number().min(0).optional(),
  audioPeakDb: z.number().min(0).max(160).optional(),
  matchedKeywords: z.array(z.string()).optional(),
  guardians: z
    .array(
      z.object({
        name: z.string().min(1),
        phone: z.string().min(7),
        expoPushToken: z.string().optional(),
      })
    )
    .min(1)
    .max(5),
});

const simulateSchema = z.object({
  scenario: z
    .enum(['forced_sms_failure', 'safe_walk_anomaly', 'silent_fake_call'])
    .default('forced_sms_failure'),
  forceSmsFailure: z.boolean().optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  asyncStream: z.boolean().default(false),
});

/**
 * POST /v1/incidents/trigger (also aliased by /v1/sos/trigger)
 * Starts the AMIRA Incident Commander multi-agent pipeline with idempotency.
 */
export async function handleTriggerIncident(
  req: AuthedRequest,
  res: Response
): Promise<void> {
  const idempotencyKey = req.header('Idempotency-Key');
  if (!idempotencyKey) {
    res.status(400).json({ error: 'Idempotency-Key header is required' });
    return;
  }

  const parsed = triggerIncidentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid SOS payload', details: parsed.error.flatten() });
    return;
  }

  const uid = req.uid!;
  const lockKey = `idemp:incident:${uid}:${idempotencyKey}`;
  const existing = await store.get(lockKey);
  if (existing) {
    const prev = JSON.parse(existing) as {
      sosId: string;
      shareToken: string;
      trackingUrl: string;
    };
    res.status(202).json({ ...prev, queued: false });
    return;
  }

  const sosId = `sos_${crypto.randomUUID().slice(0, 12)}`;
  const shareToken = crypto.randomBytes(20).toString('hex');
  const trackingBase =
    process.env.PUBLIC_TRACK_BASE_URL ?? 'https://amira-22213.web.app/track/';
  const trackingUrl = `${trackingBase}?token=${shareToken}`;

  const responsePayload = { sosId, shareToken, trackingUrl };
  await store.set(lockKey, JSON.stringify(responsePayload), 86400, true);

  // Fire multi-agent pipeline without blocking SOS acknowledgement response
  void orchestrateIncident({
    sosId,
    uid,
    shareToken,
    userName: parsed.data.userName,
    userPhone: parsed.data.userPhone,
    reason: parsed.data.reason,
    triggerSource: parsed.data.triggerSource as TriggerSource,
    telemetry: {
      latitude: parsed.data.latitude,
      longitude: parsed.data.longitude,
      speedMs: parsed.data.speedMs ?? null,
      headingDeg: null,
      accuracyMeters: 15,
      batteryPct: parsed.data.batteryPct ?? null,
      localHour: new Date().getHours(),
      routeDeviationMeters: parsed.data.routeDeviationMeters,
      stationarySeconds: parsed.data.stationarySeconds,
      audioPeakDb: parsed.data.audioPeakDb,
      matchedKeywords: parsed.data.matchedKeywords,
      timestamp: Date.now(),
    },
    guardians: parsed.data.guardians,
  }).catch(() => {});

  res.status(202).json({ ...responsePayload, queued: true });
}

incidentsRouter.post('/trigger', requireFirebaseAuth, handleTriggerIncident);

/**
 * GET /v1/incidents/:sosId/trace
 * Protected by shareToken (?token=...) or Firebase Auth owner/guardian.
 */
incidentsRouter.get(
  '/:sosId/trace',
  requireIncidentAccess,
  async (req: AuthedRequest, res: Response) => {
    const sosId = typeof req.params.sosId === 'string' ? req.params.sosId : req.params.sosId[0];
    const state = await getIncidentState(sosId);
    if (!state) {
      res.status(404).json({ error: 'Incident state not found or expired' });
      return;
    }

    const trace = state.trace.length > 0 ? state.trace : await getIncidentTrace(sosId);
    res.json({
      sosId: state.sosId,
      phase: state.phase,
      isSimulation: state.isSimulation,
      triggerSource: state.triggerSource,
      riskAssessment: state.riskAssessment,
      dispatchOutcome: state.dispatchOutcome,
      forensicSummary: state.forensicSummary,
      traceCount: trace.length,
      trace,
    });
  }
);

/**
 * POST /v1/incidents/simulate
 * Isolated Judge / Demo Sandbox endpoint.
 * Default scenario: forced_sms_failure -> demonstrates autonomous WhatsApp fallback
 * + guardian call escalation + geohash POI lookup + Whisper/SHA-256 forensics.
 */
incidentsRouter.post(
  '/simulate',
  simulateLimiter,
  async (req: AuthedRequest, res: Response) => {
    if (process.env.ENABLE_JUDGE_SIMULATOR === 'false') {
      res.status(403).json({ error: 'Judge simulator disabled in this environment' });
      return;
    }

    const parsed = simulateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid simulation options', details: parsed.error.flatten() });
      return;
    }

    const state = await runJudgeSimulation(parsed.data);
    const trackingBase =
      process.env.PUBLIC_TRACK_BASE_URL ?? 'https://amira-22213.web.app/track/';

    res.status(201).json({
      sosId: state.sosId,
      shareToken: state.shareToken,
      trackingUrl: `${trackingBase}?token=${state.shareToken}`,
      localTrackingUrl: `/track/?token=${state.shareToken}`,
      phase: state.phase,
      riskAssessment: state.riskAssessment,
      dispatchOutcome: state.dispatchOutcome,
      forensicSummary: state.forensicSummary,
      traceCount: state.trace.length,
      trace: state.trace,
    });
  }
);
