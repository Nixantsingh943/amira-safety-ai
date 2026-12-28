import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Router, Response } from 'express';
import * as admin from 'firebase-admin';
import { z } from 'zod';
import {
  AuthedRequest,
  isFirebaseAdminConfigured,
  requireFirebaseAuth,
  requireIncidentAccess,
} from '../middleware/authGuard';
import { store } from '../services/redisClient';
import {
  ForensicReportJson,
  getForensicsQueue,
  processCloudinaryForensicsPayload,
  processForensicsPayload,
} from '../workers/forensicsWorker';

export const evidenceRouter = Router();

const STAGING_ROOT =
  process.env.EVIDENCE_STAGING_DIR ?? path.join(os.tmpdir(), 'amira-evidence-staging');

const chunkSchema = z.object({
  sosId: z.string().min(4).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  chunkIndex: z.number().int().min(0).max(2000),
  totalChunks: z.number().int().min(1).max(2000),
  ivBase64: z.string().min(12),
  cipherBase64: z.string().min(20),
});

const chunkFinalizeSchema = z.object({
  sosId: z.string().min(4).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  totalChunks: z.number().int().min(1).max(2000),
  totalBytes: z.number().int().positive().max(150 * 1024 * 1024),
  keyBase64: z.string().min(32),
  mimeType: z
    .enum(['audio/m4a', 'audio/mp4', 'audio/aac', 'audio/wav'])
    .default('audio/m4a'),
});

const cloudinaryFinalizeSchema = z.object({
  sosId: z.string().min(4).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  audioUrl: z.string().url(),
  sha256: z.string().min(16).max(128).optional(),
});

const finalizeSchema = z.union([cloudinaryFinalizeSchema, chunkFinalizeSchema]);

async function assertIncidentOwner(sosId: string, uid: string): Promise<boolean> {
  if (isFirebaseAdminConfigured()) {
    const snap = await admin.firestore().collection('sos_incidents').doc(sosId).get();
    if (snap.exists) {
      return snap.data()?.uid === uid;
    }
  }
  const boundUid = await store.get(`sos:owner:${sosId}`);
  if (!boundUid) {
    await store.set(`sos:owner:${sosId}`, uid, 86400, true);
    return true;
  }
  return boundUid === uid;
}

evidenceRouter.post(
  '/chunk',
  requireFirebaseAuth,
  async (req: AuthedRequest, res: Response) => {
    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const parsed = chunkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid chunk payload', details: parsed.error.flatten() });
      return;
    }

    const { sosId, chunkIndex, totalChunks, ivBase64, cipherBase64 } = parsed.data;
    if (chunkIndex >= totalChunks) {
      res.status(400).json({ error: 'chunkIndex out of bounds' });
      return;
    }

    const isOwner = await assertIncidentOwner(sosId, req.uid!);
    if (!isOwner) {
      res.status(403).json({ error: 'Forbidden: incident belongs to another user' });
      return;
    }

    const ivBuf = Buffer.from(ivBase64, 'base64');
    const cipherBuf = Buffer.from(cipherBase64, 'base64');
    if (ivBuf.length !== 12 || cipherBuf.length < 17) {
      res.status(400).json({ error: 'Malformed AES-GCM IV or ciphertext' });
      return;
    }

    const chunkKey = `evidence:chunk:${sosId}:${chunkIndex}`;
    const locked = await store.set(chunkKey, idempotencyKey, 86400, true);
    if (!locked) {
      res.status(409).json({ status: 'already_uploaded', chunkIndex });
      return;
    }

    try {
      const stagingDir = path.join(STAGING_ROOT, sosId);
      await fsp.mkdir(stagingDir, { recursive: true });
      await Promise.all([
        fsp.writeFile(path.join(stagingDir, `${chunkIndex}.bin`), cipherBuf),
        fsp.writeFile(
          path.join(stagingDir, `${chunkIndex}.json`),
          JSON.stringify({ ivBase64, idempotencyKey })
        ),
      ]);

      const countRaw = await store.get(`evidence:chunks_count:${sosId}`);
      const nextCount = (countRaw ? Number(countRaw) : 0) + 1;
      await store.set(`evidence:chunks_count:${sosId}`, String(nextCount), 86400);

      res.status(200).json({ received: chunkIndex });
    } catch (err) {
      await store.del(chunkKey);
      res.status(500).json({ error: 'Failed to stage chunk', detail: (err as Error).message });
    }
  }
);

