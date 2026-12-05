import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  RemoteBrowserWorkerClient,
  findLocalChromeExecutable,
  getRemoteWorkerConfigFromEnv,
  selectStickyWorkerUrl,
  sharedLocalPlaywrightBackend,
} from '../src/browserDriver.js';
import { modelSupportsVision, stripImageContentForTextModel } from '../src/llmProviders.js';
import { EncryptedVault } from '../src/vault.js';
import { EphemeralVMManager, formatCleanTwoFactorHint } from '../src/vmManager.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const WORKER_SCRIPT = path.join(REPO_ROOT, 'browser-worker', 'server.mjs');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitForWorkerReady(port: number, secret: string, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { Authorization: `Bearer ${secret}` },
      });
      if (res.ok) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Browser worker on port ${port} did not become ready in ${timeoutMs}ms`);
}

function sendRawHttp(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.write(rawRequest);
    });
    let data = '';
    sock.setTimeout(3000, () => {
      sock.destroy();
      resolve(data);
    });
    sock.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('\r\n\r\n')) {
        sock.end();
      }
    });
    sock.on('end', () => resolve(data));
    sock.on('error', reject);
  });
}

test('formatCleanTwoFactorHint strips raw page nav chrome and produces clean human prompts across all sites', () => {
  assert.equal(
    formatCleanTwoFactorHint('Back Check your phone We sent a code to ***-***-1064', 'code'),
    'Enter the security code sent to •••-•••-1064.'
  );
  assert.equal(
    formatCleanTwoFactorHint(
      'United States English Please enter the 6-digit code sent to Please enter the 6-digit code sent to (***) ***-1064 6-Digit Code Submit Code Keep in mind this code will expire in 20 minutes',
      'code'
    ),
    'Enter the 6-digit code sent to •••-•••-1064.'
  );
  assert.equal(
    formatCleanTwoFactorHint('Back We texted a 6-digit verification code to +1 ••• ••• 1064', 'code'),
    'Enter the 6-digit code texted to •••-•••-1064.'
  );
  assert.equal(
    formatCleanTwoFactorHint('Skip to main content Enter the code sent to ***-1064', 'code'),
    'Enter the security code sent to •••-•••-1064.'
  );
  assert.equal(
    formatCleanTwoFactorHint('We are calling your phone ending in 1064 with your 6-digit code', 'code'),
    'Enter the 6-digit code from the phone call to •••-•••-1064.'
  );
  assert.equal(
    formatCleanTwoFactorHint('Skip to content Back We emailed an 8-digit code to m***@gmail.com', 'code'),
    'Enter the 8-digit code sent to m***@gmail.com.'
  );
  assert.equal(
    formatCleanTwoFactorHint('Back Code emailed to ***@icloud.com', 'code'),
    'Enter the security code sent to ***@icloud.com.'
  );
  assert.equal(
    formatCleanTwoFactorHint('Menu Open your Google Authenticator app for the 6-digit verification code', 'code'),
    'Enter the 6-digit code from your authenticator app.'
  );
  assert.equal(
    formatCleanTwoFactorHint('Back Check your Vanguard app to approve', 'push_or_code'),
    'Approve the sign-in notification on your phone, then tap below — or enter a security code instead.'
  );
});

test('modelSupportsVision enables Qwen3.8 vision and strips image_url parts cleanly for text-only fallbacks', () => {
  assert.equal(modelSupportsVision('qwen/qwen3.8-27b'), true);
  assert.equal(modelSupportsVision('qwen3.8:27b'), true);
  assert.equal(modelSupportsVision('openai/gpt-oss-120b'), false);
  assert.equal(modelSupportsVision('openai/gpt-oss-20b'), false);

  const stripped = stripImageContentForTextModel([
    { role: 'system', content: 'sys' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Click Preview Order' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA=' } },
      ],
    },
  ]) as Array<{ role: string; content: unknown }>;

  assert.equal(stripped[0].content, 'sys');
  assert.equal(stripped[1].content, 'Click Preview Order');
});

test('selectStickyWorkerUrl deterministically pins each workspaceId across multi-worker pools', () => {
  const workers = ['http://10.128.0.2:8787', 'http://10.128.0.3:8787', 'http://10.128.0.4:8787'];
  const first = selectStickyWorkerUrl(workers, 'ws-alpha-123');
  assert.equal(selectStickyWorkerUrl(workers, 'ws-alpha-123'), first);
  assert.equal(selectStickyWorkerUrl(workers, 'ws-alpha-123'), first);

  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    seen.add(selectStickyWorkerUrl(workers, `ws-user-${i}`));
  }
  assert.equal(seen.size, 3, 'Expected workspaces to distribute across all 3 workers');
});

test('getRemoteWorkerConfigFromEnv parses comma-separated worker URLs and enforces secret', () => {
  const origUrl = process.env.HAVEN_BROWSER_WORKER_URL;
  const origSecret = process.env.HAVEN_BROWSER_WORKER_SECRET;
  try {
    process.env.HAVEN_BROWSER_WORKER_URL = 'http://10.128.0.5:8787/, https://worker2.internal:8787  , invalid-url';
    process.env.HAVEN_BROWSER_WORKER_SECRET = '';
    assert.equal(getRemoteWorkerConfigFromEnv(), null);

    process.env.HAVEN_BROWSER_WORKER_SECRET = 'super-secret-worker-token-1234567890';
    const cfg = getRemoteWorkerConfigFromEnv();
    assert.ok(cfg);
    assert.deepEqual(cfg.workerUrls, ['http://10.128.0.5:8787', 'https://worker2.internal:8787']);
  } finally {
    if (origUrl === undefined) delete process.env.HAVEN_BROWSER_WORKER_URL;
    else process.env.HAVEN_BROWSER_WORKER_URL = origUrl;
    if (origSecret === undefined) delete process.env.HAVEN_BROWSER_WORKER_SECRET;
    else process.env.HAVEN_BROWSER_WORKER_SECRET = origSecret;
  }
});

test('hardened pipe-CDP browser-worker + RemoteBrowserWorkerClient + EphemeralVMManager security, isolation & race tests', async (t) => {
  const chromeBin = findLocalChromeExecutable();
  if (!chromeBin) {
    t.skip('No local Chrome binary installed in test environment');
    return;
  }

  const tmpRoot = makeTempDir('haven-worker-test-');
  const profilesDir = path.join(tmpRoot, 'profiles');
  const ephemeralDir = path.join(tmpRoot, 'ephemeral');
  const vaultDir = path.join(tmpRoot, 'vault');
  const secret = crypto.randomBytes(24).toString('hex');
  const workerPort = 18700 + crypto.randomInt(100, 900);

  let workerProc: ChildProcess | null = null;
  let vm: EphemeralVMManager | null = null;

  try {
    let workerStderr = '';
    workerProc = spawn(process.execPath, [WORKER_SCRIPT], {
      env: {
        ...process.env,
        WORKER_HOST: '127.0.0.1',
        WORKER_PORT: String(workerPort),
        HAVEN_BROWSER_WORKER_SECRET: secret,
        HAVEN_PROFILES_DIR: profilesDir,
        HAVEN_EPHEMERAL_DIR: ephemeralDir,
        MAX_SESSIONS: '1',
        CHROME_EXECUTABLE_PATH: chromeBin,
        CHROME_HEADLESS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    workerProc.stderr?.on('data', (d) => {
      workerStderr += d.toString('utf8');
    });

    try {
      await waitForWorkerReady(workerPort, secret, 10000);
    } catch (err) {
      throw new Error(`${err instanceof Error ? err.message : String(err)} | stderr=${workerStderr}`);
    }

    // 1. Auth & Host header DNS-rebinding guards
    const unauthHealth = await fetch(`http://127.0.0.1:${workerPort}/health`);
    assert.equal(unauthHealth.status, 401);

    const badHostRaw = await sendRawHttp(
      workerPort,
      'GET /healthz HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n'
    );
    assert.match(badHostRaw, /401 Unauthorized/, 'Expected /healthz to reject spoofed Host header');

    const goodHostRaw = await sendRawHttp(
      workerPort,
      `GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:${workerPort}\r\nConnection: close\r\n\r\n`
    );
    assert.match(goodHostRaw, /200 OK/, 'Expected /healthz to allow loopback Host header');

    // 2. Malformed URLs, null JSON body & missing workspaceId MUST return 400 without crashing worker
    const nullBodyRes = await fetch(`http://127.0.0.1:${workerPort}/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: 'null',
    });
    assert.equal(nullBodyRes.status, 400);

    const missingWsRes = await fetch(`http://127.0.0.1:${workerPort}/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: '   ', ephemeral: false }),
    });
    assert.equal(missingWsRes.status, 400);

    const malformedWsUpgrade = await sendRawHttp(
      workerPort,
      `GET http://:bad HTTP/1.1\r\nHost: 127.0.0.1:${workerPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`
    );
    assert.match(malformedWsUpgrade, /400 Bad Request/);

    // 3. Authenticated health check verifies pipe CDP transport (zero loopback CDP TCP ports!)
    const client = new RemoteBrowserWorkerClient({
      workerUrls: [`http://127.0.0.1:${workerPort}`],
      secret,
    });
    const healthRes = await fetch(`http://127.0.0.1:${workerPort}/health`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      cdpTransport: string;
      osEgressGuard: boolean;
      activeSessions: number;
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.cdpTransport, 'pipe');
    assert.equal(healthJson.osEgressGuard, false, 'osEgressGuard must fail closed when Linux iptables guard is absent');
    assert.equal(healthJson.activeSessions, 0);

    // 4. Concurrent ensureBooted() calls MUST serialize and NOT leak extra sessions!
    const vault = new EncryptedVault(vaultDir);
    vm = new EphemeralVMManager(vault, 'ws-tester-01', client);
    const [page1, page2] = await Promise.all([vm.ensureBooted(), vm.ensureBooted()]);
    assert.equal(page1, page2);
    assert.equal(vm.getState().region, 'dedicated-desktop-vm');
    assert.equal(vm.getState().status, 'active');

    // 5. Unauthenticated WebSocket CDP upgrade MUST be rejected with 401
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${workerPort}/cdp/sess-fake`);
      ws.once('unexpected-response', (_req, res) => {
        assert.equal(res.statusCode, 401);
        resolve();
      });
      ws.once('open', () => {
        ws.close();
        reject(new Error('Unauthenticated CDP WebSocket should not open'));
      });
      ws.once('error', () => {
        // handled by unexpected-response
      });
    });

    // 6. Active connected banking session MUST NOT be evicted by capacity burst (MAX_SESSIONS=1 -> 503!)
    const capacityRes = await fetch(`http://127.0.0.1:${workerPort}/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-other-user', ephemeral: true }),
    });
    assert.equal(capacityRes.status, 503, 'Expected 503 instead of evicting an active connected user session');

    // 7. HTTP SSRF + WebSocket SSRF guards MUST block metadata & loopback over remote pipe CDP
    await assert.rejects(
      () => vm!.navigate('http://169.254.169.254/latest/meta-data/'),
      /Blocked private or internal network address/i
    );
    await assert.rejects(
      () => vm!.navigate(`http://127.0.0.1:${workerPort}/health`),
      /Blocked private or internal network address/i
    );
    assert.equal(
      vault.getAuditLog().some((a) => a.category === 'egress_block'),
      true,
      'Expected navigate() SSRF rejection to record an egress_block audit entry'
    );
    const wsBlocked = await page1.evaluate((p) => {
      return new Promise<boolean>((resolve) => {
        const sock = new WebSocket(`ws://127.0.0.1:${p}/cdp/test`);
        sock.onopen = () => {
          sock.close();
          resolve(false);
        };
        sock.onerror = () => resolve(true);
        sock.onclose = () => resolve(true);
        setTimeout(() => resolve(true), 2500);
      });
    }, workerPort);
    assert.equal(wsBlocked, true, 'Expected page WebSocket to 127.0.0.1 to be blocked by routeWebSocket SSRF guard');

    // 8. Domain-scoped cookie clearing preserves other banks' trusted-device cookies
    const ctx = page1.context();
    await ctx.addCookies([
      {
        name: 'vg_device',
        value: '1',
        domain: '.vanguard.com',
        path: '/',
        httpOnly: false,
        secure: true,
        sameSite: 'Lax',
      },
      {
        name: 'c1_device',
        value: '1',
        domain: '.capitalone.com',
        path: '/',
        httpOnly: false,
        secure: true,
        sameSite: 'Lax',
      },
    ]);
    await vm.clearContextCookies('logon.vanguard.com');
    const remainingCookies = await ctx.cookies();
    assert.equal(remainingCookies.some((c) => c.domain.includes('vanguard.com')), false);
    assert.equal(remainingCookies.some((c) => c.domain.includes('capitalone.com')), true);

    // 9. Symmetric swap: persistent -> silent MUST swap to throwaway ephemeral dir (never contaminate banking profile!)
    vm.setSilent(true);
    await vm.ensureBooted();
    assert.equal(fs.readdirSync(ephemeralDir).length, 1, 'Expected silent lookup to swap into ephemeral dir');
    await vm.shred('Done searching');
    assert.equal(fs.readdirSync(ephemeralDir).length, 0, 'Expected ephemeral dir removed on shred');
    assert.equal(fs.readdirSync(profilesDir).length, 1, 'Expected persistent profile still preserved');

    // 10. rememberSession: false (setForceEphemeral) runs visible session in throwaway ephemeral dir
    await vm.wipePersistentProfile();
    assert.equal(fs.readdirSync(profilesDir).length, 0);
    vm.setSilent(false);
    vm.setForceEphemeral(true);
    await vm.ensureBooted();
    assert.equal(fs.readdirSync(ephemeralDir).length, 1, 'Expected forceEphemeral session in ephemeral dir');
    assert.equal(fs.readdirSync(profilesDir).length, 0, 'Expected rememberSession:false to create zero persistent profile');
    await vm.shred('Finished one-off sign-in');
    assert.equal(fs.readdirSync(ephemeralDir).length, 0);

    // 11. Round-2 P1-2: Brand-new session completing its CDP handshake (<15s, 0 WS clients yet) MUST NOT be evicted!
    const handshakingCreate = await fetch(`http://127.0.0.1:${workerPort}/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-handshaking', ephemeral: true }),
    });
    assert.equal(handshakingCreate.status, 201);
    const handshakingJson = (await handshakingCreate.json()) as { sessionId: string; cdpPath: string };
    const competingCreate = await fetch(`http://127.0.0.1:${workerPort}/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-competing', ephemeral: true }),
    });
    assert.equal(competingCreate.status, 503, 'Expected 503 instead of evicting freshly created handshaking session');

    // Round-2 P0-1: Sudden Chrome pipe termination during CDP writes MUST NOT crash the worker daemon!
    const wsBroken = new WebSocket(`ws://127.0.0.1:${workerPort}${handshakingJson.cdpPath}`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    await new Promise<void>((resolve, reject) => {
      wsBroken.once('open', () => resolve());
      wsBroken.once('error', reject);
    });
    // Send Browser.close over CDP pipe + follow-up command immediately to trigger broken pipe / EPIPE path
    wsBroken.send(JSON.stringify({ id: 91, method: 'Browser.close', params: {} }));
    wsBroken.send(JSON.stringify({ id: 92, method: 'Browser.getVersion', params: {} }));
    await new Promise((r) => setTimeout(r, 700));
    wsBroken.close();
    const stillAliveHealth = await client.checkHealth(3000);
    assert.equal(stillAliveHealth[0].ok, true, 'Worker daemon must remain healthy after sudden Chrome exit/EPIPE');
    assert.equal(stillAliveHealth[0].activeSessions, 0);

    // 12. Unreachable remote worker falls back to shared local backend AND concurrent acquire/release is race-free (Round-2 P1-3)
    const deadClient = new RemoteBrowserWorkerClient({
      workerUrls: ['http://127.0.0.1:1'],
      secret,
    });
    const fallbackVm1 = new EphemeralVMManager(vault, 'ws-fallback-1', deadClient);
    const fallbackVm2 = new EphemeralVMManager(vault, 'ws-fallback-2', deadClient);
    try {
      await fallbackVm1.ensureBooted();
      assert.equal(fallbackVm1.getState().region, 'local-isolated');
      assert.equal(sharedLocalPlaywrightBackend.getActiveContextCount(), 1);
      // Race release of vm1 with concurrent boot of vm2 — shared Chromium must NOT close under vm2!
      const [, p2] = await Promise.all([fallbackVm1.shred('Release race test'), fallbackVm2.ensureBooted()]);
      assert.ok(p2 && !p2.isClosed(), 'Concurrent local acquire must succeed even while previous last context releases');
      assert.equal(sharedLocalPlaywrightBackend.getActiveContextCount(), 1);
      assert.equal(sharedLocalPlaywrightBackend.hasRunningBrowser(), true);
      await fallbackVm2.shred('Done fallback');
      assert.equal(sharedLocalPlaywrightBackend.getActiveContextCount(), 0);
      assert.equal(sharedLocalPlaywrightBackend.hasRunningBrowser(), false, 'Expected shared Chromium closed when idle');
    } finally {
      await fallbackVm1.shutdown();
      await fallbackVm2.shutdown();
    }

    // Confirm zero leaked sessions on worker
    const finalHealth = await client.checkHealth(3000);
    assert.equal(finalHealth[0].activeSessions, 0);
  } finally {
    if (vm) {
      await vm.shutdown().catch(() => {});
    }
    if (workerProc && workerProc.exitCode === null) {
      workerProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 400));
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
