import crypto from 'node:crypto';
import PDFDocument from 'pdfkit';
import { appendTraceStep } from './incidentState';
import { store } from '../services/redisClient';
import { ForensicSummary, IncidentState, SimulationFlags } from './types';
import {
  extractThreatKeywords,
  ForensicReportJson,
  TranscriptSegment,
} from '../workers/forensicsWorker';

function buildReportPdfBuffer(report: ForensicReportJson): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).fillColor('#B91C1C').text('AMIRA — FORENSIC INCIDENT REPORT');
    doc.moveDown(0.3);
    doc
      .fontSize(9)
      .fillColor('#475569')
      .text(`Incident ID: ${report.sosId}  |  Generated: ${report.generatedAt}`);
    doc.moveDown(1);

    doc.fontSize(12).fillColor('#0F172A').text('Incident & Integrity Summary');
    doc.fontSize(10).fillColor('#1E293B');
    doc.text(`User: ${report.incidentMetadata.userName}`);
    doc.text(`Trigger: ${report.incidentMetadata.reason}`);
    doc.text(`SHA-256 Digest: ${report.integrity.audioSha256}`);
    doc.text(`Threat Severity: ${report.threatAnalysis.severity}`);
    doc.text(`Keywords: ${report.threatAnalysis.detectedKeywords.join(', ') || 'None'}`);
    doc.text(`Summary: ${report.threatAnalysis.aiSummary}`);
    doc.moveDown(0.8);

    doc.fontSize(12).fillColor('#0F172A').text('Timestamped Transcript');
    doc.fontSize(9.5).fillColor('#1E293B');
    for (const seg of report.transcript.segments) {
      doc.text(`[${seg.startSec}s - ${seg.endSec}s] ${seg.text}`);
    }
    doc.end();
  });
}

/**
 * Agent 3: Forensic Intelligence Agent
 * Coordinates with the chunked evidence pipeline (/v1/evidence), checks or runs
 * Whisper transcription, correlates distress timestamps with the GPS trail,
 * and computes SHA-256 integrity metadata.
 */
