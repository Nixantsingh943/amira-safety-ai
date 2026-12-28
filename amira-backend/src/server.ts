import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import * as admin from 'firebase-admin';

import { connectRedis, isRedisReady } from './services/redisClient';
import { getAllowedOrigins } from './services/corsConfig';
import {
  isFirebaseAdminConfigured,
  requireFirebaseAuth,
  setFirebaseServiceAccountConfigured,
} from './middleware/authGuard';
import { handleTriggerIncident, incidentsRouter } from './routes/incidents';
import { routingRouter } from './routes/routing';
import { evidenceRouter } from './routes/evidence';
import { initLocationGateway } from './sockets/locationGateway';
import { startForensicsWorker } from './workers/forensicsWorker';

// Initialize Firebase Admin for JWT verification + optional Firestore/Storage credentials
if (!admin.apps.length) {
  const saPath = path.resolve(__dirname, '../serviceAccountKey.json');
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    admin.initializeApp({
      credential: admin.credential.cert(
        JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
      ),
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
    });
    setFirebaseServiceAccountConfigured(true);
  } else if (fs.existsSync(saPath)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sa = require(saPath);
    admin.initializeApp({
      credential: admin.credential.cert(sa),
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
    });
    setFirebaseServiceAccountConfigured(true);
  } else {
    admin.initializeApp({
      projectId: process.env.FIREBASE_PROJECT_ID || 'amira-22213',
    });
    setFirebaseServiceAccountConfigured(false);
  }
}

const app = express();
// Required on Render / reverse proxies so express-rate-limit reads X-Forwarded-For accurately
app.set('trust proxy', 1);
app.use(
  helmet({
    contentSecurityPolicy: false, // Allow Leaflet/Socket.io CDN assets in local /track/ view
  })
);
app.use(cors({ origin: getAllowedOrigins() }));
app.use(express.json({ limit: '4mb' }));

const sosRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
});

app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    uptimeSec: Math.round(process.uptime()),
    redisConnected: isRedisReady(),
    firebaseConfigured: admin.apps.length > 0,
    firebaseServiceAccountConfigured: isFirebaseAdminConfigured(),
    judgeSimulatorEnabled: process.env.ENABLE_JUDGE_SIMULATOR !== 'false',
  });
});

// Multi-Agent Incident Commander, Judge Simulator & Trace API
app.use('/v1/incidents', incidentsRouter);

// Backward-compatible SOS trigger alias routed through Incident Commander
app.post('/v1/sos/trigger', requireFirebaseAuth, sosRateLimiter, handleTriggerIncident);

// Spatial Safe-Route Scoring & Geohash-Cached Emergency POIs
app.use('/v1/routing', routingRouter);

// Encrypted Chunked Audio Evidence & Signed Forensic Reports
app.use('/v1/evidence', evidenceRouter);

// Serve static Guardian Dashboard (public/track/) for local/single-origin demos
const publicDir = path.resolve(__dirname, '../../public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

const server = http.createServer(app);
const PORT = Number(process.env.PORT || 10000);

async function startServer(): Promise<void> {
  await connectRedis(3000);
  initLocationGateway(server);
  if (isRedisReady()) {
    startForensicsWorker();
  }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `AMIRA Incident Commander listening on 0.0.0.0:${PORT} (redis=${isRedisReady() ? 'connected' : 'in-memory-fallback'})`
    );
  });
}

if (require.main === module) {
  void startServer();
}

export { app, server };
