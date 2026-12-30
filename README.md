# AMIRA 🛡️ — Autonomous Multi-Agent Women Safety & Emergency Response System

> *Because every woman deserves to feel safe.*

[![React Native](https://img.shields.io/badge/React%20Native-0.81.5-61DAFB?logo=react&logoColor=white)](https://reactnative.dev/)
[![Expo Router](https://img.shields.io/badge/Expo%20Router-~6.0.23-000020?logo=expo&logoColor=white)](https://docs.expo.dev/router/introduction/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Backend-Node.js%20%2B%20Express-339933?logo=node.js&logoColor=white)](https://expressjs.com/)
[![Redis](https://img.shields.io/badge/State%20%26%20Cache-Redis%20(ioredis)-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![BullMQ](https://img.shields.io/badge/Queues-BullMQ-E11D48)](https://docs.bullmq.io/)
[![Socket.io](https://img.shields.io/badge/Realtime-Socket.io%20%2Ftrack-010101?logo=socket.io&logoColor=white)](https://socket.io/)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%7C%20Firestore%20%7C%20RTDB%20%7C%20Storage-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com/)
[![Multi-Agent AI](https://img.shields.io/badge/AI-Multi--Agent%20Incident%20Commander-6366F1)](./docs/AGENT_ARCHITECTURE.md)

🔗 [Live Guardian Dashboard & Judge Sandbox](https://amira-22213.web.app/track/)  •  🎥 [Demo Video (4:05)](https://youtu.be/zS6-rvfkAZc)  •  📱 [Android APK (v1.0.0)](https://github.com/Nixantsingh943/amira-safety-ai/releases/tag/v1.0.0)  •  🏗️ [Multi-Agent Architecture Docs](./docs/AGENT_ARCHITECTURE.md)

**AMIRA** combines a cross-platform React Native (Expo Router + TypeScript) mobile safety app with an autonomous **Multi-Agent Incident Commander** backend (`amira-backend/src/agents/`), a geohash-cached spatial routing & encrypted audio forensics pipeline, and a real-time dark-mode **Guardian Command & Live Agent Trace** web dashboard (`public/track/`).

---

## 🎬 Demo & Live Links

- **Demo Video (4:05):** https://youtu.be/zS6-rvfkAZc
- **Live Guardian Command Panel & Judge Sandbox:** https://amira-22213.web.app/track/
- **Android Demo APK:** [Download AMIRA v1.0.0 APK (GitHub Releases)](https://github.com/Nixantsingh943/amira-safety-ai/releases/tag/v1.0.0)

---

## 🔐 Tokenized Architecture Overview

1. **Mobile App (User):** Multi-modal SOS triggers (one-tap Shield, persistent SOS tab, Shake/Fall sensors, Voice distress, Safe Walk expiry, `≤ 20%` Battery, Geofence exit), a 5-second accidental-cancel countdown, Firebase ID Token + `Idempotency-Key` request (`POST /v1/incidents/trigger`), and a 6-second bounded offline fallback to direct SMS + queued WhatsApp alerts.
2. **Multi-Agent Backend (Render):** `Commander` → `TriageAgent` → `DispatchAgent` (exponential backoff failover: SMS → WhatsApp → Voice call + Safe Haven POIs) → `ForensicAgent` (Cloudinary 5-min `.m4a` audio + SHA-256 `%PDF-1.3` forensic report stored in Redis).
3. **Tokenized Access Layer:** Generates a unique, cryptographically random per-incident link (`https://amira-22213.web.app/track/?token=<secure_incident_token>`) — **zero app install or guardian login required**.
4. **Guardian Command Panel:** Live dark-mode Leaflet map, real-time telemetry (Battery, GPS Signal, Speed/Heading, Elapsed Time), live **🤖 Agent Trace**, direct actions (**Call User**, **Call 112**, **Directions**, **Share Link**), and **🎙️ Audio & PDF** export.

![AMIRA Tokenized Architecture & Workflow](docs/AMIRA-Tokenized-Workflow.png)

---

## ⚡ Live Judge Sandbox & Demo (Zero App Install)

Judges and reviewers can inspect the autonomous multi-agent pipeline live in any browser without installing the mobile app:

1. **Live Demo URL:** Open [`https://amira-22213.web.app/track/`](https://amira-22213.web.app/track/) (or **Local Dev URL:** start `cd amira-backend && npm run dev` and open `http://localhost:5000/track/`).
2. Click **"⚡ Simulate Incident"** (or **"⚡ Run Simulation"** when opened without a `?token=`).
3. The sandbox calls `POST /v1/incidents/simulate` (`scenario: "forced_sms_failure"`), injects a carrier SMS failure, and streams real-time `agent:trace` events over Socket.io `/track` into the **🤖 Agent Trace** drawer—showing `TriageAgent` risk scoring, `DispatchAgent` retrying SMS and autonomously failing over to WhatsApp + voice call escalation + geohash-cached safe-haven POIs, and `ForensicAgent` correlating Whisper transcript timestamps with the GPS trail and SHA-256 digest.

---

## 🤖 AMIRA Incident Commander (Multi-Agent Architecture)

Built for mission-critical reliability in [`amira-backend/src/agents/`](./amira-backend/src/agents/) (full Mermaid state & sequence diagrams in [`docs/AGENT_ARCHITECTURE.md`](./docs/AGENT_ARCHITECTURE.md)):

- **Supervisor (`commander.ts`):** Deterministic state machine coordinating `INIT → TRIAGE → [SILENT_CHECK_IN | DISPATCH → FORENSIC → ACTIVE_MONITORING | DEGRADED]` with explicit per-agent SLAs (`4s` Triage, `12s` Dispatch, `10s` Forensic) and fail-safe escalation.
- **Agent 1 — `TriageAgent` (`triageAgent.ts`):** Evaluates GPS speed, route deviation, prolonged stationary dwell, battery `≤ 20%`, night-time hours, trigger source, and English/Hindi/Hinglish distress keywords via `evaluate_kinematics_and_environment` and `classify_acoustic_signals`, plus optional `1.5s`-bounded LLM narrative synthesis (`synthesize_triage_reasoning`) with deterministic fallback.
- **Agent 2 — `DispatchAgent` (`dispatchAgent.ts`):** Executes `send_sms_alert` with exponential backoff and `tool_idemp:*` idempotency locks; on failure/timeout, autonomously invokes `send_whatsapp_fallback` behind a `CircuitBreaker`, escalates via `queue_guardian_call`, and queries geohash-cached police stations & hospitals via `lookup_nearest_safe_havens`.
- **Agent 3 — `ForensicAgent` (`forensicAgent.ts`):** Coordinates with `src/routes/evidence.ts` and `src/workers/forensicsWorker.ts` (`check_audio_evidence_status`, `run_whisper_transcription`, `correlate_transcript_with_gps_trail`, `verify_evidence_sha256`), generating a structured JSON + PDF forensic report.
- **Shared Persistent State (`incidentState.ts` + `services/redisClient.ts`):** Stores `IncidentState` (`TTL: 24h`) and an immutable append-only `trace` list (`amira:incident:{sosId}:trace`) in Redis (with automatic TTL-aware in-memory fallback when `REDIS_URL` is absent) and streams every `agent:trace` step live over Socket.io `/track`.

### Reliability & Guardrails

| Mechanism | Implementation | Purpose |
|---|---|---|
| **Bounded Execution** | `withTimeout()` (`resilience.ts`) | Caps Triage LLM (`1.5s`), `TriageAgent` (`4s`), `DispatchAgent` (`12s`), and `ForensicAgent` (`10s`). |
| **Triage Fail-Safe** | `commander.ts` | If `TriageAgent` times out, Supervisor automatically promotes to `CRITICAL` and dispatches immediately. |
| **Backoff + Idempotency** | `executeWithRetry()` (`resilience.ts`) | Exponential backoff + jitter paired with `tool_idemp:*` keys prevents duplicate SMS/WhatsApp bursts. |
| **Circuit Breakers** | `CircuitBreaker` (`CLOSED → OPEN → HALF_OPEN`) | Trips after 3 consecutive failures (`twilio_sms`, `whatsapp_cloud`, `overpass_poi`) to fail fast into fallback. |
| **Resilient State Store** | `redisClient.ts` + `incidentState.ts` | Redis persistence (`TTL: 24h`) with seamless in-memory fallback for local & sandbox testing. |

---

## 🚨 Core Feature Breakdown

### Emergency SOS & Smart Triggers
- **One-Tap & Tab SOS:** Trigger SOS from the Home shield (`app/(tabs)/index.tsx`) with a 5-second cancel window or via the persistent center **SOS** tab button (`app/(tabs)/_layout.tsx`).
- **On-Device Sensor & Voice Triggers (`utils/backgroundService.ts`):**
  - Voice keywords `"help"`, `"bachao"`, `"emergency"` via `expo-speech-recognition` (`en-IN`).
  - Accelerometer shake (`> 2.5g`) and free-fall + impact (`< 0.3g` → `> 2.8g`) via `expo-sensors`.
  - Low-battery alert (`≤ 20%` via `expo-battery`) and `500m` safe-zone exit alert (`expo-location`).
- **Resilient Alert Queue (`utils/sosQueue.ts`):** Dispatches SMS via `expo-sms` and WhatsApp alerts, persisting failed WhatsApp deliveries in `AsyncStorage` (`sos_message_queue`) for automatic retry on `NetInfo` reconnect. Backend `POST /v1/incidents/trigger` and `/v1/sos/trigger` trigger the multi-agent `Commander` pipeline with `Idempotency-Key` deduplication.

### Live Location Tracking & Guardian Web Dashboard
- **Mobile & Backend Streaming:** Mobile client triggers `POST /v1/incidents/trigger` and streams live GPS/telemetry (`location:emit` every 5s via `socket.io-client`) alongside a Firebase RTDB fallback (`locations/${uid}` in `utils/backgroundService.ts`), while `amira-backend/src/sockets/locationGateway.ts` provides a horizontally scalable Socket.io `/track` namespace (with `@socket.io/redis-adapter`) supporting `location:snapshot`, `location:update`, `agent:trace`, and `incident:state`.
- **Dark-Mode Guardian Console (`public/track/index.html`):** Mobile-responsive Leaflet dark map with live route trail, pulsing user marker, telemetry chips (Battery %, GPS Signal, Speed/Heading, Elapsed Time), REST polling fallback, high-contrast quick actions (**Call User**, **Call 112**, **Directions**, **Share Link**), and the collapsible **🤖 Agent Trace** + **🎙️ Audio & PDF** drawer.

### Forensic Audio Evidence & AI Reporting
- **Mobile Audio Capture & Finalization (`utils/backgroundService.ts`):** Automatically records 5-minute `HIGH_QUALITY` `.m4a` audio via `expo-av` on SOS trigger, computes its `SHA-256` hash (`expo-crypto` + `expo-file-system`), uploads to Cloudinary (`auto/upload`), calls `POST /v1/evidence/finalize`, and dispatches the evidence link via SMS.
- **Backend Chunked Encryption & Forensics (`src/routes/evidence.ts`, `src/workers/forensicsWorker.ts`):**
  - Idempotent `POST /v1/evidence/chunk` (`200` / `409` retry-safe) and `POST /v1/evidence/finalize` backed by BullMQ (`audio-forensics`).
  - AES-256-GCM chunk decryption with AAD (`${sosId}:${chunkIndex}`), `SHA-256` audio digest computation, multilingual Whisper transcription (`whisper-1` for English/Hindi/Hinglish) with threat keyword extraction (`THREAT_LEXICON`), GPS trail correlation, `pdfkit` report rendering, and 15-minute V4 signed URLs (`GET /v1/evidence/:sosId/urls` protected by `requireIncidentAccess`).

### Smart Navigation & Safe Walk
- **Mobile Map & Safe Walk (`app/(tabs)/map.tsx`):** `react-native-webview` (Leaflet + CARTO) with Nominatim destination search, OSRM walking route, Overpass police/hospital lookup with one-tap `100`/`108` calling, and a background-resilient Safe Walk countdown timer (`walkEndTime`) that triggers `triggerSOS('Safe Walk Expired')` if unchecked.
- **Backend Geohash Spatial Proxy (`src/routes/routing.ts`):** `POST /v1/routing/safe-routes` and `/v1/routing/nearby-places` score OSRM `alternatives=3` by street lighting, emergency POI proximity, road density, and time of day, caching Overpass tiles by 6-char `ngeohash` (`TTL: 24h`) to protect Overpass from rate limits.

### Fake Call & Guardian Management
- **Fake Call Simulator (`app/(tabs)/fakecall.tsx`):** Incoming/active call UI with `assets/sound/ringtone.mp3`, looping vibration, guardian caller selection, Mute/Speaker toggles, and timed `expo-speech` TTS responses.
- **Guardian Management (`app/(tabs)/profile.tsx`):** Add/remove up to 5 guardians synced with Cloud Firestore (`guardians`) and cached offline via `utils/guardianStorage.ts`.

---

## 📁 Project Structure

```text
amira-app-main/
├── app/
│   ├── _layout.tsx                     # Root Expo Router Stack + ThemeProvider
│   ├── login.tsx / signup.tsx          # Firebase Auth screens
│   └── (tabs)/
│       ├── _layout.tsx                 # Bottom tabs + persistent SOS tab trigger
│       ├── index.tsx                   # Home Shield (voice, battery, safe zone, 5s SOS countdown)
│       ├── map.tsx / map.web.tsx       # Live GPS map, OSRM routing, Overpass POIs, Safe Walk
│       ├── fakecall.tsx                # Fake Call simulator (ringtone + expo-speech TTS)
│       ├── profile.tsx                 # Profile & up to 5 guardians (Firestore + offline cache)
│       └── sos.tsx                     # Tab placeholder
├── amira-backend/
│   ├── src/
│   │   ├── agents/
│   │   │   ├── commander.ts            # Supervisor state machine + runJudgeSimulation()
│   │   │   ├── triageAgent.ts          # Agent 1: Kinematics, acoustics & bounded LLM triage
│   │   │   ├── dispatchAgent.ts        # Agent 2: SMS -> WhatsApp fallback -> Call -> Safe Havens
│   │   │   ├── forensicAgent.ts        # Agent 3: Whisper, GPS trail correlation & SHA-256 PDF
│   │   │   ├── incidentState.ts        # Redis-backed state & immutable trace + live emitter
│   │   │   ├── resilience.ts           # withTimeout, executeWithRetry, CircuitBreaker
│   │   │   └── types.ts                # Strict domain & trace types
│   │   ├── middleware/authGuard.ts     # Firebase JWT & shareToken / guardian access guard
│   │   ├── routes/
│   │   │   ├── incidents.ts            # /v1/incidents/trigger, /:sosId/trace, /simulate
│   │   │   ├── routing.ts              # /v1/routing/safe-routes & /nearby-places (ngeohash)
│   │   │   └── evidence.ts             # /v1/evidence/chunk, /finalize, /:sosId/urls, /report.pdf
│   │   ├── services/redisClient.ts     # ioredis client with TTL-aware in-memory fallback
│   │   ├── sockets/locationGateway.ts  # Socket.io /track namespace & Redis adapter
│   │   ├── workers/forensicsWorker.ts  # BullMQ AES-GCM decrypt, Whisper & PDFKit worker
│   │   └── server.ts                   # Express + Helmet + CORS + RateLimit + Socket.io entry
│   ├── scripts/testCommander.ts        # Automated multi-agent, trace & Socket.io verification
│   ├── package.json & tsconfig.json
├── docs/
│   ├── AGENT_ARCHITECTURE.md           # Mermaid state & sequence diagrams for Commander
│   └── AMIRA-Tokenized-Workflow.png    # End-to-end tokenized workflow architecture diagram
├── public/
│   ├── track/index.html                # Dark-mode Guardian Dashboard + Live Agent Trace drawer
│   ├── favicon.png & 404.html
├── utils/                              # backgroundService.ts, sosQueue.ts, guardianStorage.ts, showAlert.ts
├── config/firebase.ts                  # Firebase App, Auth, Firestore, Storage, RTDB
├── constants/theme.ts & hooks/         # Theme colors, fonts & color-scheme hooks
├── app.json / eas.json / firebase.json
└── package.json
```

---

## 🛠️ Tech Stack

| Layer | Technologies (Verified in `package.json`) |
|---|---|
| **Mobile App** | React Native `0.81.5`, Expo `~54.0.33`, Expo Router `~6.0.23`, TypeScript `~5.9.2` |
| **Sensors & Comms** | `expo-location`, `expo-sensors`, `expo-battery`, `expo-sms`, `expo-av`, `expo-speech`, `expo-speech-recognition`, `expo-haptics`, `expo-crypto`, `expo-file-system`, `socket.io-client` |
| **Maps & UI** | `react-native-webview` (Leaflet + OSM/CARTO), `react-native-reanimated`, `react-native-gesture-handler`, Nominatim, OSRM, Overpass API |
| **Backend & Agents** | Node.js, Express `^4.21.2`, TypeScript `^5.7.2`, `zod`, `helmet`, `express-rate-limit` |
| **State, Queue & Realtime** | `ioredis` `^5.4.2`, `bullmq` `^5.34.0`, `socket.io` `^4.8.1`, `@socket.io/redis-adapter` |
| **AI, Forensics & Comms** | `openai` (Whisper + `gpt-4o-mini`), `pdfkit`, `twilio`, `ngeohash`, WhatsApp Cloud API |
| **Firebase & Hosting** | `firebase` `^11.1.0`, `firebase-admin` `^13.0.2` (Auth, Firestore, RTDB, Storage, Hosting) |
| **Guardian Dashboard** | `public/track/index.html` (Leaflet `1.9.4`, OpenStreetMap/CARTO, `socket.io-client` `4.8.4`) |

---

## 🚀 Quick Start & Production Deployment

### 1. Environment Variables (`amira-backend/.env`)

Create `amira-app-main/amira-backend/.env` using safe placeholders (never commit real secrets):

```env
PORT=5000
REDIS_URL=redis://127.0.0.1:6379
ALLOWED_ORIGINS=https://amira-22213.web.app,http://localhost:5000
PUBLIC_TRACK_BASE_URL=https://amira-22213.web.app/track/
PUBLIC_API_BASE_URL=https://amira-backend-ou6t.onrender.com
ENABLE_JUDGE_SIMULATOR=true

# Firebase Admin (provide serviceAccountKey.json OR JSON string)
FIREBASE_STORAGE_BUCKET=amira-22213.firebasestorage.app

# AI & Comms Providers (optional in Judge Sandbox mode)
OPENAI_API_KEY=sk-your-openai-key
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your-twilio-auth-token
TWILIO_FROM_NUMBER=+10000000000
WHATSAPP_CLOUD_TOKEN=your-whatsapp-cloud-token
WHATSAPP_PHONE_NUMBER_ID=your-phone-number-id
```

### 2. Run Redis & `amira-backend`

For production BullMQ and state durability, configure Redis with AOF persistence and `noeviction`:

```bash
redis-server --appendonly yes --appendfsync everysec --maxmemory-policy noeviction
```

Start the TypeScript backend:

```bash
cd amira-app-main/amira-backend
npm install
npm run typecheck
npm run build
npm run dev       # Development (or `npm start` for compiled dist/server.js)
```

### 3. Run the Mobile App & Build with EAS

```bash
cd amira-app-main
npm install
npx expo start
```

> **Mobile Build Configuration Note:** The map tab (`app/(tabs)/map.tsx`) uses an embedded Leaflet WebView with CARTO raster tiles (no Google Maps API key required in Expo Go), and `utils/backgroundService.ts` is configured for `https://amira-backend-ou6t.onrender.com` and Cloudinary audio uploads. For EAS standalone builds, verify your credentials in [`app.json`](./app.json) and [`eas.json`](./eas.json).

```bash
eas build --platform android --profile preview
eas build --platform android --profile production
eas build --platform ios --profile production
```

### 4. Deploy Firebase Hosting (`public/track/`)

```bash
cd amira-app-main
firebase login
firebase deploy --only hosting
```

---

## ✅ End-to-End Smoke Test

1. **Automated Multi-Agent & Trace Verification (`amira-backend/`):**
   ```bash
   cd amira-app-main/amira-backend
   npm run test:agents
   ```
   Confirms `POST /v1/incidents/simulate` (`forced_sms_failure`) logs `send_sms_alert` failure → autonomous `send_whatsapp_fallback` → `queue_guardian_call` → `lookup_nearest_safe_havens` → `ForensicAgent` SHA-256/PDF generation, enforces `401` on unauthenticated `/trace`, and streams `agent:trace:history` over Socket.io `/track`.
2. **Browser Judge Sandbox Check:**
   - **Live Demo URL:** Open [`https://amira-22213.web.app/track/`](https://amira-22213.web.app/track/).
   - **Local Dev URL:** Start `npm run dev` in `amira-backend/` and visit `http://localhost:5000/track/`.
   - Click **⚡ Run Simulation** to watch the trace cards, expandable tool JSON payloads, GPS trail, and forensic PDF report populate live.
3. **Offline Mobile SOS → Reconnect Flow:**
   Add a guardian in `app/(tabs)/profile.tsx`, enable airplane mode, trigger SOS on `app/(tabs)/index.tsx` to verify local SMS + `utils/sosQueue.ts` WhatsApp buffering, then restore connectivity and verify `NetInfo` flushes queued messages.

---

## App Preview

![AMIRA Mobile App Showcase](docs/AMIRA-Preview.png)

---

*Intelligent protection. Zero friction. Always on.*
