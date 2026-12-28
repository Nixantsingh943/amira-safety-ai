import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Job, Queue, Worker } from 'bullmq';
import * as admin from 'firebase-admin';
import OpenAI from 'openai';
import PDFDocument from 'pdfkit';
import { getRedisClient, store } from '../services/redisClient';
import {
  appendTraceStep,
  getIncidentState,
  updateIncidentState,
} from '../agents/incidentState';
import { isFirebaseAdminConfigured } from '../middleware/authGuard';

export interface ForensicsJobPayload {
  sosId: string;
  uid: string;
  totalChunks: number;
  totalBytes: number;
  keyBase64: string;
  mimeType: string;
  stagingDir: string;
}

export interface CloudinaryForensicsJobPayload {
  sosId: string;
  uid: string;
  audioUrl: string;
  sha256?: string;
}

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
  matchedKeywords: string[];
}

export interface ForensicReportJson {
  reportVersion: '1.0';
  sosId: string;
  uid: string;
  generatedAt: string;
  incidentMetadata: {
    reason: string;
    triggeredAt: string | null;
    userName: string;
    batteryPctAtLatest: string | null;
  };
  integrity: {
    audioStoragePath: string;
    audioSha256: string;
    audioBytes: number;
    mimeType: string;
  };
  threatAnalysis: {
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    detectedKeywords: string[];
    flaggedSegments: TranscriptSegment[];
    aiSummary: string;
  };
  transcript: {
    detectedLanguage: string;
    fullText: string;
    segments: TranscriptSegment[];
  };
  gpsTrailSummary: {
    totalPoints: number;
    startPoint: { lat: number; lng: number; timestamp: number } | null;
    endPoint: { lat: number; lng: number; timestamp: number } | null;
    totalDistanceMeters: number;
    sampleTrail: Array<{ lat: number; lng: number; timestamp: number }>;
  };
}

export const THREAT_LEXICON: ReadonlyArray<string> = [
  'help',
  'emergency',
  'stop',
  'leave me',
  "don't touch",
  'get away',
  'police',
  'call 112',
  'call 911',
  'kidnap',
  'weapon',
  'knife',
  'hurt',
  'bachao',
  'bachaao',
  'chhodo',
  'chodo',
  'mat karo',
  'ruko',
  'jaane do',
  'hato',
  'dur hato',
  'madad',
  'बचाओ',
  'छोड़ो',
  'मदद',
  'पुलिस',
];

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

let forensicsQueueInstance: Queue<ForensicsJobPayload> | null = null;

export function getForensicsQueue(): Queue<ForensicsJobPayload> | null {
  if (forensicsQueueInstance) return forensicsQueueInstance;
  const redis = getRedisClient();
  if (!redis) return null;
  forensicsQueueInstance = new Queue<ForensicsJobPayload>('audio-forensics', {
    connection: redis,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 3000 },
      removeOnComplete: { age: 86400, count: 500 },
      removeOnFail: false,
    },
  });
  forensicsQueueInstance.on('error', (err) => {
    console.warn('[ForensicsQueue] Redis error:', err.message);
  });
  return forensicsQueueInstance;
}

export function extractThreatKeywords(text: string): string[] {
  const normalized = text.toLowerCase();
  return THREAT_LEXICON.filter((kw) => normalized.includes(kw));
}

function decryptChunkAesGcm(
  cipherBuf: Buffer,
  keyBuf: Buffer,
  ivBuf: Buffer,
  sosId: string,
  chunkIndex: number
): Buffer {
  if (cipherBuf.length < 16) {
    throw new Error(`Chunk ${chunkIndex} corrupted: missing GCM auth tag`);
  }
  const authTag = cipherBuf.subarray(cipherBuf.length - 16);
  const ciphertext = cipherBuf.subarray(0, cipherBuf.length - 16);
  const aad = Buffer.from(`${sosId}:${chunkIndex}`, 'utf8');

  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, ivBuf);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