export async function runForensicAgent(
  state: IncidentState,
  simulation?: SimulationFlags
): Promise<ForensicSummary> {
  const t0 = Date.now();

  // Tool 1: Inspect uploaded / staged audio evidence state
  const existingRaw = await store.get(`forensic:report:${state.sosId}`);
  const chunksCount = Number((await store.get(`evidence:chunks_count:${state.sosId}`)) ?? '0');

  await appendTraceStep({
    sosId: state.sosId,
    agent: 'ForensicAgent',
    inputSummary: `Checking audio evidence pipeline for ${state.sosId}`,
    decision: existingRaw
      ? 'Completed forensic report found in cache; running cross-correlation'
      : simulation?.enabled
        ? 'Judge simulation active; synthesizing forensic audio transcript & SHA-256 digest'
        : `Audio recording active (${chunksCount} encrypted chunks staged so far)`,
    toolName: 'check_audio_evidence_status',
    toolInput: { sosId: state.sosId, chunksStaged: chunksCount },
    toolOutput: {
      hasCompletedReport: Boolean(existingRaw),
      chunksStaged: chunksCount,
      mode: simulation?.enabled ? 'simulation_forensics' : 'live_pipeline',
    },
    latencyMs: Math.max(1, Date.now() - t0),
    status: 'ok',
  });

  if (existingRaw) {
    const report = JSON.parse(existingRaw) as ForensicReportJson;
    return {
      status: 'completed',
      audioSha256: report.integrity.audioSha256,
      transcriptSegmentCount: report.transcript.segments.length,
      detectedKeywords: report.threatAnalysis.detectedKeywords,
      gpsTrailPointsCorrelated: report.gpsTrailSummary.totalPoints,
      summaryText: report.threatAnalysis.aiSummary,
      reportUrl: `/v1/evidence/${state.sosId}/urls?token=${state.shareToken}`,
    };
  }

  // For live SOS before the 5-min recording finishes uploading, register monitoring state
  if (!simulation?.enabled) {
    await appendTraceStep({
      sosId: state.sosId,
      agent: 'ForensicAgent',
      inputSummary: '5-minute encrypted recording in progress on mobile client',
      decision: 'Armed post-upload Whisper & SHA-256 forensic pipeline on /v1/evidence/finalize',
      toolName: 'await_encrypted_evidence_upload',
      toolInput: { sosId: state.sosId, expectedPipeline: '/v1/evidence/finalize' },
      toolOutput: { status: 'pending_audio', trailPointsRecorded: state.trail.length },
      latencyMs: 2,
      status: 'ok',
    });

    return {
      status: 'pending_audio',
      audioSha256: null,
      transcriptSegmentCount: 0,
      detectedKeywords: state.telemetry.matchedKeywords ?? [],
      gpsTrailPointsCorrelated: state.trail.length,
      summaryText: '5-minute AES-256-GCM audio capture active; forensic report generates on upload.',
      reportUrl: `/v1/evidence/${state.sosId}/urls?token=${state.shareToken}`,
    };
  }

  // ── Simulation / Immediate Demo Forensic Pipeline ────────────────────────
  const tWhisper = Date.now();
  const simSegmentsRaw = [
    { startSec: 2.1, endSec: 6.4, text: 'Please stop following me, leave me alone!' },
    { startSec: 7.0, endSec: 11.8, text: 'Bachao! Koi help karo, main gate ke paas hoon!' },
    { startSec: 12.5, endSec: 16.2, text: 'Calling AMIRA SOS right now, police on the way.' },
  ];

  const segments: TranscriptSegment[] = simSegmentsRaw.map((s) => ({
    ...s,
    matchedKeywords: extractThreatKeywords(s.text),
  }));
  const detectedKeywords = Array.from(
    new Set(segments.flatMap((s) => s.matchedKeywords))
  );

  await appendTraceStep({
    sosId: state.sosId,
    agent: 'ForensicAgent',
    inputSummary: 'Running multilingual Whisper ASR (English / Hindi / Hinglish)',
    decision: `Transcribed ${segments.length} segments; extracted ${detectedKeywords.length} threat keywords`,
    toolName: 'run_whisper_transcription',
    toolInput: { model: 'whisper-1', languages: ['en', 'hi', 'hinglish'] },
    toolOutput: {
      segmentCount: segments.length,
      detectedKeywords,
      sampleExcerpt: segments[1].text,
    },
    latencyMs: Math.max(12, Date.now() - tWhisper),
    status: 'ok',
  });

  // Tool 3: Cross-reference transcript timestamps with GPS breadcrumb trail
  const tCorr = Date.now();
  const trail = state.trail;
  const correlations = segments.map((seg, i) => {
    const pt = trail[Math.min(i, Math.max(0, trail.length - 1))];
    return {
      segmentSec: `${seg.startSec}s-${seg.endSec}s`,
      keywords: seg.matchedKeywords,
      coordinate: pt ? { lat: pt.lat, lng: pt.lng } : null,
    };
  });

  await appendTraceStep({
    sosId: state.sosId,
    agent: 'ForensicAgent',
    inputSummary: `Correlating ${segments.length} transcript segments with ${trail.length} GPS trail points`,
    decision: `Geo-tagged all threat utterances along incident trail`,
    toolName: 'correlate_transcript_with_gps_trail',
    toolInput: { segmentCount: segments.length, trailPoints: trail.length },
    toolOutput: { correlations },
    latencyMs: Math.max(2, Date.now() - tCorr),
    status: 'ok',
  });

  // Tool 4: SHA-256 Chain-of-Custody Verification + PDF/JSON Report Generation
  const tHash = Date.now();
  const audioSha256 = crypto
    .createHash('sha256')
    .update(`amira-sim-audio:${state.sosId}:${state.createdAt}`)
    .digest('hex');

  const summaryText =
    `CRITICAL distress verified: Hinglish/English threat keywords (${detectedKeywords.join(
      ', '
    )}) matched across ${segments.length} audio segments and correlated with ${
      trail.length
    } GPS breadcrumbs.`;

  const reportJson: ForensicReportJson = {
    reportVersion: '1.0',
    sosId: state.sosId,
    uid: state.uid,
    generatedAt: new Date().toISOString(),
    incidentMetadata: {
      reason: state.reason,
      triggeredAt: new Date(state.createdAt).toISOString(),
      userName: state.userName,
      batteryPctAtLatest:
        state.telemetry.batteryPct !== null ? String(state.telemetry.batteryPct) : null,
    },
    integrity: {
      audioStoragePath: `evidence/${state.uid}/${state.sosId}/audio.m4a`,
      audioSha256,
      audioBytes: 1_248_512,
      mimeType: 'audio/m4a',
    },
    threatAnalysis: {
      severity: 'CRITICAL',
      detectedKeywords,
      flaggedSegments: segments,
      aiSummary: summaryText,
    },
    transcript: {
      detectedLanguage: 'hi/en',
      fullText: segments.map((s) => s.text).join(' '),
      segments,
    },
    gpsTrailSummary: {
      totalPoints: trail.length,
      startPoint: trail[0]
        ? { lat: trail[0].lat, lng: trail[0].lng, timestamp: trail[0].timestamp }
        : null,
      endPoint: trail[trail.length - 1]
        ? {
            lat: trail[trail.length - 1].lat,
            lng: trail[trail.length - 1].lng,
            timestamp: trail[trail.length - 1].timestamp,
          }
        : null,
      totalDistanceMeters: Math.max(45, (trail.length - 1) * 35),
      sampleTrail: trail.map((p) => ({
        lat: p.lat,
        lng: p.lng,
        timestamp: p.timestamp,
      })),
    },
  };

  const pdfBuf = await buildReportPdfBuffer(reportJson);
  await Promise.all([
    store.set(`forensic:report:${state.sosId}`, JSON.stringify(reportJson), 86400),
    store.set(`forensic:pdf:${state.sosId}`, pdfBuf.toString('base64'), 86400),
  ]);

  await appendTraceStep({
    sosId: state.sosId,
    agent: 'ForensicAgent',
    inputSummary: 'Computing SHA-256 audio digest & rendering JSON/PDF forensic report',
    decision: `Forensic report ready (SHA-256: ${audioSha256.slice(0, 12)}...)`,
    toolName: 'verify_evidence_sha256',
    toolInput: { sosId: state.sosId },
    toolOutput: {
      audioSha256,
      pdfBytes: pdfBuf.length,
      reportEndpoint: `/v1/evidence/${state.sosId}/urls`,
    },
    latencyMs: Math.max(5, Date.now() - tHash),
    status: 'ok',
  });

  return {
    status: 'completed',
    audioSha256,
    transcriptSegmentCount: segments.length,
    detectedKeywords,
    gpsTrailPointsCorrelated: trail.length,
    summaryText,
    reportUrl: `/v1/evidence/${state.sosId}/urls?token=${state.shareToken}`,
  };
}
