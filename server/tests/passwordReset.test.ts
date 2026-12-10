import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isHavenPasswordResetEmail } from '../src/connectors.js';
import { flushAllPendingFileWritesAsync } from '../src/cryptoHelper.js';
import {
  buildPasswordResetLink,
  HAVEN_PASSWORD_RESET_SUBJECT,
  sendPasswordResetEmail,
} from '../src/passwordResetEmail.js';
import type { EngineConfig } from '../src/types.js';
import {
  normalizeResetCode,
  WorkspaceManager,
} from '../src/workspaceManager.js';

function makeTestConfig(): EngineConfig {
  return {
    provider: 'private_vpc',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    apiKey: '',
    requireApprovalForPayments: true,
    redactPiiBeforeModel: true,
    strictDomainPinning: true,
    autoShredIdleSec: 600,
  };
}

function makeTempDir(prefix = 'haven-pwreset-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('password reset: tester end-to-end, encrypted persistence across restart, single-use & token revocation', async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.HAVEN_DATA_DIR;
  process.env.HAVEN_DATA_DIR = dir;
  let wm1: WorkspaceManager | null = null;
  let wm2: WorkspaceManager | null = null;
  try {
    wm1 = new WorkspaceManager({
      rootDir: dir,
      getConfig: makeTestConfig,
      ownerPin: '389080',
    });

    const reg = wm1.registerTester({
      name: 'Alice',
      handle: 'alice@example.com',
      passcode: 'initial-pass-1',
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    const oldToken = reg.token;
    assert.ok(wm1.verifySessionToken(oldToken), 'old token should be valid before reset');
    // Subscribe a push endpoint on the old session and verify password reset revokes it too
    const rt1 = wm1.getOrCreateRuntime(reg.account.id);
    const subRes = rt1.push.subscribe({
      endpoint: 'https://fcm.googleapis.com/fcm/send/old-device-token-12345',
      keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U', auth: 'tBHItJI5svbpez7KI4CCXg' },
    });
    assert.equal(subRes.ok, true);
    assert.equal(rt1.push.getSubscriptionCount(), 1);

    const issued = wm1.createPasswordResetChallenge(reg.account.id, 'email');
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    assert.match(issued.code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    assert.equal(issued.email, 'alice@example.com');

    await flushAllPendingFileWritesAsync();

    // Encrypted store on disk MUST NOT contain the plaintext reset code
    const encFile = path.join(dir, '.haven-password-resets.enc');
    assert.equal(fs.existsSync(encFile), true);
    const rawDisk = fs.readFileSync(encFile, 'utf8');
    assert.equal(rawDisk.includes(issued.code), false);
    assert.equal(rawDisk.includes(normalizeResetCode(issued.code)), false);

    // Simulate Cloud Run cold restart: brand-new WorkspaceManager reading encrypted files from disk
    wm2 = new WorkspaceManager({
      rootDir: dir,
      getConfig: makeTestConfig,
      ownerPin: '389080',
    });

    // Lowercase, dashless, space-padded code should still verify cleanly
    const messyCode = `  ${issued.code.replace('-', ' ').toLowerCase()}  `;
    const newPass = 'my-brand-new-super-long-passphrase-that-exceeds-32-chars-2026!';
    const confirmed = wm2.consumePasswordResetCode({
      handle: 'ALICE@example.com',
      code: messyCode,
      newPasscode: newPass,
    });
    assert.equal(confirmed.ok, true);
    if (!confirmed.ok) return;

    // Old token, old passcode, and prior Web Push subscriptions MUST all be invalidated immediately
    assert.equal(wm2.verifySessionToken(oldToken), null);
    assert.equal(wm2.authenticateLogin({ handle: 'alice@example.com', pin: 'initial-pass-1' }), null);
    assert.equal(wm2.getOrCreateRuntime(reg.account.id).push.getSubscriptionCount(), 0);

    // New token and new passcode MUST work
    assert.ok(wm2.verifySessionToken(confirmed.token));
    const loginNew = wm2.authenticateLogin({ handle: 'alice@example.com', pin: newPass });
    assert.ok(loginNew);

    // Reusing the same reset code MUST fail (single-use)
    const replay = wm2.consumePasswordResetCode({
      handle: 'alice@example.com',
      code: issued.code,
      newPasscode: 'another-pass-2',
    });
    assert.equal(replay.ok, false);
  } finally {
    await wm1?.shutdownAll().catch(() => {});
    await wm2?.shutdownAll().catch(() => {});
    if (prevDataDir === undefined) delete process.env.HAVEN_DATA_DIR;
    else process.env.HAVEN_DATA_DIR = prevDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('password reset: owner email alias reset persists across restart & revokes old PIN', async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.HAVEN_DATA_DIR;
  const prevOwnerEmail = process.env.HAVEN_OWNER_EMAIL;
  process.env.HAVEN_DATA_DIR = dir;
  process.env.HAVEN_OWNER_EMAIL = 'brockman.michael2003@gmail.com';
  let wm1: WorkspaceManager | null = null;
  let wm2: WorkspaceManager | null = null;
  try {
    wm1 = new WorkspaceManager({
      rootDir: dir,
      getConfig: makeTestConfig,
      ownerPin: '389080',
    });

    const ownerAcct = wm1.findAccountByHandleOrEmail('brockman.michael2003@gmail.com');
    assert.ok(ownerAcct);
    assert.equal(ownerAcct.id, 'owner');
    const oldOwnerToken = wm1.signSessionToken('owner', 'owner');

    const issued = wm1.createPasswordResetChallenge('owner', 'email');
    assert.equal(issued.ok, true);
    if (!issued.ok) return;
    assert.equal(issued.email, 'brockman.michael2003@gmail.com');

    const res = wm1.consumePasswordResetCode({
      handle: 'brockman.michael2003@gmail.com',
      code: issued.code,
      newPasscode: 'NewOwnerPass-2026!',
    });
    assert.equal(res.ok, true);
    assert.equal(wm1.ownerPinMatches('389080'), false);
    assert.equal(wm1.ownerPinMatches('NewOwnerPass-2026!'), true);
    assert.equal(wm1.verifySessionToken(oldOwnerToken), null);

    await flushAllPendingFileWritesAsync();

    // Restart with the SAME HAVEN_ACCESS_PIN baseline ('389080') -> must keep the new owner passcode!
    wm2 = new WorkspaceManager({
      rootDir: dir,
      getConfig: makeTestConfig,
      ownerPin: '389080',
    });
    assert.equal(wm2.ownerPinMatches('389080'), false);
    assert.equal(wm2.ownerPinMatches('NewOwnerPass-2026!'), true);
    assert.ok(wm2.authenticateLogin({ handle: 'brockman.michael2003@gmail.com', pin: 'NewOwnerPass-2026!' }));
  } finally {
    await wm1?.shutdownAll().catch(() => {});
    await wm2?.shutdownAll().catch(() => {});
    if (prevDataDir === undefined) delete process.env.HAVEN_DATA_DIR;
    else process.env.HAVEN_DATA_DIR = prevDataDir;
    if (prevOwnerEmail === undefined) delete process.env.HAVEN_OWNER_EMAIL;
    else process.env.HAVEN_OWNER_EMAIL = prevOwnerEmail;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('password reset: 5 wrong attempts burn challenge, cooldown & rollback work, updateWorkspacePasscode clears challenge', async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.HAVEN_DATA_DIR;
  process.env.HAVEN_DATA_DIR = dir;
  let wm: WorkspaceManager | null = null;
  try {
    wm = new WorkspaceManager({
      rootDir: dir,
      getConfig: makeTestConfig,
      ownerPin: '389080',
    });

    const reg = wm.registerTester({
      name: 'Bob',
      handle: 'bob@example.com',
      passcode: 'bob-pass-123',
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    // 1. Cooldown blocks immediate 2nd email request, rollback frees cooldown
    const first = wm.createPasswordResetChallenge(reg.account.id, 'email');
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const secondBlocked = wm.createPasswordResetChallenge(reg.account.id, 'email');
    assert.equal(secondBlocked.ok, false);
    if (!secondBlocked.ok) assert.equal(secondBlocked.reason, 'cooldown');

    first.rollback();
    const retryAfterRollback = wm.createPasswordResetChallenge(reg.account.id, 'email');
    assert.equal(retryAfterRollback.ok, true);
    if (!retryAfterRollback.ok) return;

    // 2. Owner-assisted reset bypasses email cooldown and replaces previous code
    const ownerIssued = wm.createPasswordResetChallenge(reg.account.id, 'owner');
    assert.equal(ownerIssued.ok, true);
    if (!ownerIssued.ok) return;

    // 3. 5 wrong attempts burn the challenge so even the real code fails on attempt #6
    for (let i = 0; i < 5; i++) {
      const bad = wm.consumePasswordResetCode({
        handle: 'bob@example.com',
        code: 'ZZZZ-ZZZZ',
        newPasscode: 'valid-new-pass',
      });
      assert.equal(bad.ok, false);
    }
    const afterBurn = wm.consumePasswordResetCode({
      handle: 'bob@example.com',
      code: ownerIssued.code,
      newPasscode: 'valid-new-pass',
    });
    assert.equal(afterBurn.ok, false);

    // 4. Updating passcode directly via Settings invalidates any active reset challenge
    const fresh = wm.createPasswordResetChallenge(reg.account.id, 'owner');
    assert.equal(fresh.ok, true);
    if (!fresh.ok) return;
    assert.equal(wm.updateWorkspacePasscode(reg.account.id, 'changed-in-settings-99'), true);
    const staleAfterChange = wm.consumePasswordResetCode({
      handle: 'bob@example.com',
      code: fresh.code,
      newPasscode: 'hijack-attempt-99',
    });
    assert.equal(staleAfterChange.ok, false);

    // 5. Deleting workspace cleans up pending challenge
    const beforeDelete = wm.createPasswordResetChallenge(reg.account.id, 'owner');
    assert.equal(beforeDelete.ok, true);
    await wm.deleteTesterWorkspace(reg.account.id);
    if (beforeDelete.ok) {
      const afterDelete = wm.consumePasswordResetCode({
        handle: 'bob@example.com',
        code: beforeDelete.code,
        newPasscode: 'still-invalid-99',
      });
      assert.equal(afterDelete.ok, false);
    }
  } finally {
    await wm?.shutdownAll().catch(() => {});
    if (prevDataDir === undefined) delete process.env.HAVEN_DATA_DIR;
    else process.env.HAVEN_DATA_DIR = prevDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('password reset link uses hash fragment & Resend provider formats email safely', async () => {
  const link = buildPasswordResetLink(
    'https://mikebrock03.github.io/haven/?foo=bar#old',
    'alice@example.com',
    'K7M9-P4R2'
  );
  assert.equal(
    link,
    'https://mikebrock03.github.io/haven/#reset_code=K7M9-P4R2&reset_email=alice%40example.com'
  );
  assert.equal(link.includes('?reset_code='), false);

  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.HAVEN_EMAIL_FROM;
  const origFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;
  try {
    process.env.RESEND_API_KEY = 're_test_key_123';
    process.env.HAVEN_EMAIL_FROM = 'Haven <noreply@haven.test>';
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
    }) as typeof fetch;

    const tempDir = makeTempDir();
    try {
      const sent = await sendPasswordResetEmail({
        toEmail: 'alice@example.com',
        displayName: 'Alice <script>',
        code: 'K7M9-P4R2',
        expiresInMinutes: 15,
        resetUrl: link,
        targetDataDir: tempDir,
        ownerDataDir: tempDir,
        isOwnerAccount: false,
      });
      assert.equal(sent.sent, true);
      assert.equal(sent.provider, 'resend');
      assert.ok(capturedBody);
      assert.deepEqual(capturedBody.to, ['alice@example.com']);
      assert.equal(capturedBody.subject, HAVEN_PASSWORD_RESET_SUBJECT);
      // Live reset code must NEVER appear in the email subject line
      assert.equal(String(capturedBody.subject).includes('K7M9-P4R2'), false);
      assert.equal(isHavenPasswordResetEmail({ subject: String(capturedBody.subject) }), true);
      assert.equal(isHavenPasswordResetEmail({ subject: 'Lunch tomorrow?' }), false);
      assert.equal(String(capturedBody.html).includes('<script>'), false);
      assert.equal(String(capturedBody.html).includes('&lt;script&gt;'), true);
      assert.equal(String(capturedBody.html).includes('K7M9-P4R2'), true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  } finally {
    globalThis.fetch = origFetch;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevFrom === undefined) delete process.env.HAVEN_EMAIL_FROM;
    else process.env.HAVEN_EMAIL_FROM = prevFrom;
  }
});
