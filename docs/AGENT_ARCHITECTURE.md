# AMIRA Incident Commander — Multi-Agent Architecture

AMIRA’s **Incident Commander** (`amira-backend/src/agents/`) is a stateful, deterministic-yet-autonomous multi-agent orchestrator designed for mission-critical women's safety response. Every state transition, tool invocation, retry, circuit-breaker trip, and fallback decision is persisted in Redis (`amira:incident:{sosId}:trace`) and streamed in real time to guardians over Socket.io (`/track`).

---

## 1. Agent State Machine (`commander.ts`)

```mermaid
stateDiagram-v2
    [*] --> INIT: SOS / Safe Walk / Silent Fake Call
    INIT --> TRIAGE: Persist IncidentState in Redis

    TRIAGE --> SILENT_CHECK_IN: LOW risk + Safe Walk Anomaly
    TRIAGE --> DISPATCH: ELEVATED / CRITICAL / Triage Timeout Failsafe

    SILENT_CHECK_IN --> RESOLVED: User confirms safe
    SILENT_CHECK_IN --> DISPATCH: 20s timeout unanswered

    DISPATCH --> FORENSIC: Primary SMS or Autonomous WhatsApp Fallback + POIs
    FORENSIC --> ACTIVE_MONITORING: Audio/Whisper/GPS/SHA-256 Correlated
    DISPATCH --> DEGRADED: Dispatch SLA Timeout (12s)
    DEGRADED --> ACTIVE_MONITORING: Live GPS stream preserved
    ACTIVE_MONITORING --> [*]
```

---

## 2. Multi-Agent Sequence & Tool-Use Reliability Flow

```mermaid
sequenceDiagram
    autonumber
    participant Client as Mobile App / Judge Sandbox
    participant Cmd as Commander (Supervisor)
    participant Redis as Redis State & Trace List
    participant Triage as Agent 1: TriageAgent
    participant Dispatch as Agent 2: DispatchAgent
    participant Forensic as Agent 3: ForensicAgent
    participant Socket as Socket.io /track & Guardian UI

    Client->>Cmd: POST /v1/incidents/trigger (or /simulate)
    Cmd->>Redis: createIncidentState() + share_token (TTL 24h)
    Cmd->>Socket: emit("agent:trace", initialize_incident_state)

    Note over Cmd,Triage: Phase 1 — Triage (4s hard timeout guardrail)
    Cmd->>Triage: runTriageAgent(state)
    Triage->>Triage: evaluate_kinematics_and_environment()
    Triage->>Triage: classify_acoustic_signals()
    opt OPENAI_API_KEY configured (1.5s timeout + deterministic fallback)
        Triage->>Triage: synthesize_triage_reasoning()
    end
    Triage->>Redis: appendTraceStep()
    Redis-->>Socket: emit("agent:trace")
    Triage-->>Cmd: RiskAssessment (LOW | ELEVATED | CRITICAL)

    Note over Cmd,Dispatch: Phase 2 — Dispatch & Autonomous Failover (12s SLA)
    Cmd->>Dispatch: runDispatchAgent(state, risk)
    Dispatch->>Dispatch: send_sms_alert() [idempotency + 2x exponential backoff]
    alt SMS Gateway Timeout / Failure
        Dispatch->>Redis: appendTraceStep(status="retrying" / "failed")
        Dispatch->>Dispatch: send_whatsapp_fallback() [CircuitBreaker]
        Dispatch->>Redis: appendTraceStep(status="fallback")
    end
    Dispatch->>Dispatch: queue_guardian_call() [when CRITICAL or SMS failed]
    Dispatch->>Dispatch: lookup_nearest_safe_havens() [Geohash-cached Overpass]
    Dispatch-->>Cmd: DispatchOutcome

    Note over Cmd,Forensic: Phase 3 — Forensic Intelligence (10s SLA)
    Cmd->>Forensic: runForensicAgent(state)
    Forensic->>Forensic: check_audio_evidence_status()
    Forensic->>Forensic: run_whisper_transcription()
    Forensic->>Forensic: correlate_transcript_with_gps_trail()
    Forensic->>Forensic: verify_evidence_sha256() + PDF/JSON Report
    Forensic-->>Cmd: ForensicSummary
    Cmd->>Socket: emit("incident:state", ACTIVE_MONITORING)
```

---

## 3. Reliability & Guardrail Mechanisms

| Mechanism | Implementation | Purpose |
|---|---|---|
| **Shared Persistent State** | `src/agents/incidentState.ts` + `src/services/redisClient.ts` | Stores `IncidentState` (`TTL: 24h`) and an immutable append-only `trace` list in Redis (with automatic in-memory fallback when `REDIS_URL` is absent). |
| **Per-Agent & Per-Tool Timeouts** | `withTimeout()` in `src/agents/resilience.ts` | Bounds Triage LLM synthesis (`1.5s`), TriageAgent (`4s`), DispatchAgent (`12s`), and ForensicAgent (`10s`). |
| **Triage Fail-Safe** | `commander.ts` | If TriageAgent exceeds its `4s` SLA, Commander automatically promotes the incident to `CRITICAL` and dispatches immediately—never dropping an emergency. |
| **Exponential Backoff + Idempotency** | `executeWithRetry()` in `src/agents/resilience.ts` | Deduplicates retries using `tool_idemp:*` locks (`send_sms_alert`, `send_whatsapp_fallback`) so guardians are never spammed twice. |
| **Circuit Breakers** | `CircuitBreaker` (`CLOSED → OPEN → HALF_OPEN`) | Trips after 3 consecutive carrier/API failures (`twilio_sms`, `whatsapp_cloud`, `overpass_poi`), failing fast into fallback channels for `30s`. |
| **Live Judge Trace & Sandbox** | `POST /v1/incidents/simulate`, `GET /v1/incidents/:sosId/trace` | Streams live `agent:trace` events over `/track` and lets asynchronous judges trigger a `forced_sms_failure` scenario from `public/track/index.html`. |