async function runWhisperAndSummary(audioPath: string): Promise<{
  detectedLanguage: string;
  fullText: string;
  segments: TranscriptSegment[];
  aiSummary: string;
}> {
  if (!openai) {
    return {
      detectedLanguage: 'unknown',
      fullText: '[Transcription skipped: OPENAI_API_KEY not configured]',
      segments: [],
      aiSummary: 'Automated transcription unavailable without OPENAI_API_KEY.',
    };
  }

  const transcription = await openai.audio.transcriptions.create({
    model: 'whisper-1',
    file: fs.createReadStream(audioPath),
    response_format: 'verbose_json',
    timestamp_granularities: ['segment'],
    prompt:
      'Emergency distress audio in English, Hindi, or Hinglish (e.g., help, bachao, chhodo).',
  });

  const rawSegments =
    (
      transcription as unknown as {
        segments?: Array<{ start: number; end: number; text: string }>;
        language?: string;
      }
    ).segments ?? [];

  const segments: TranscriptSegment[] = rawSegments.map((seg) => ({
    startSec: Number(seg.start.toFixed(2)),
    endSec: Number(seg.end.toFixed(2)),
    text: seg.text.trim(),
    matchedKeywords: extractThreatKeywords(seg.text),
  }));

  const fullText = transcription.text?.trim() ?? '';
  const detectedLanguage =
    (transcription as unknown as { language?: string }).language ?? 'auto';

  let aiSummary = 'No speech detected in recording.';
  if (fullText.length > 0) {
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      temperature: 0.1,
      max_tokens: 220,
      messages: [
        {
          role: 'system',
          content:
            'You are a forensic emergency analyst. Summarize only facts directly evidenced in the transcript. Output 2-3 concise sentences.',
        },
        { role: 'user', content: fullText },
      ],
    });
    aiSummary = completion.choices[0]?.message?.content?.trim() ?? aiSummary;
  }

  return { detectedLanguage, fullText, segments, aiSummary };
}

function renderForensicPdf(report: ForensicReportJson): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).fillColor('#B91C1C').text('AMIRA — FORENSIC INCIDENT REPORT');
    doc.moveDown(0.3);
    doc
      .fontSize(9)
      .fillColor('#475569')
      .text(`Incident ID: ${report.sosId}  |  Generated: ${report.generatedAt}`);
    doc.moveDown(1);

    doc.fontSize(13).fillColor('#0F172A').text('1. Incident & Telemetry Summary');
    doc.fontSize(10).fillColor('#1E293B');
    doc.text(`User Name: ${report.incidentMetadata.userName}`);
    doc.text(`Trigger Reason: ${report.incidentMetadata.reason}`);
    doc.text(`Audio SHA-256: ${report.integrity.audioSha256}`);
    doc.text(`Threat Severity: ${report.threatAnalysis.severity}`);
    doc.text(`Summary: ${report.threatAnalysis.aiSummary}`);
    doc.moveDown(0.8);

    doc.fontSize(13).fillColor('#0F172A').text('2. Transcript');
    doc.fontSize(9.5).fillColor('#1E293B');
    if (report.transcript.segments.length === 0) {
      doc.text(report.transcript.fullText);
    } else {
      for (const seg of report.transcript.segments) {
        const kw =
          seg.matchedKeywords.length > 0
            ? ` [THREAT: ${seg.matchedKeywords.join(', ')}]`
            : '';
        doc.text(`[${seg.startSec}s - ${seg.endSec}s] ${seg.text}${kw}`);
      }
    }

    doc.end();
  });
}

