import assert from 'node:assert/strict';
import http from 'node:http';
import { io as ioClient } from 'socket.io-client';
import { app } from '../src/server';
import { initLocationGateway } from '../src/sockets/locationGateway';

async function main() {
  const server = http.createServer(app);
  initLocationGateway(server);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Trigger Judge Sandbox simulation (forced SMS failure -> WhatsApp fallback)
    const simRes = await fetch(`${baseUrl}/v1/incidents/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'forced_sms_failure' }),
    });
    assert.equal(simRes.status, 201, 'Simulate endpoint must return 201');
    const simData = (await simRes.json()) as {
      sosId: string;
      shareToken: string;
      phase: string;
      dispatchOutcome: {
        smsDelivered: boolean;
        whatsappFallbackUsed: boolean;
        whatsappDelivered: boolean;
        guardianCallQueued: boolean;
      };
      forensicSummary: { status: string; audioSha256: string | null };
      trace: Array<{ agent: string; toolName: string; status: string }>;
    };

    assert.equal(simData.phase, 'ACTIVE_MONITORING');
    assert.equal(simData.dispatchOutcome.smsDelivered, false);
    assert.equal(simData.dispatchOutcome.whatsappFallbackUsed, true);
    assert.equal(simData.dispatchOutcome.whatsappDelivered, true);
    assert.equal(simData.dispatchOutcome.guardianCallQueued, true);
    assert.equal(simData.forensicSummary.status, 'completed');
    assert.ok(simData.forensicSummary.audioSha256);

    const hasSmsFailure = simData.trace.some(
      (t) => t.toolName === 'send_sms_alert' && t.status === 'failed'
    );
    const hasWaFallback = simData.trace.some(
      (t) => t.toolName === 'send_whatsapp_fallback' && t.status === 'fallback'
    );
    assert.ok(hasSmsFailure, 'Trace must record send_sms_alert failure');
    assert.ok(hasWaFallback, 'Trace must record autonomous send_whatsapp_fallback');

    // 2. Verify GET /v1/incidents/:sosId/trace authorization & response
    const unauthTrace = await fetch(`${baseUrl}/v1/incidents/${simData.sosId}/trace`);
    assert.equal(unauthTrace.status, 401, 'Trace without token must return 401');

    const traceRes = await fetch(
      `${baseUrl}/v1/incidents/${simData.sosId}/trace?token=${simData.shareToken}`
    );
    assert.equal(traceRes.status, 200);
    const traceBody = (await traceRes.json()) as { traceCount: number };
    assert.ok(traceBody.traceCount >= 9, 'Expected full multi-agent trace steps');

    // 3. Verify GET /v1/evidence/:sosId/urls returns completed forensic report & PDF link
    const evRes = await fetch(
      `${baseUrl}/v1/evidence/${simData.sosId}/urls?token=${simData.shareToken}`
    );
    assert.equal(evRes.status, 200);
    const evBody = (await evRes.json()) as {
      forensicStatus: string;
      urls: { reportPdf: string };
    };
    assert.equal(evBody.forensicStatus, 'completed');
    assert.ok(evBody.urls.reportPdf.includes('report.pdf'));

    // 4. Verify Socket.io /track connects with shareToken & receives trace history
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Socket trace history timeout')), 4000);
      const client = ioClient(`${baseUrl}/track`, {
        transports: ['websocket'],
        auth: { shareToken: simData.shareToken },
      });
      client.on('connect_error', reject);
      client.on('agent:trace:history', (history: unknown[]) => {
        if (Array.isArray(history) && history.length >= 9) {
          clearTimeout(timer);
          client.disconnect();
          resolve();
        }
      });
    });

    console.log(
      `✅ Commander verification passed: sosId=${simData.sosId}, traceSteps=${simData.trace.length}`
    );
  } finally {
    server.close();
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
