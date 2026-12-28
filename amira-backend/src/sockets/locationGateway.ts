import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import * as admin from 'firebase-admin';
import { z } from 'zod';
import { getRedisClient, isRedisReady, store } from '../services/redisClient';
import { getAllowedOrigins } from '../services/corsConfig';
import {
  appendTrailPoint,
  getIncidentState,
  registerIncidentStreamEmitters,
  resolveSosIdByShareToken,
} from '../agents/incidentState';
import { isFirebaseTokenVerifierConfigured } from '../middleware/authGuard';

const locationUpdateSchema = z.object({
  sosId: z.string().min(4),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  speed: z.number().nullable().optional(),
  heading: z.number().nullable().optional(),
  accuracy: z.number().nullable().optional(),
  batteryPct: z.number().min(0).max(100).nullable().optional(),
  audioRecording: z.boolean().optional(),
  timestamp: z.number(),
});

interface AuthenticatedSocket extends Socket {
  data: {
    uid?: string;
    role: 'victim' | 'guardian';
    sosId?: string;
  };
}

export function initLocationGateway(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: {
      origin: getAllowedOrigins(),
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
  });

  if (isRedisReady()) {
    const base = getRedisClient();
    if (base) {
      const pubClient = base.duplicate();
      const subClient = base.duplicate();
      pubClient.on('error', () => {});
      subClient.on('error', () => {});
      io.adapter(createAdapter(pubClient, subClient));
    }
  }

  const trackNs = io.of('/track');

  // Wire IncidentState trace & phase updates to Socket.io rooms
  registerIncidentStreamEmitters(
    (sosId, step) => {
      trackNs.to(`sos:${sosId}`).emit('agent:trace', step);
    },
    (sosId, state) => {
      trackNs.to(`sos:${sosId}`).emit('incident:state', {
        sosId: state.sosId,
        phase: state.phase,
        riskAssessment: state.riskAssessment,
        dispatchOutcome: state.dispatchOutcome,
        forensicSummary: state.forensicSummary,
      });
    }
  );

  trackNs.use(async (socket: AuthenticatedSocket, next) => {
    try {
      const idToken = socket.handshake.auth?.idToken as string | undefined;
      const shareToken = socket.handshake.auth?.shareToken as string | undefined;

      if (shareToken) {
        const sosId = await resolveSosIdByShareToken(shareToken);
        if (!sosId) {
          return next(new Error('Invalid or expired share token'));
        }
        socket.data = { role: 'guardian', sosId };
        return next();
      }

      if (idToken && isFirebaseTokenVerifierConfigured()) {
        const decoded = await admin.auth().verifyIdToken(idToken);
        socket.data = { uid: decoded.uid, role: 'victim' };
        return next();
      }

      return next(new Error('Unauthorized socket connection'));
    } catch {
      return next(new Error('Authentication failed'));
    }
  });

  trackNs.on('connection', (socket: AuthenticatedSocket) => {
    if (socket.data.role === 'guardian' && socket.data.sosId) {
      const sosId = socket.data.sosId;
      const room = `sos:${sosId}`;
      void socket.join(room);

      void (async () => {
        const [latest, state] = await Promise.all([
          store.hgetall(`sos:latest:${sosId}`),
          getIncidentState(sosId),
        ]);

        const latestFallback =
          Object.keys(latest).length > 0
            ? latest
            : state
              ? {
                  lat: state.telemetry.latitude,
                  lng: state.telemetry.longitude,
                  speed: state.telemetry.speedMs ?? 0,
                  heading: state.telemetry.headingDeg ?? null,
                  accuracy: state.telemetry.accuracyMeters ?? 12,
                  batteryPct: state.telemetry.batteryPct ?? null,
                  timestamp: state.telemetry.timestamp,
                }
              : null;

        socket.emit('location:snapshot', {
          sosId,
          mode: state?.triggerSource === 'SAFE_WALK_ANOMALY' ? 'SAFE_WALK' : 'SOS',
          reason: state?.reason ?? 'Emergency SOS',
          userName: state?.userName ?? 'AMIRA User',
          userPhone: state?.userPhone ?? null,
          status: state?.phase === 'RESOLVED' ? 'resolved' : 'active',
          phase: state?.phase ?? 'ACTIVE_MONITORING',
          isSimulation: state?.isSimulation ?? false,
          riskAssessment: state?.riskAssessment ?? null,
          dispatchOutcome: state?.dispatchOutcome ?? null,
          forensicSummary: state?.forensicSummary ?? null,
          latest: latestFallback,
          trail: state?.trail ?? [],
        });

        if (state && state.trace.length > 0) {
          socket.emit('agent:trace:history', state.trace);
        }
      })();
    }

    socket.on('location:emit', async (rawPayload: unknown) => {
      if (socket.data.role !== 'victim' || !socket.data.uid) return;
      const parsed = locationUpdateSchema.safeParse(rawPayload);
      if (!parsed.success) return;

      const pt = parsed.data;
      trackNs.to(`sos:${pt.sosId}`).emit('location:update', pt);

      await Promise.all([
        store.hset(
          `sos:latest:${pt.sosId}`,
          {
            lat: String(pt.lat),
            lng: String(pt.lng),
            speed: String(pt.speed ?? 0),
            heading: pt.heading !== null && pt.heading !== undefined ? String(pt.heading) : '',
            accuracy: pt.accuracy !== null && pt.accuracy !== undefined ? String(pt.accuracy) : '',
            batteryPct: pt.batteryPct !== null && pt.batteryPct !== undefined ? String(pt.batteryPct) : '',
            audioRecording: String(Boolean(pt.audioRecording)),
            timestamp: String(pt.timestamp),
          },
          86400
        ),
        appendTrailPoint(pt.sosId, {
          lat: pt.lat,
          lng: pt.lng,
          speed: pt.speed ?? null,
          heading: pt.heading ?? null,
          batteryPct: pt.batteryPct ?? null,
          timestamp: pt.timestamp,
        }),
      ]);
    });
  });

  return io;
}