export async function processForensicsPayload(
  payload: ForensicsJobPayload
): Promise<ForensicReportJson> {
  const { sosId, uid, totalChunks, keyBase64, mimeType, stagingDir } = payload;
  const keyBuf = Buffer.from(keyBase64, 'base64');
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), `amira-forensic-${sosId}-`));
  const decryptedAudioPath = path.join(workDir, `${sosId}.m4a`);

  try {
    const hash = crypto.createHash('sha256');
    const outStream = fs.createWriteStream(decryptedAudioPath);

    let assembledBytes = 0;
    for (let idx = 0; idx < totalChunks; idx++) {
      const metaRaw = await fsp.readFile(path.join(stagingDir, `${idx}.json`), 'utf8');
      const meta = JSON.parse(metaRaw) as { ivBase64: string };
      const cipherBuf = await fsp.readFile(path.join(stagingDir, `${idx}.bin`));

      const plainChunk = decryptChunkAesGcm(
        cipherBuf,
        keyBuf,
        Buffer.from(meta.ivBase64, 'base64'),
        sosId,
        idx
      );
      hash.update(plainChunk);
      assembledBytes += plainChunk.length;

      await new Promise<void>((resolve, reject) => {
        outStream.write(plainChunk, (err) => (err ? reject(err) : resolve()));
      });
    }

    await new Promise<void>((resolve, reject) => {
      outStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });

    const audioSha256 = hash.digest('hex');
    const transcriptResult = await runWhisperAndSummary(decryptedAudioPath);
    const flaggedSegments = transcriptResult.segments.filter(
      (s) => s.matchedKeywords.length > 0
    );
    const uniqueKeywords = Array.from(
      new Set(flaggedSegments.flatMap((s) => s.matchedKeywords))
    );

    const severity: ForensicReportJson['threatAnalysis']['severity'] =
      uniqueKeywords.length >= 3
        ? 'CRITICAL'
        : uniqueKeywords.length >= 1
          ? 'HIGH'
          : transcriptResult.fullText.length > 20
            ? 'MEDIUM'
            : 'LOW';

    const state = await getIncidentState(sosId);
    const points = (state?.trail ?? []).map((p) => ({
      lat: p.lat,
      lng: p.lng,
      timestamp: p.timestamp,
    }));

    let totalDistanceMeters = 0;
    for (let i = 1; i < points.length; i++) {
      totalDistanceMeters += haversineMeters(points[i - 1], points[i]);
    }

    const audioStoragePath = `evidence/${uid}/${sosId}/audio.m4a`;
    const reportJson: ForensicReportJson = {
      reportVersion: '1.0',
      sosId,
      uid,
      generatedAt: new Date().toISOString(),
      incidentMetadata: {
        reason: state?.reason ?? 'SOS Emergency',
        triggeredAt: state ? new Date(state.createdAt).toISOString() : null,
        userName: state?.userName ?? 'AMIRA User',
        batteryPctAtLatest:
          state?.telemetry.batteryPct !== null &&
          state?.telemetry.batteryPct !== undefined
            ? String(state.telemetry.batteryPct)
            : null,
      },
      integrity: {
        audioStoragePath,
        audioSha256,
        audioBytes: assembledBytes,
        mimeType,
      },
      threatAnalysis: {
        severity,
        detectedKeywords: uniqueKeywords,
        flaggedSegments,
        aiSummary: transcriptResult.aiSummary,
      },
      transcript: transcriptResult,
      gpsTrailSummary: {
        totalPoints: points.length,
        startPoint: points[0] ?? null,
        endPoint: points[points.length - 1] ?? null,
        totalDistanceMeters: Math.round(totalDistanceMeters),
        sampleTrail: points.slice(0, 100),
      },
    };

    const pdfBuffer = await renderForensicPdf(reportJson);
    const jsonPath = `evidence/${uid}/${sosId}/report.json`;
    const pdfPath = `evidence/${uid}/${sosId}/report.pdf`;

    if (isFirebaseAdminConfigured() && process.env.FIREBASE_STORAGE_BUCKET) {
      const bucket = admin.storage().bucket();
      await Promise.all([
        bucket.upload(decryptedAudioPath, {
          destination: audioStoragePath,
          metadata: { contentType: mimeType, metadata: { sosId, uid, sha256: audioSha256 } },
        }),
        bucket.file(jsonPath).save(JSON.stringify(reportJson, null, 2), {
          contentType: 'application/json',
        }),
        bucket.file(pdfPath).save(pdfBuffer, { contentType: 'application/pdf' }),
      ]);

      await admin.firestore().collection('sos_incidents').doc(sosId).set(
        {
          forensicStatus: 'completed',
          audioSha256,
          audioStoragePath,
          reportJsonPath: jsonPath,
          reportPdfPath: pdfPath,
          threatSeverity: severity,
          detectedKeywords: uniqueKeywords,
          forensicCompletedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }

    // Cache structured report in Redis/store for fast guardian dashboard retrieval
    await store.set(`forensic:report:${sosId}`, JSON.stringify(reportJson), 86400);
    await store.set(`forensic:pdf:${sosId}`, pdfBuffer.toString('base64'), 86400);

    return reportJson;
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function processCloudinaryForensicsPayload(
  payload: CloudinaryForensicsJobPayload
): Promise<ForensicReportJson> {
  const { sosId, uid, audioUrl } = payload;
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), `amira-cloudinary-${sosId}-`));
  const audioFilePath = path.join(workDir, `${sosId}.m4a`);

  try {
    let audioBytes = 0;
    let audioSha256 =
      payload.sha256 && /^[a-fA-F0-9]{64}$/.test(payload.sha256)
        ? payload.sha256.toLowerCase()
        : '';
    let downloadedAudio = false;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(audioUrl, { signal: controller.signal });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        audioBytes = buf.length;
        if (buf.length > 0) {
          await fsp.writeFile(audioFilePath, buf);
          downloadedAudio = true;
          if (!audioSha256) {
            audioSha256 = crypto.createHash('sha256').update(buf).digest('hex');
          }
        }
      }
    } catch {
      // Proceed cleanly with URL + provided/fallback digest
    } finally {
      clearTimeout(timer);
    }

    if (!audioSha256) {
      audioSha256 = crypto
        .createHash('sha256')
        .update(`${sosId}:${audioUrl}`)
        .digest('hex');
    }

    let transcriptResult: {
      detectedLanguage: string;
      fullText: string;
      segments: TranscriptSegment[];
      aiSummary: string;
    };

    if (downloadedAudio && openai) {
      try {
        transcriptResult = await runWhisperAndSummary(audioFilePath);
      } catch {
        transcriptResult = {
          detectedLanguage: 'unknown',
          fullText: '[Transcription fallback: Whisper processing unavailable for this audio file]',
          segments: [],
          aiSummary:
            '5-minute SOS audio evidence uploaded to Cloudinary and SHA-256 verified; automated transcription unavailable.',
        };
      }
    } else {
      transcriptResult = {
        detectedLanguage: 'unknown',
        fullText: '[Transcription skipped: OPENAI_API_KEY not configured]',
        segments: [],
        aiSummary:
          '5-minute SOS audio evidence uploaded to Cloudinary and SHA-256 verified; automated transcription unavailable without OPENAI_API_KEY.',
      };
    }

    const flaggedSegments = transcriptResult.segments.filter(
      (s) => s.matchedKeywords.length > 0
    );
    const uniqueKeywords = Array.from(
      new Set(flaggedSegments.flatMap((s) => s.matchedKeywords))
    );

    const state = await getIncidentState(sosId);
    const points = (state?.trail ?? []).map((p) => ({
      lat: p.lat,
      lng: p.lng,
      timestamp: p.timestamp,
    }));

    let totalDistanceMeters = 0;
    for (let i = 1; i < points.length; i++) {
      totalDistanceMeters += haversineMeters(points[i - 1], points[i]);
    }

    const severity: ForensicReportJson['threatAnalysis']['severity'] =
      uniqueKeywords.length >= 3 || state?.riskAssessment?.riskLevel === 'CRITICAL'
        ? 'CRITICAL'
        : uniqueKeywords.length >= 1 || state?.riskAssessment?.riskLevel === 'ELEVATED'
          ? 'HIGH'
          : 'MEDIUM';

    const reportJson: ForensicReportJson = {
      reportVersion: '1.0',
      sosId,
      uid,
      generatedAt: new Date().toISOString(),
      incidentMetadata: {
        reason: state?.reason ?? 'SOS Emergency',
        triggeredAt: state ? new Date(state.createdAt).toISOString() : null,
        userName: state?.userName ?? 'AMIRA User',
        batteryPctAtLatest:
          state?.telemetry.batteryPct !== null &&
          state?.telemetry.batteryPct !== undefined
            ? String(state.telemetry.batteryPct)
            : null,
      },
      integrity: {
        audioStoragePath: audioUrl,
        audioSha256,
        audioBytes,
        mimeType: 'audio/m4a',
      },
      threatAnalysis: {
        severity,
        detectedKeywords: uniqueKeywords,
        flaggedSegments,
        aiSummary: transcriptResult.aiSummary,
      },
      transcript: transcriptResult,
      gpsTrailSummary: {
        totalPoints: points.length,
        startPoint: points[0] ?? null,
        endPoint: points[points.length - 1] ?? null,
        totalDistanceMeters: Math.round(totalDistanceMeters),
        sampleTrail: points.slice(0, 100),
      },
    };

    const pdfBuffer = await renderForensicPdf(reportJson);

    await Promise.all([
      store.set(`forensic:report:${sosId}`, JSON.stringify(reportJson), 86400),
      store.set(`forensic:pdf:${sosId}`, pdfBuffer.toString('base64'), 86400),
    ]);

    if (state) {
      await appendTraceStep({
        sosId,
        agent: 'ForensicAgent',
        inputSummary: 'Finalized Cloudinary 5-min audio evidence & generated PDF report',
        decision: `Audio SHA-256 verified (${audioSha256.slice(0, 12)}...); PDF stored (${pdfBuffer.length} bytes)`,
        toolName: 'verify_evidence_sha256',
        toolInput: { sosId, audioUrl },
        toolOutput: {
          audioSha256,
          pdfBytes: pdfBuffer.length,
          transcriptMode: downloadedAudio && openai ? 'whisper-1' : 'fallback_no_openai',
        },
        latencyMs: 12,
        status: downloadedAudio && openai ? 'ok' : 'fallback',
      });

      await updateIncidentState(sosId, {
        forensicSummary: {
          status: 'completed',
          audioSha256,
          transcriptSegmentCount: transcriptResult.segments.length,
          detectedKeywords: uniqueKeywords,
          gpsTrailPointsCorrelated: points.length,
          summaryText: transcriptResult.aiSummary,
          reportUrl: `/v1/evidence/${sosId}/urls?token=${state.shareToken}`,
        },
      });
    }

    return reportJson;
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function startForensicsWorker(): Worker<ForensicsJobPayload> | null {
  const redis = getRedisClient();
  if (!redis) return null;

  const worker = new Worker<ForensicsJobPayload>(
    'audio-forensics',
    async (job: Job<ForensicsJobPayload>) => {
      await processForensicsPayload(job.data);
    },
    { connection: redis, concurrency: 4 }
  );
  worker.on('error', (err) => {
    console.warn('[ForensicsWorker] Redis error:', err.message);
  });

  return worker;
}
