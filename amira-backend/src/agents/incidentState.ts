import crypto from 'node:crypto';
import { store } from '../services/redisClient';
import {
  AgentTraceStep,
  IncidentPhase,
  IncidentState,
  OrchestrateIncidentInput,
  TrailPoint,
} from './types';

const INCIDENT_TTL_SECONDS = 24 * 60 * 60; // 24 hours

type TraceListener = (sosId: string, step: AgentTraceStep) => void;
type StateListener = (sosId: string, state: IncidentState) => void;

let traceEmitter: TraceListener | null = null;
let stateEmitter: StateListener | null = null;

export function registerIncidentStreamEmitters(
  onTrace: TraceListener,
  onState?: StateListener
): void {
  traceEmitter = onTrace;
  if (onState) stateEmitter = onState;
}

function stateKey(sosId: string): string {
  return `amira:incident:${sosId}:state`;
}

function traceListKey(sosId: string): string {
  return `amira:incident:${sosId}:trace`;
}

function shareTokenKey(shareToken: string): string {
  return `share_token:${shareToken}`;
}

export async function createIncidentState(
  input: OrchestrateIncidentInput
): Promise<IncidentState> {
  const now = Date.now();
  const initialTrail: TrailPoint[] =
    input.initialTrail && input.initialTrail.length > 0
      ? input.initialTrail
      : [
          {
            lat: input.telemetry.latitude,
            lng: input.telemetry.longitude,
            speed: input.telemetry.speedMs,
            heading: input.telemetry.headingDeg,
            batteryPct: input.telemetry.batteryPct,
            timestamp: input.telemetry.timestamp,
          },
        ];

  const state: IncidentState = {
    sosId: input.sosId,
    uid: input.uid,
    shareToken: input.shareToken,
    userName: input.userName,
    userPhone: input.userPhone,
    reason: input.reason,
    triggerSource: input.triggerSource,
    phase: 'INIT',
    isSimulation: Boolean(input.simulation?.enabled),
    telemetry: input.telemetry,
    guardians: input.guardians,
    riskAssessment: null,
    dispatchOutcome: null,
    forensicSummary: null,
    trail: initialTrail,
    trace: [],
    createdAt: now,
    updatedAt: now,
  };

  await Promise.all([
    store.set(stateKey(input.sosId), JSON.stringify(state), INCIDENT_TTL_SECONDS),
    store.set(shareTokenKey(input.shareToken), input.sosId, INCIDENT_TTL_SECONDS),
  ]);

  return state;
}

export async function getIncidentState(sosId: string): Promise<IncidentState | null> {
  const [rawState, rawTrace] = await Promise.all([
    store.get(stateKey(sosId)),
    store.lrange(traceListKey(sosId), 0, -1),
  ]);

  if (!rawState) return null;
  const parsed = JSON.parse(rawState) as IncidentState;
  parsed.trace = rawTrace.map((item) => JSON.parse(item) as AgentTraceStep);
  return parsed;
}

export async function resolveSosIdByShareToken(
  shareToken: string
): Promise<string | null> {
  return store.get(shareTokenKey(shareToken));
}

export async function updateIncidentState(
  sosId: string,
  patch: Partial<Omit<IncidentState, 'sosId' | 'trace' | 'createdAt'>>
): Promise<IncidentState | null> {
  const current = await getIncidentState(sosId);
  if (!current) return null;

  const updated: IncidentState = {
    ...current,
    ...patch,
    updatedAt: Date.now(),
  };

  // Persist snapshot without duplicating trace array (trace lives in immutable Redis List)
  const snapshotToStore: IncidentState = { ...updated, trace: [] };
  await store.set(
    stateKey(sosId),
    JSON.stringify(snapshotToStore),
    INCIDENT_TTL_SECONDS
  );

  stateEmitter?.(sosId, updated);
  return updated;
}

export async function transitionIncidentPhase(
  sosId: string,
  phase: IncidentPhase
): Promise<IncidentState | null> {
  return updateIncidentState(sosId, { phase });
}

export async function appendTrailPoint(
  sosId: string,
  point: TrailPoint
): Promise<void> {
  const current = await getIncidentState(sosId);
  if (!current) return;
  const trail = [...current.trail.slice(-499), point];
  await updateIncidentState(sosId, {
    trail,
    telemetry: {
      ...current.telemetry,
      latitude: point.lat,
      longitude: point.lng,
      speedMs: point.speed ?? current.telemetry.speedMs,
      headingDeg: point.heading ?? current.telemetry.headingDeg,
      batteryPct: point.batteryPct ?? current.telemetry.batteryPct,
      timestamp: point.timestamp,
    },
  });
}

/**
 * Appends an immutable trace step to Redis (append-only List) and streams it live
 * to any Guardian Web Dashboard connected over Socket.io /track.
 */
export async function appendTraceStep(
  input: Omit<AgentTraceStep, 'traceId' | 'timestamp'>
): Promise<AgentTraceStep> {
  const step: AgentTraceStep = Object.freeze({
    ...input,
    traceId: `tr_${crypto.randomUUID().slice(0, 12)}`,
    timestamp: Date.now(),
  });

  await store.rpush(
    traceListKey(input.sosId),
    JSON.stringify(step),
    INCIDENT_TTL_SECONDS
  );

  traceEmitter?.(input.sosId, step);
  return step;
}

export async function getIncidentTrace(sosId: string): Promise<AgentTraceStep[]> {
  const rawTrace = await store.lrange(traceListKey(sosId), 0, -1);
  return rawTrace.map((item) => JSON.parse(item) as AgentTraceStep);
}
