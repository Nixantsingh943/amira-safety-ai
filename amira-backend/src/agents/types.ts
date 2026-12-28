export type TriggerSource =
  | 'MANUAL_SOS'
  | 'VOICE_DISTRESS'
  | 'SHAKE'
  | 'FALL'
  | 'SAFE_WALK_ANOMALY'
  | 'SILENT_FAKE_CALL'
  | 'BATTERY_LOW'
  | 'GEOFENCE_EXIT'
  | 'JUDGE_SIMULATION';

export type AgentName =
  | 'Commander'
  | 'TriageAgent'
  | 'DispatchAgent'
  | 'ForensicAgent';

export type TraceStatus = 'ok' | 'retrying' | 'fallback' | 'failed';

export type IncidentPhase =
  | 'INIT'
  | 'TRIAGE'
  | 'SILENT_CHECK_IN'
  | 'DISPATCH'
  | 'FORENSIC'
  | 'ACTIVE_MONITORING'
  | 'RESOLVED'
  | 'DEGRADED';

export type RiskLevel = 'LOW' | 'ELEVATED' | 'CRITICAL';

export interface GuardianTarget {
  name: string;
  phone: string;
  expoPushToken?: string;
}

export interface TelemetrySnapshot {
  latitude: number;
  longitude: number;
  speedMs: number | null;
  headingDeg: number | null;
  accuracyMeters: number | null;
  batteryPct: number | null;
  localHour: number;
  routeDeviationMeters?: number;
  stationarySeconds?: number;
  audioPeakDb?: number;
  matchedKeywords?: string[];
  timestamp: number;
}

export interface TrailPoint {
  lat: number;
  lng: number;
  speed?: number | null;
  heading?: number | null;
  batteryPct?: number | null;
  timestamp: number;
}

export interface AgentTraceStep {
  readonly traceId: string;
  readonly sosId: string;
  readonly agent: AgentName;
  readonly timestamp: number;
  readonly inputSummary: string;
  readonly decision: string;
  readonly toolName: string;
  readonly toolInput: Record<string, unknown>;
  readonly toolOutput: Record<string, unknown>;
  readonly latencyMs: number;
  readonly status: TraceStatus;
  readonly errorReason?: string;
}

export interface RiskAssessment {
  riskLevel: RiskLevel;
  confidence: number; // 0.0 - 1.0
  reasoning: string;
  recommendedAction: 'SILENT_CHECK_IN' | 'IMMEDIATE_ESCALATE';
  signalsDetected: string[];
  evaluatedBy: 'deterministic+llm' | 'deterministic_fallback';
}

export interface SafeHavenPoi {
  id: string;
  name: string;
  type: 'police' | 'hospital';
  lat: number;
  lng: number;
  distanceMeters: number;
  phone?: string;
}

export interface DispatchOutcome {
  smsAttempted: boolean;
  smsDelivered: boolean;
  whatsappFallbackUsed: boolean;
  whatsappDelivered: boolean;
  guardianCallQueued: boolean;
  channelsSucceeded: string[];
  nearestSafeHavens: SafeHavenPoi[];
}

export interface ForensicSummary {
  status: 'pending_audio' | 'completed' | 'degraded';
  audioSha256: string | null;
  transcriptSegmentCount: number;
  detectedKeywords: string[];
  gpsTrailPointsCorrelated: number;
  summaryText: string;
  reportUrl: string | null;
}

export interface SimulationFlags {
  enabled: boolean;
  forceSmsFailure?: boolean;
  forceWhisperTimeout?: boolean;
  scenario?: 'forced_sms_failure' | 'safe_walk_anomaly' | 'silent_fake_call';
}

export interface IncidentState {
  sosId: string;
  uid: string;
  shareToken: string;
  userName: string;
  userPhone?: string;
  reason: string;
  triggerSource: TriggerSource;
  phase: IncidentPhase;
  isSimulation: boolean;
  telemetry: TelemetrySnapshot;
  guardians: GuardianTarget[];
  riskAssessment: RiskAssessment | null;
  dispatchOutcome: DispatchOutcome | null;
  forensicSummary: ForensicSummary | null;
  trail: TrailPoint[];
  trace: AgentTraceStep[];
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrateIncidentInput {
  sosId: string;
  uid: string;
  shareToken: string;
  userName: string;
  userPhone?: string;
  reason: string;
  triggerSource: TriggerSource;
  telemetry: TelemetrySnapshot;
  guardians: GuardianTarget[];
  initialTrail?: TrailPoint[];
  simulation?: SimulationFlags;
}