evidenceRouter.post(
  '/finalize',
  requireFirebaseAuth,
  async (req: AuthedRequest, res: Response) => {
    const parsed = finalizeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid finalize payload', details: parsed.error.flatten() });
      return;
    }

    const sosId = parsed.data.sosId;
    const idempotencyKey =
      req.header('Idempotency-Key') ??
      ('audioUrl' in parsed.data ? `cloudinary_${sosId}_${parsed.data.sha256 || 'latest'}` : undefined);

    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const isOwner = await assertIncidentOwner(sosId, req.uid!);
    if (!isOwner) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const apiBase =
      process.env.PUBLIC_API_BASE_URL ?? 'https://amira-backend-ou6t.onrender.com';

    // Direct Cloudinary audioUrl path (no Firebase Storage required)
    if ('audioUrl' in parsed.data) {
      const finalizeLock = `evidence:finalized:${sosId}`;
      const acquired = await store.set(finalizeLock, idempotencyKey, 86400, true);
      if (acquired) {
        await processCloudinaryForensicsPayload({
          sosId,
          uid: req.uid!,
          audioUrl: parsed.data.audioUrl,
          sha256: parsed.data.sha256,
        });
      }

      res.status(200).json({
        status: 'completed',
        forensicJobId: `forensic_${sosId}`,
        signedUrl: `${apiBase}/v1/evidence/${sosId}/urls`,
      });
      return;
    }

    const { totalChunks, totalBytes, keyBase64, mimeType } = parsed.data;
    const keyBuf = Buffer.from(keyBase64, 'base64');
    if (keyBuf.length !== 32) {
      res.status(400).json({ error: 'Invalid AES-256 key length' });
      return;
    }

    const uploadedCount = Number((await store.get(`evidence:chunks_count:${sosId}`)) ?? '0');
    if (uploadedCount < totalChunks) {
      res.status(422).json({
        error: 'Incomplete upload: missing chunks',
        uploadedCount,
        totalChunks,
      });
      return;
    }

    const finalizeLock = `evidence:finalized:${sosId}`;
    const acquired = await store.set(finalizeLock, idempotencyKey, 86400, true);
    const stagingDir = path.join(STAGING_ROOT, sosId);

    if (acquired) {
      const payload = {
        sosId,
        uid: req.uid!,
        totalChunks,
        totalBytes,
        keyBase64,
        mimeType,
        stagingDir,
      };
      const queue = getForensicsQueue();
      if (queue) {
        await queue.add('process-evidence', payload, { jobId: `forensic_${sosId}` });
      } else {
        // Fallback asynchronous execution when BullMQ/Redis is unavailable
        void processForensicsPayload(payload).catch(() => {});
      }
    }

    res.status(202).json({
      status: 'processing',
      forensicJobId: `forensic_${sosId}`,
      signedUrl: `${apiBase}/v1/evidence/${sosId}/urls`,
    });
  }
);

evidenceRouter.get(
  '/:sosId/urls',
  requireIncidentAccess,
  async (req: AuthedRequest, res: Response) => {
    const sosId = typeof req.params.sosId === 'string' ? req.params.sosId : req.params.sosId[0];

    // 1. Check cached forensic report in Redis/store (works for both real & simulated incidents)
    const cachedReportRaw = await store.get(`forensic:report:${sosId}`);
    if (cachedReportRaw) {
      const report = JSON.parse(cachedReportRaw) as ForensicReportJson;
      const tokenQuery =
        typeof req.query.token === 'string'
          ? `?token=${encodeURIComponent(req.query.token)}`
          : '';
      const apiBase = process.env.PUBLIC_API_BASE_URL ?? '';

      let audioSigned: string | null =
        report.integrity.audioStoragePath?.startsWith('http')
          ? report.integrity.audioStoragePath
          : null;
      let pdfSigned: string = `${apiBase}/v1/evidence/${sosId}/report.pdf${tokenQuery}`;
      let jsonSigned: string = `${apiBase}/v1/evidence/${sosId}/urls${tokenQuery}`;

      if (isFirebaseAdminConfigured() && process.env.FIREBASE_STORAGE_BUCKET) {
        const snap = await admin.firestore().collection('sos_incidents').doc(sosId).get();
        const data = snap.data();
        if (data?.forensicStatus === 'completed' && data.audioStoragePath) {
          const bucket = admin.storage().bucket();
          const expires = Date.now() + 15 * 60 * 1000;
          const [audioUrl, pdfUrl, jsonUrl] = await Promise.all([
            bucket
              .file(data.audioStoragePath as string)
              .getSignedUrl({ version: 'v4', action: 'read', expires }),
            bucket
              .file(data.reportPdfPath as string)
              .getSignedUrl({ version: 'v4', action: 'read', expires }),
            bucket
              .file(data.reportJsonPath as string)
              .getSignedUrl({ version: 'v4', action: 'read', expires }),
          ]);
          audioSigned = audioUrl[0];
          pdfSigned = pdfUrl[0];
          jsonSigned = jsonUrl[0];
        }
      }

      res.json({
        sosId,
        forensicStatus: 'completed',
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        audioSha256: report.integrity.audioSha256,
        threatSeverity: report.threatAnalysis.severity,
        urls: {
          audio: audioSigned,
          reportPdf: pdfSigned,
          reportJson: jsonSigned,
        },
        report: {
          threatAnalysis: report.threatAnalysis,
          transcript: report.transcript,
          gpsTrailSummary: report.gpsTrailSummary,
        },
      });
      return;
    }

    res.status(202).json({
      forensicStatus: 'processing',
      message: 'Forensic report is still being generated.',
    });
  }
);

evidenceRouter.get(
  '/:sosId/report.pdf',
  requireIncidentAccess,
  async (req: AuthedRequest, res: Response) => {
    const sosId = typeof req.params.sosId === 'string' ? req.params.sosId : req.params.sosId[0];
    const pdfB64 = await store.get(`forensic:pdf:${sosId}`);
    if (!pdfB64) {
      res.status(404).json({ error: 'PDF report not available yet' });
      return;
    }
    const buf = Buffer.from(pdfB64, 'base64');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="AMIRA_Forensic_${sosId}.pdf"`
    );
    res.send(buf);
  }
);
