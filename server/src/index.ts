import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import { RemoteBrowserWorkerClient, getRemoteWorkerConfigFromEnv } from './browserDriver.js';
import { CONNECTOR_META, type ConnectorId } from './connectors.js';
import { cancelPendingWritesUnder, flushAllPendingFileWritesAsync, recordFileWriteNow } from './cryptoHelper.js';
import { FeedbackStore, type FeedbackKind } from './feedbackStore.js';
import { WorkspaceIdeasRateLimiter } from './ideasEngine.js';
import { listAvailableModels, testEngineConnection } from './llmProviders.js';
import { reverseGeocodeLocation } from './locationService.js';
import {
  isUnsafeSecretMemory,
  sanitizeGoalArea,
  type GoalArea,
  type MemoryCategory,
  type MemoryStatus,
} from './memoryStore.js';
import {
  buildGoogleOAuthUrl,
  clearGoogleOAuthTokens,
  createPlaidLinkToken,
  exchangeGoogleAuthCode,
  exchangePlaidPublicToken,
  fetchRealIcsCalendar,
  fetchRealImapInbox,
  getIntegrationReadiness,
  hasGoogleOAuthTokens,
  hasPlaidItems,
  removeAllPlaidItems,
  saveEnvVarsLocally,
  syncAllPlaidItems,
  syncGoogleCalendarAndGmail,
} from './realIntegrations.js';
import type { EngineConfig } from './types.js';
import { isSharedMultiTenantDomain, normalizeBaseDomain } from './vault.js';
import { WorkspaceManager, type WorkspaceRuntime } from './workspaceManager.js';

const PORT = Number(process.env.PORT || 4310);
const DATA_ROOT = path.resolve(process.env.HAVEN_DATA_DIR || process.cwd());
fs.mkdirSync(DATA_ROOT, { recursive: true, mode: 0o700 });
const IS_CLOUD_RUN = Boolean(process.env.K_SERVICE);

// Ensure a Private Access PIN exists for owner remote protection (auto-bypassed ONLY on direct Mac localhost!)
function ensureAccessPin(): string {
  const existing = (process.env.HAVEN_ACCESS_PIN || '').trim();
  if (existing) return existing;
  const generated = String(crypto.randomInt(100000, 999999));
  if (!IS_CLOUD_RUN && !process.env.HAVEN_DATA_DIR) {
    try {
      saveEnvVarsLocally({ HAVEN_ACCESS_PIN: generated });
    } catch {
      process.env.HAVEN_ACCESS_PIN = generated;
    }
  }
  return generated;
}
const initialOwnerPin = ensureAccessPin();

function isDirectLocalRequest(req: http.IncomingMessage): boolean {
  // NEVER bypass auth on Cloud Run / cloud reverse proxies!
  if (IS_CLOUD_RUN) return false;
  // Traffic arriving via Cloudflare Tunnel, Tailscale Funnel, or any reverse proxy always sets proxy headers
  if (
    req.headers['cf-connecting-ip'] ||
    req.headers['cf-ray'] ||
    req.headers['x-forwarded-host'] ||
    req.headers['x-forwarded-for'] ||
    req.headers['tailscale-user-login']
  ) {
    return false;
  }
  const host = String(req.headers.host || '').toLowerCase();
  const remote = String(req.socket?.remoteAddress || '');
  const localHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const localAddr = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  return localHost && localAddr;
}

function getConfiguredPublicOrigin(): string | null {
  const raw = (process.env.HAVEN_PERMANENT_URL || process.env.PUBLIC_BASE_URL || '').trim();
  if (!raw) return null;
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return null;
  }
}

function isAllowedCorsOrigin(origin?: string): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    const configured = getConfiguredPublicOrigin();
    if (configured && u.origin.toLowerCase() === configured) return true;
    if (h === 'mikebrock03.github.io') return u.protocol === 'https:';
    if (h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.') || h.startsWith('10.')) return true;
    // Only allow generic tunnel/cloud suffixes during initial bootstrap before HAVEN_PERMANENT_URL is configured
    if (
      !configured &&
      u.protocol === 'https:' &&
      (h.endsWith('.trycloudflare.com') || h.endsWith('.ts.net') || h.endsWith('.run.app'))
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

let engineConfig: EngineConfig = {
  provider: process.env.OSM_PROVIDER === 'private_vpc' ? 'private_vpc' : 'local_ollama',
  baseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1',
  model: process.env.OLLAMA_MODEL || 'qwen2.5:7b',
  apiKey: process.env.OSM_API_KEY || '',
  requireApprovalForPayments: true,
  redactPiiBeforeModel: true,
  strictDomainPinning: true,
  autoShredIdleSec: Number(process.env.VM_IDLE_TIMEOUT_SEC || 300),
};

const workspaces = new WorkspaceManager({
  rootDir: DATA_ROOT,
  getConfig: () => engineConfig,
  ownerPin: initialOwnerPin,
});
const feedbackStore = new FeedbackStore(DATA_ROOT);
const feedbackTimestamps = new Map<string, number[]>();
const brainSweepTimestamps = new Map<string, number[]>();
const manualBrainSweepInFlight = new Set<string>();
const ideasRateLimiter = new WorkspaceIdeasRateLimiter();

function getBrainSweepThrottleError(workspaceId: string): string | null {
  const now = Date.now();
  pruneRateLimitMaps(now);
  const recent = (brainSweepTimestamps.get(workspaceId) || []).filter((ts) => now - ts < 60 * 60 * 1000);
  if (recent.length === 0) brainSweepTimestamps.delete(workspaceId);
  else brainSweepTimestamps.set(workspaceId, recent);
  const latest = recent[recent.length - 1];
  if (latest && now - latest < 60_000) {
    return 'You just tidied your brain notes — please wait a minute before running again.';
  }
  if (recent.length >= 6) {
    return 'You have tidied your brain notes several times this hour — please try again a bit later.';
  }
  return null;
}

function recordBrainSweepAttempt(workspaceId: string): void {
  const now = Date.now();
  const recent = (brainSweepTimestamps.get(workspaceId) || []).filter((ts) => now - ts < 60 * 60 * 1000);
  recent.push(now);
  brainSweepTimestamps.set(workspaceId, recent);
}

function isFeedbackThrottled(workspaceId: string): boolean {
  const now = Date.now();
  pruneRateLimitMaps(now);
  const recent = (feedbackTimestamps.get(workspaceId) || []).filter((ts) => now - ts < 60 * 60 * 1000);
  if (recent.length === 0) feedbackTimestamps.delete(workspaceId);
  else feedbackTimestamps.set(workspaceId, recent);
  return recent.length >= 15;
}

function recordFeedbackAttempt(workspaceId: string): void {
  const now = Date.now();
  const recent = (feedbackTimestamps.get(workspaceId) || []).filter((ts) => now - ts < 60 * 60 * 1000);
  recent.push(now);
  feedbackTimestamps.set(workspaceId, recent);
}

// Pre-warm Michael's owner workspace cleanly on startup
workspaces.getOrCreateRuntime('owner');

const app = express();
app.set('trust proxy', IS_CLOUD_RUN ? 1 : true);
app.use(
  cors({
    origin: (origin, cb) => {
      cb(null, isAllowedCorsOrigin(origin));
    },
  })
);
app.use(express.json({ limit: '2mb' }));

// Unified rate limiter across ALL remote auth endpoints (/api/auth/*, /api/*, /ws)
const authFailures = new Map<string, { count: number; lockedUntil: number }>();
// Per-IP hourly registration throttle (protects open self-signup from bot spam while effortless for real visitors!)
const registerTimestamps = new Map<string, number[]>();

function pruneRateLimitMaps(now: number): void {
  if (authFailures.size > 500) {
    for (const [k, v] of authFailures.entries()) {
      if (v.lockedUntil <= now && v.count === 0) authFailures.delete(k);
    }
    if (authFailures.size > 1000) authFailures.clear();
  }
  if (registerTimestamps.size > 500) {
    for (const [k, list] of registerTimestamps.entries()) {
      const fresh = list.filter((ts) => now - ts < 60 * 60 * 1000);
      if (fresh.length === 0) registerTimestamps.delete(k);
      else registerTimestamps.set(k, fresh);
    }
  }
  if (feedbackTimestamps.size > 500) {
    for (const [k, list] of feedbackTimestamps.entries()) {
      const fresh = list.filter((ts) => now - ts < 60 * 60 * 1000);
      if (fresh.length === 0) feedbackTimestamps.delete(k);
      else feedbackTimestamps.set(k, fresh);
    }
  }
  if (brainSweepTimestamps.size > 500) {
    for (const [k, list] of brainSweepTimestamps.entries()) {
      const fresh = list.filter((ts) => now - ts < 60 * 60 * 1000);
      if (fresh.length === 0) brainSweepTimestamps.delete(k);
      else brainSweepTimestamps.set(k, fresh);
    }
  }
}

function isRegisterThrottled(ip: string): boolean {
  const now = Date.now();
  pruneRateLimitMaps(now);
  const recent = (registerTimestamps.get(ip) || []).filter((ts) => now - ts < 60 * 60 * 1000);
  registerTimestamps.set(ip, recent);
  return recent.length >= 6;
}

function recordRegistration(ip: string): void {
  const now = Date.now();
  const recent = (registerTimestamps.get(ip) || []).filter((ts) => now - ts < 60 * 60 * 1000);
  recent.push(now);
  registerTimestamps.set(ip, recent);
}

function getClientIp(req: http.IncomingMessage): string {
  if (IS_CLOUD_RUN) {
    // On Cloud Run, Google Front End (GFE) appends the verified client IP to the RIGHT of X-Forwarded-For
    // and does NOT strip attacker-supplied CF-Connecting-IP or leading XFF values!
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const parts = xff
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
    return req.socket?.remoteAddress || 'unknown';
  }
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function getLockoutRemainingSec(ip: string): number {
  const rec = authFailures.get(ip);
  if (!rec || rec.lockedUntil <= Date.now()) return 0;
  return Math.ceil((rec.lockedUntil - Date.now()) / 1000);
}

function recordAuthFailure(ip: string): boolean {
  const now = Date.now();
  pruneRateLimitMaps(now);
  const rec = authFailures.get(ip);
  const nextCount = (rec?.count || 0) + 1;
  const locked = nextCount >= 5;
  authFailures.set(ip, { count: locked ? 0 : nextCount, lockedUntil: locked ? now + 60_000 : 0 });
  return locked;
}

function resolveWorkspaceFromRequest(
  req: http.IncomingMessage,
  opts?: { allowQueryCreds?: boolean }
): { workspaceId: string; role: 'owner' | 'tester'; viaLocal: boolean; providedCred: boolean } | null {
  const headerToken = String(req.headers['x-haven-token'] || '').trim();
  const headerPin = String(req.headers['x-haven-pin'] || '').trim();

  let qToken = '';
  let qPin = '';
  if (opts?.allowQueryCreds) {
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      qToken = (parsed.searchParams.get('token') || '').trim();
      qPin = (parsed.searchParams.get('pin') || '').trim();
    } catch {
      // ignore
    }
  }

  const token = headerToken || qToken;
  const pin = headerPin || qPin;

  // 1. Explicit signed session token ALWAYS takes priority (even on localhost if testing multiple accounts!)
  if (token) {
    const verified = workspaces.verifySessionToken(token);
    if (verified) {
      return { workspaceId: verified.workspaceId, role: verified.role, viaLocal: false, providedCred: true };
    }
    return null;
  }

  // 2. Direct Mac localhost auto-opens owner workspace cleanly (zero friction on owner's Mac!)
  if (isDirectLocalRequest(req) && !pin) {
    return { workspaceId: 'owner', role: 'owner', viaLocal: true, providedCred: false };
  }

  // 3. Backward-compatible owner PIN header/query (e.g. Michael's 1-tap ?pin=389080 link)
  if (pin && workspaces.ownerPinMatches(pin)) {
    return { workspaceId: 'owner', role: 'owner', viaLocal: false, providedCred: true };
  }

  return null;
}

function getReqWorkspace(res: express.Response): WorkspaceRuntime {
  return res.locals.workspace as WorkspaceRuntime;
}

// Public minimal liveness check (ZERO personal data — used by launchd watchdog & client auto-failover!)
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'haven',
    multiUser: true,
    browserBackend: getRemoteWorkerConfigFromEnv() ? 'remote_desktop_vm' : 'local',
    ts: new Date().toISOString(),
  });
});

// Authenticated background wakeup tick (e.g. Cloud Scheduler every 5 min so reminders/calendar Web Push fire even at minScale=0!)
app.post('/api/internal/tick', async (req, res) => {
  const expected = (process.env.HAVEN_TICK_SECRET || process.env.HAVEN_SESSION_SECRET || '').trim();
  const provided = String(req.headers['x-haven-tick-secret'] || '').trim();
  if (!expected || !provided || expected.length !== provided.length) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return;
  }
  try {
    if (!crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
  } catch {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return;
  }
  const { checked, triggered } = await workspaces.runProactiveTickAll();
  res.json({ ok: true, checked, triggered, ts: new Date().toISOString() });
});

// Public auth status check (never leaks user data or acts as an un-throttled PIN oracle!)
app.get('/api/auth/status', (req, res) => {
  const ip = getClientIp(req);
  const waitSec = getLockoutRemainingSec(ip);
  const hasHeaderCred = Boolean(
    String(req.headers['x-haven-token'] || '').trim() || String(req.headers['x-haven-pin'] || '').trim()
  );

  if (isDirectLocalRequest(req) && !hasHeaderCred) {
    res.json({
      ok: true,
      pinRequired: false,
      unlocked: true,
      multiUser: true,
      account: workspaces.getAccountSummary('owner'),
    });
    return;
  }

  if (waitSec > 0) {
    res.status(429).json({
      ok: false,
      pinRequired: true,
      unlocked: false,
      multiUser: true,
      error: `Please wait ${waitSec} seconds.`,
    });
    return;
  }

  if (!hasHeaderCred) {
    res.json({
      ok: true,
      pinRequired: true,
      unlocked: false,
      multiUser: true,
      inviteRequired: workspaces.isInviteRequired(),
    });
    return;
  }

  const resolved = resolveWorkspaceFromRequest(req, { allowQueryCreds: false });
  if (resolved) {
    authFailures.delete(ip);
    const token = workspaces.signSessionToken(resolved.workspaceId, resolved.role);
    res.json({
      ok: true,
      pinRequired: true,
      unlocked: true,
      multiUser: true,
      token,
      account: workspaces.getAccountSummary(resolved.workspaceId),
    });
    return;
  }

  recordAuthFailure(ip);
  res.status(401).json({ ok: true, pinRequired: true, unlocked: false, multiUser: true });
});

// Unified login / PIN verification endpoint (supports both Michael's passcode-only unlock & handle+passcode friends!)
function handleLoginOrVerify(req: express.Request, res: express.Response) {
  const ip = getClientIp(req);
  const waitSec = getLockoutRemainingSec(ip);
  if (waitSec > 0) {
    res.status(429).json({
      ok: false,
      error: `Too many wrong passcodes — please wait ${waitSec} seconds and try again.`,
    });
    return;
  }

  const { handle, pin, passcode } = req.body as { handle?: string; pin?: string; passcode?: string };
  const secret = String(pin ?? passcode ?? '').trim();
  const auth = workspaces.authenticateLogin({ handle, pin: secret });
  if (auth) {
    authFailures.delete(ip);
    res.json({
      ok: true,
      unlocked: true,
      token: auth.token,
      account: workspaces.getAccountSummary(auth.account.id),
    });
    return;
  }

  const locked = recordAuthFailure(ip);
  res.status(401).json({
    ok: false,
    error: locked
      ? 'Too many wrong passcodes — please wait 60 seconds and try again.'
      : handle?.trim()
        ? 'That email or passcode didn’t match. Double-check and try again.'
        : 'That passcode didn’t match. Double-check your Haven passcode and try again.',
  });
}

app.post('/api/auth/verify', handleLoginOrVerify);
app.post('/api/auth/login', handleLoginOrVerify);

// Isolated public self-signup workspace registration (open to any visitor, rate-limited per IP!)
app.post('/api/auth/register', (req, res) => {
  const ip = getClientIp(req);
  const waitSec = getLockoutRemainingSec(ip);
  if (waitSec > 0) {
    res.status(429).json({
      ok: false,
      error: `Too many attempts — please wait ${waitSec} seconds and try again.`,
    });
    return;
  }
  if (!isDirectLocalRequest(req) && isRegisterThrottled(ip)) {
    res.status(429).json({
      ok: false,
      error: 'Too many new accounts from this network recently — please try again later or sign in.',
    });
    return;
  }

  const { name, handle, passcode, inviteCode } = req.body as {
    name?: string;
    handle?: string;
    passcode?: string;
    inviteCode?: string;
  };
  const result = workspaces.registerTester({
    name: String(name || ''),
    handle: String(handle || ''),
    passcode: String(passcode || ''),
    inviteCode: String(inviteCode || ''),
  });

  if (!result.ok) {
    if (result.status === 403) {
      recordAuthFailure(ip);
    }
    res.status(result.status).json({ ok: false, error: result.error });
    return;
  }

  authFailures.delete(ip);
  if (!isDirectLocalRequest(req)) {
    recordRegistration(ip);
  }
  res.status(201).json({
    ok: true,
    unlocked: true,
    token: result.token,
    account: workspaces.getAccountSummary(result.account.id),
  });
});

// Require authenticated workspace on ALL /api/* endpoints below (unified rate-limit protection!)
app.use('/api', (req, res, next) => {
  if (
    req.path === '/health' ||
    req.path === '/auth/status' ||
    req.path === '/auth/verify' ||
    req.path === '/auth/login' ||
    req.path === '/auth/register' ||
    req.path === '/oauth/google/callback'
  ) {
    next();
    return;
  }

  const ip = getClientIp(req);
  const hasExplicitCred = Boolean(
    String(req.headers['x-haven-token'] || '').trim() ||
      String(req.headers['x-haven-pin'] || '').trim() ||
      typeof req.query.token === 'string' ||
      typeof req.query.pin === 'string'
  );

  if (!isDirectLocalRequest(req) || hasExplicitCred) {
    const waitSec = getLockoutRemainingSec(ip);
    if (waitSec > 0) {
      res.status(429).json({ error: 'rate_limited', pinRequired: true, retryAfterSec: waitSec });
      return;
    }
  }

  const resolved = resolveWorkspaceFromRequest(req, { allowQueryCreds: true });
  if (!resolved) {
    if (hasExplicitCred) {
      recordAuthFailure(ip);
    }
    res.status(401).json({ error: 'pin_required', pinRequired: true });
    return;
  }

  if (resolved.providedCred) {
    authFailures.delete(ip);
  }
  res.locals.workspace = workspaces.getOrCreateRuntime(resolved.workspaceId);
  next();
});

// Change the authenticated user's OWN passcode (testers NEVER touch Michael's owner PIN!)
app.post('/api/auth/pin', (req, res) => {
  const ws = getReqWorkspace(res);
  const { newPin } = req.body as { newPin?: string };
  const clean = String(newPin || '').trim();
  if (clean.length < 6 || clean.length > 32) {
    res.status(400).json({ error: 'Passcode must be at least 6 characters long.' });
    return;
  }
  const ok = workspaces.updateWorkspacePasscode(ws.id, clean);
  if (!ok) {
    res.status(400).json({ error: 'Could not update passcode.' });
    return;
  }
  res.json({ ok: true });
});

// Owner-only tester & invite management
app.get('/api/admin/testers', (_req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Owner access required.' });
    return;
  }
  res.json({
    ok: true,
    inviteCode: workspaces.getInviteCode(),
    testers: workspaces.listTestersSummary(),
  });
});

app.post('/api/admin/invite-code', (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Owner access required.' });
    return;
  }
  const { inviteCode } = req.body as { inviteCode?: string };
  const clean = String(inviteCode || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (clean.length < 6 || clean.length > 24) {
    res.status(400).json({ error: 'Invite code must be 6–24 letters or numbers.' });
    return;
  }
  const updated = workspaces.setInviteCode(clean);
  res.json({ ok: true, inviteCode: updated });
});

app.delete('/api/admin/testers/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Owner access required.' });
    return;
  }
  const deleted = await workspaces.deleteTesterWorkspace(req.params.id);
  res.json({ ok: deleted, testers: workspaces.listTestersSummary() });
});

app.get('/api/admin/browser-worker/health', async (_req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Owner access required.' });
    return;
  }
  const cfg = getRemoteWorkerConfigFromEnv();
  if (!cfg) {
    res.json({ ok: true, configured: false, mode: 'local', workers: [] });
    return;
  }
  const client = new RemoteBrowserWorkerClient(cfg);
  const health = await client.checkHealth(4000);
  res.json({
    ok: health.some((h) => h.ok),
    configured: true,
    mode: 'remote_desktop_vm',
    workers: health.map((h, i) => ({
      index: i + 1,
      ok: h.ok,
      activeSessions: h.activeSessions,
      maxSessions: h.maxSessions,
      freeMemMb: h.freeMemMb,
      totalMemMb: h.totalMemMb,
      headful: h.headful,
      osEgressGuard: h.osEgressGuard,
      ...(h.error ? { error: h.error } : {}),
    })),
  });
});

// Tester Feedback & Feature Requests (any signed-in user can submit; owner-only inbox!)
app.post('/api/feedback', (req, res) => {
  const ws = getReqWorkspace(res);
  if (isFeedbackThrottled(ws.id)) {
    res.status(429).json({ error: 'You’ve sent a lot of feedback recently — please wait a bit and try again.' });
    return;
  }
  const { kind, message, pageContext } = (req.body || {}) as {
    kind?: string;
    message?: string;
    pageContext?: string;
  };
  const cleanKind: FeedbackKind = kind === 'bug' || kind === 'feature' || kind === 'general' ? kind : 'general';
  const cleanMsg = typeof message === 'string' ? message.trim() : '';
  if (cleanMsg.length < 3) {
    res.status(400).json({ error: 'Please write at least a few words of feedback.' });
    return;
  }
  if (cleanMsg.length > 2000) {
    res.status(400).json({ error: 'Feedback must be 2,000 characters or less.' });
    return;
  }
  const summary = workspaces.getAccountSummary(ws.id);
  const userHandle = summary?.handle || ws.id;
  const userName = ws.profile.get().userName || summary?.displayName || 'Tester';
  const saved = feedbackStore.submit({
    kind: cleanKind,
    message: cleanMsg,
    workspaceId: ws.id,
    userHandle,
    userName,
    pageContext: typeof pageContext === 'string' ? pageContext : undefined,
  });
  recordFeedbackAttempt(ws.id);
  res.status(201).json({ ok: true, item: saved });
});

app.get('/api/admin/feedback', (_req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Only the Haven owner can view tester feedback.' });
    return;
  }
  res.json({ ok: true, items: feedbackStore.list(), unreadCount: feedbackStore.countUnread() });
});

app.patch('/api/admin/feedback/:id', (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Only the Haven owner can update tester feedback.' });
    return;
  }
  const status = (req.body as { status?: string })?.status;
  if (status !== 'new' && status !== 'done') {
    res.status(400).json({ error: 'status must be new or done' });
    return;
  }
  const updated = feedbackStore.setStatus(req.params.id, status);
  if (!updated) {
    res.status(404).json({ error: 'Feedback item not found.' });
    return;
  }
  res.json({ ok: true, item: updated, items: feedbackStore.list() });
});

app.delete('/api/admin/feedback/:id', (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Only the Haven owner can delete tester feedback.' });
    return;
  }
  const removed = feedbackStore.remove(req.params.id);
  if (!removed) {
    res.status(404).json({ error: 'Feedback item not found.' });
    return;
  }
  res.json({ ok: true, items: feedbackStore.list() });
});

function sanitizeConfigForClient(cfg: EngineConfig, availableModels: string[] = []) {
  return {
    ...cfg,
    apiKey: cfg.apiKey ? '••••••••' + cfg.apiKey.slice(-4) : '',
    hasApiKey: Boolean(cfg.apiKey),
    availableModels,
  };
}

function resolvePublicBaseUrl(req?: express.Request): string {
  // 1. Always honor an explicitly configured PERMANENT domain (Named Cloudflare Tunnel or Tailscale Funnel)
  if (process.env.HAVEN_PERMANENT_URL?.trim()) {
    return process.env.HAVEN_PERMANENT_URL.trim().replace(/\/+$/, '');
  }
  // 2. Prefer the LIVE incoming tunnel/proxy host header BEFORE process.env.PUBLIC_BASE_URL so quick-tunnel
  // rotations NEVER freeze Google OAuth redirect_uri on a stale startup env var!
  const fwdHost = req?.headers['x-forwarded-host'];
  const fwdProto = req?.headers['x-forwarded-proto'];
  if (typeof fwdHost === 'string' && fwdHost.trim()) {
    const proto = typeof fwdProto === 'string' && fwdProto.trim() ? fwdProto.split(',')[0].trim() : 'https';
    return `${proto}://${fwdHost.split(',')[0].trim()}`;
  }
  const hostHdr = req?.headers.host;
  if (typeof hostHdr === 'string' && hostHdr.trim() && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(hostHdr.trim())) {
    const proto =
      typeof fwdProto === 'string' && fwdProto.trim()
        ? fwdProto.split(',')[0].trim()
        : hostHdr.includes('trycloudflare.com') || hostHdr.includes('ts.net') || hostHdr.includes('run.app')
          ? 'https'
          : req?.protocol || 'https';
    return `${proto}://${hostHdr.trim()}`;
  }
  // 3. Fallback when called from localhost: read fresh PUBLIC_BASE_URL from server/.env if supervisor rotated it
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      const m = fs.readFileSync(envPath, 'utf8').match(/^\s*PUBLIC_BASE_URL\s*=\s*(.+)\s*$/m);
      if (m?.[1]?.trim()) return m[1].trim().replace(/\/+$/, '');
    }
  } catch {
    // ignore
  }
  if (process.env.PUBLIC_BASE_URL?.trim()) {
    return process.env.PUBLIC_BASE_URL.trim().replace(/\/+$/, '');
  }
  return `http://localhost:${PORT}`;
}

app.get('/api/bootstrap', async (req, res) => {
  const ws = getReqWorkspace(res);
  const isOwner = ws.role === 'owner';
  const models = isOwner ? await listAvailableModels(engineConfig) : [];
  const publicBase = resolvePublicBaseUrl(req);
  const isPublic = !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(publicBase);
  const readiness = getIntegrationReadiness(PORT, isPublic ? publicBase : undefined);
  res.json({
    account: workspaces.getAccountSummary(ws.id),
    messages: ws.agent.getMessages(),
    agentBusy: ws.agent.isBusyNow(),
    vm: ws.vm.getState(),
    vault: ws.vault.listMasked(),
    audit: ws.vault.getAuditLog(),
    memory: ws.memory.list(),
    ideas: ws.agent.getIdeasSnapshot().ideas,
    profile: ws.profile.get(),
    connectors: ws.connectors.getSnapshot(),
    integrations: {
      ...readiness,
      // Never expose host private home LAN IPs or Cloud Run link-local 169.254.x.x addresses!
      lanUrls: isOwner && !IS_CLOUD_RUN ? readiness.lanUrls : [],
      hasGoogleOAuthTokens: hasGoogleOAuthTokens(ws.dataDir),
      hasPlaidItems: hasPlaidItems(ws.dataDir),
    },
    ...(isOwner
      ? {
          accessPin: workspaces.getOwnerPin(),
          inviteCode: workspaces.getInviteCode(),
          testers: workspaces.listTestersSummary(),
          feedbackItems: feedbackStore.list(),
        }
      : {}),
    push: {
      publicKey: ws.push.getPublicKey(),
      subscribers: ws.push.getSubscriptionCount(),
    },
    config: isOwner
      ? sanitizeConfigForClient(engineConfig, models)
      : {
          provider: engineConfig.provider,
          baseUrl: '',
          model: '',
          apiKey: '',
          hasApiKey: false,
          availableModels: [],
          requireApprovalForPayments: engineConfig.requireApprovalForPayments,
          redactPiiBeforeModel: engineConfig.redactPiiBeforeModel,
          strictDomainPinning: engineConfig.strictDomainPinning,
          autoShredIdleSec: engineConfig.autoShredIdleSec,
        },
  });
  // Silently ensure background Calendar, Gmail, Active Tasks & Dates stay fresh when opening Haven (throttled per workspace)
  ws.agent.triggerGentleBackgroundCheck();
});

app.post('/api/chat', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { text, viewport, timeZone } = req.body as {
    text?: string;
    viewport?: 'mobile' | 'desktop';
    timeZone?: string;
  };
  if (!text?.trim()) {
    res.status(400).json({ error: 'Message text is required' });
    return;
  }
  if (typeof timeZone === 'string' && timeZone.trim() && timeZone.trim() !== ws.profile.getTimeZone()) {
    ws.profile.update({ timeZone: timeZone.trim() });
  }
  if (viewport === 'mobile' || viewport === 'desktop') {
    await ws.vm.setViewportMode(viewport);
  }
  res.json({ ok: true });
  void ws.agent.handleUserMessage(text);
});

app.post('/api/connect-prompt/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { decision } = req.body as { decision?: 'allow' | 'dismiss' };
  if (decision !== 'allow' && decision !== 'dismiss') {
    res.status(400).json({ ok: false, error: 'decision must be allow or dismiss' });
    return;
  }
  if (!ws.agent.hasPendingConnectPrompt(req.params.id)) {
    res.json({ ok: true, stale: true });
    return;
  }
  if (ws.agent.isBusyNow()) {
    res.status(409).json({ ok: false, error: 'Haven is finishing another step — please retry in a moment.' });
    return;
  }
  res.json({ ok: true, stale: false });
  void ws.agent.resolveConnectPrompt(req.params.id, decision).catch((err) => {
    console.error('[Connect] Unhandled resolveConnectPrompt error:', err instanceof Error ? err.message : String(err));
  });
});

app.post('/api/approval/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { decision } = req.body as { decision?: 'approve' | 'reject' };
  if (decision !== 'approve' && decision !== 'reject') {
    res.status(400).json({ ok: false, error: 'decision must be approve or reject' });
    return;
  }
  if (!ws.agent.hasPendingApproval(req.params.id)) {
    const existing = ws.agent.getMessages().find((m) => m.approval?.id === req.params.id)?.approval;
    res.json({ ok: true, stale: true, status: existing?.status || 'rejected' });
    return;
  }
  if (ws.agent.isBusyNow()) {
    res.status(409).json({ ok: false, error: 'Haven is finishing another step — please retry in a moment.' });
    return;
  }
  res.json({ ok: true, stale: false });
  void ws.agent.resolveApproval(req.params.id, decision).catch((err) => {
    console.error('[Approval] Unhandled resolveApproval error:', err instanceof Error ? err.message : String(err));
  });
});

app.post('/api/proactive/:messageId/action', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { actionId, viewport, timeZone } = (req.body || {}) as {
    actionId?: string;
    viewport?: 'mobile' | 'desktop';
    timeZone?: string;
  };
  const cleanActionId = typeof actionId === 'string' ? actionId.trim() : '';
  if (!cleanActionId || cleanActionId.length > 64) {
    res.status(400).json({ error: 'actionId is required' });
    return;
  }
  if (typeof timeZone === 'string' && timeZone.trim() && timeZone.trim() !== ws.profile.getTimeZone()) {
    ws.profile.update({ timeZone: timeZone.trim() });
  }
  if (viewport === 'mobile' || viewport === 'desktop') {
    await ws.vm.setViewportMode(viewport).catch(() => {});
  }
  const result = await ws.agent.resolveProactiveAction(req.params.messageId, cleanActionId, {
    executePrompt: false,
  });
  if (!result.ok) {
    res.status(404).json({ ok: false, error: result.error || 'Proactive action not found' });
    return;
  }
  await flushAllPendingFileWritesAsync();
  res.json({
    ok: true,
    stale: Boolean(result.stale),
    message: result.message,
    startedTurn: Boolean(result.startedTurn),
    mutedSender: result.mutedSender ?? null,
    connectors: ws.connectors.getSnapshot(),
  });
  if (result.promptToRun) {
    void ws.agent
      .handleUserMessage(result.promptToRun, {
        fromProactiveAction: true,
        proactiveMessageId: req.params.messageId,
        ...(result.proactiveSourceText ? { proactiveSourceText: result.proactiveSourceText } : {}),
        ...(result.proactiveSource ? { proactiveSource: result.proactiveSource } : {}),
      })
      .catch(() => {});
  }
});

app.post('/api/proactive/muted', (req, res) => {
  const ws = getReqWorkspace(res);
  const { target } = (req.body || {}) as { target?: string };
  const muted = typeof target === 'string' ? ws.connectors.muteProactiveSender(target) : null;
  if (!muted) {
    res.status(400).json({ error: 'Please specify a valid sender or company name to mute.' });
    return;
  }
  res.json({ ok: true, muted, connectors: ws.connectors.getSnapshot() });
});

app.delete('/api/proactive/muted', (req, res) => {
  const ws = getReqWorkspace(res);
  const bodyTarget = typeof (req.body as { target?: unknown } | undefined)?.target === 'string'
    ? (req.body as { target: string }).target
    : '';
  const queryTarget = typeof req.query.target === 'string' ? req.query.target : '';
  const target = bodyTarget || queryTarget;
  if (!target.trim()) {
    res.status(400).json({ error: 'target is required' });
    return;
  }
  const removed = ws.connectors.unmuteProactiveSender(target);
  res.json({ ok: true, removed, connectors: ws.connectors.getSnapshot() });
});

app.delete('/api/proactive/muted/:target', (req, res) => {
  const ws = getReqWorkspace(res);
  // Express already URL-decodes req.params.target — never double-decode (which throws URIError on '%'!)
  const removed = ws.connectors.unmuteProactiveSender(req.params.target || '');
  res.json({ ok: true, removed, connectors: ws.connectors.getSnapshot() });
});

app.post('/api/credential-prompt/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { decision, username, password, rememberSession } = req.body as {
    decision?: 'approve' | 'reject';
    username?: string;
    password?: string;
    rememberSession?: boolean;
  };
  if (decision !== 'approve' && decision !== 'reject') {
    res.status(400).json({ ok: false, error: 'decision must be approve or reject' });
    return;
  }
  if (!ws.agent.hasPendingCredentialPrompt(req.params.id)) {
    const existing = ws.agent.getMessages().find((m) => m.credentialPrompt?.id === req.params.id)?.credentialPrompt;
    res.json({ ok: true, stale: true, status: existing?.status || 'rejected' });
    return;
  }
  if (ws.agent.isBusyNow()) {
    res.status(409).json({ ok: false, error: 'Haven is finishing another step — please retry in a moment.' });
    return;
  }
  res.json({ ok: true, stale: false });
  void ws.agent
    .resolveCredentialPrompt(req.params.id, {
      decision,
      username,
      password,
      rememberSession: rememberSession !== false,
    })
    .catch((err) => {
      console.error(
        '[Credential] Unhandled resolveCredentialPrompt error:',
        err instanceof Error ? err.message : String(err)
      );
    });
});

app.post('/api/two-factor/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const decision = body.decision;
  const rawCode = body.code;
  const trustDevice = body.trustDevice !== false;

  if (decision !== 'submit' && decision !== 'approved_push' && decision !== 'cancel') {
    res.status(400).json({ ok: false, error: 'decision must be submit, approved_push, or cancel' });
    return;
  }

  let safeCode = '';
  if (decision === 'submit') {
    if (typeof rawCode !== 'string') {
      res.status(400).json({ ok: false, error: 'Security code must be a text string.' });
      return;
    }
    safeCode = rawCode.trim();
    if (safeCode.length < 1 || safeCode.length > 32) {
      res.status(400).json({ ok: false, error: 'Security code must be between 1 and 32 characters.' });
      return;
    }
  }

  if (!ws.agent.hasPendingTwoFactorPrompt(req.params.id)) {
    res.json({ ok: true, stale: true });
    return;
  }

  if (ws.agent.isBusyNow()) {
    res.status(409).json({ ok: false, error: 'Haven is finishing another step — please retry in a moment.' });
    return;
  }

  res.json({ ok: true, stale: false });
  void ws.agent
    .resolveTwoFactorPrompt(req.params.id, {
      decision,
      code: safeCode,
      trustDevice,
    })
    .catch((err) => {
      console.error('[TwoFactor] Unhandled resolveTwoFactorPrompt error:', err instanceof Error ? err.message : String(err));
    });
});

// Real W3C / iOS Safari 16.4+ Web Push Notifications (isolated per workspace)
app.get('/api/push/public-key', (_req, res) => {
  const ws = getReqWorkspace(res);
  res.json({ publicKey: ws.push.getPublicKey(), subscribers: ws.push.getSubscriptionCount() });
});

app.post('/api/push/subscribe', async (req, res) => {
  const ws = getReqWorkspace(res);
  const result = ws.push.subscribe(req.body);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  // Ensure this browser endpoint is NEVER left attached to any previously signed-in workspace!
  workspaces.revokePushEndpointFromOtherWorkspaces(result.endpoint, ws.id);
  await flushAllPendingFileWritesAsync();
  res.json({ ok: true, subscribers: ws.push.getSubscriptionCount() });
});

app.post('/api/push/unsubscribe', async (req, res) => {
  const ws = getReqWorkspace(res);
  const endpoint = typeof (req.body as { endpoint?: unknown })?.endpoint === 'string'
    ? (req.body as { endpoint: string }).endpoint.trim()
    : '';
  if (endpoint) {
    ws.push.unsubscribe(endpoint);
    await flushAllPendingFileWritesAsync();
  }
  res.json({ ok: true, subscribers: ws.push.getSubscriptionCount() });
});

app.post('/api/push/test', async (_req, res) => {
  const ws = getReqWorkspace(res);
  const assistantName = ws.profile.get().assistantName || 'Haven';
  const payload = {
    title: assistantName,
    body: 'Notifications are on — I’ll tap you quietly when something important comes up.',
    tag: 'haven-test',
  };
  const delivered = await ws.push.sendAll(payload);
  ws.broadcast('notification', { ...payload, kind: 'test' });
  res.json({ ok: true, delivered, subscribers: ws.push.getSubscriptionCount() });
});

// Official Google OAuth 2.0 & Plaid Link endpoints
app.get('/api/integrations/status', (req, res) => {
  const ws = getReqWorkspace(res);
  const publicBase = resolvePublicBaseUrl(req);
  const isPublic = !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(publicBase);
  const readiness = getIntegrationReadiness(PORT, isPublic ? publicBase : undefined);
  res.json({
    ...readiness,
    lanUrls: ws.role === 'owner' ? readiness.lanUrls : [],
    hasGoogleOAuthTokens: hasGoogleOAuthTokens(ws.dataDir),
    hasPlaidItems: hasPlaidItems(ws.dataDir),
  });
});

app.post('/api/integrations/configure', (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Only the Haven host owner can edit server integration keys.' });
    return;
  }
  const {
    googleClientId,
    googleClientSecret,
    plaidClientId,
    plaidSecret,
    plaidEnv,
  } = req.body as {
    googleClientId?: string;
    googleClientSecret?: string;
    plaidClientId?: string;
    plaidSecret?: string;
    plaidEnv?: string;
  };
  const updates: Record<string, string> = {};
  if (googleClientId?.trim() && googleClientSecret?.trim()) {
    updates.GOOGLE_CLIENT_ID = googleClientId.trim();
    updates.GOOGLE_CLIENT_SECRET = googleClientSecret.trim();
  }
  if (plaidClientId?.trim() && plaidSecret?.trim()) {
    updates.PLAID_CLIENT_ID = plaidClientId.trim();
    updates.PLAID_SECRET = plaidSecret.trim();
    updates.PLAID_ENV = plaidEnv === 'production' ? 'production' : 'sandbox';
  }
  if (!Object.keys(updates).length) {
    res.status(400).json({ error: 'Please enter both the Client ID and Secret.' });
    return;
  }
  try {
    saveEnvVarsLocally(updates);
    const publicBase = resolvePublicBaseUrl(req);
    const isPublic = !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(publicBase);
    const readiness = getIntegrationReadiness(PORT, isPublic ? publicBase : undefined);
    workspaces.broadcastAll('integrations_update', readiness);
    res.json({ ok: true, integrations: readiness });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsJson(val: unknown): string {
  return JSON.stringify(val)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    const h = u.hostname.toLowerCase();
    const configured = getConfiguredPublicOrigin();
    const isGitHubHaven =
      u.protocol === 'https:' &&
      h === 'mikebrock03.github.io' &&
      (u.pathname === '/haven' || u.pathname.startsWith('/haven/'));
    const isFallbackTunnel =
      !configured &&
      u.protocol === 'https:' &&
      (h.endsWith('.trycloudflare.com') || h.endsWith('.ts.net') || h.endsWith('.run.app'));
    const isLocal = u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$|^192\.168\.|^10\./.test(h);
    const allowedHost =
      (configured && u.origin.toLowerCase() === configured) ||
      isGitHubHaven ||
      isFallbackTunnel ||
      isLocal;
    if (allowedHost) {
      const stepParam = u.searchParams.get('step');
      const safeSuffix = stepParam === '4' ? '?step=4' : '';
      return `${u.origin}${u.pathname}${safeSuffix}`;
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

app.get('/api/oauth/google/start', (req, res) => {
  const ws = getReqWorkspace(res);
  const baseUrl = resolvePublicBaseUrl(req);
  const returnTo = sanitizeReturnTo(req.query.returnTo);
  const popup = req.query.popup === '1';
  // HMAC-signed OAuth state binds callback strictly to this authenticated workspace (prevents cross-user OAuth CSRF!)
  const state = workspaces.signOAuthState({
    wid: ws.id,
    returnTo: returnTo || undefined,
    popup,
  });
  const url = buildGoogleOAuthUrl(baseUrl, state);
  if (!url) {
    res.status(400).json({ error: 'Google Sign-In is not configured on this Haven server yet.' });
    return;
  }
  res.redirect(url);
});

app.get('/api/oauth/google/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const oauthErr = String(req.query.error || '').slice(0, 140);
  const rawState = String(req.query.state || '');
  const verifiedState = rawState ? workspaces.verifyOAuthState(rawState) : null;

  // Require a valid HMAC-signed OAuth state BEFORE rendering any script, postMessage, or redirect (prevents unauthenticated Reflected XSS / CSRF)
  if (!verifiedState) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res
      .status(400)
      .send(
        '<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:36px;text-align:center;background:#FAF8F4;color:#1C1917;"><h3>Invalid or expired Google sign-in session</h3><p>Please return to Haven and try again.</p></body></html>'
      );
    return;
  }

  const returnTo = sanitizeReturnTo(verifiedState.returnTo) || 'https://mikebrock03.github.io/haven/';
  const returnOrigin = new URL(returnTo).origin;
  const isPopup = Boolean(verifiedState.popup);

  const appendParam = (base: string, key: string, val: string) =>
    base.includes('?') ? `${base}&${key}=${encodeURIComponent(val)}` : `${base}?${key}=${encodeURIComponent(val)}`;
  const redirectSuccess = appendParam(returnTo, 'connected', 'google');
  const redirectCancelled = appendParam(returnTo, 'google_error', oauthErr || 'cancelled');

  if (oauthErr) {
    res.status(200).send(`<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:36px;text-align:center;background:#FAF8F4;color:#1C1917;">
      <h3>Google sign-in was cancelled</h3>
      <p>You can close this window and return to Haven.</p>
      <script>
        if (window.opener) {
          window.opener.postMessage({type:'haven-google-connected',ok:false,error:${safeJsJson(oauthErr)}},${safeJsJson(returnOrigin)});
          window.close();
        } else if (${safeJsJson(isPopup)}) {
          window.close();
        } else {
          window.location.href = ${safeJsJson(redirectCancelled)};
        }
      </script>
    </body></html>`);
    return;
  }
  if (!code) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res
      .status(400)
      .send(
        '<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:36px;text-align:center;background:#FAF8F4;color:#1C1917;"><h3>Missing Google authorization code</h3><p>Please return to Haven and try again.</p></body></html>'
      );
    return;
  }
  try {
    const ws = workspaces.getOrCreateRuntime(verifiedState.wid);
    const baseUrl = resolvePublicBaseUrl(req);
    const { email, events, emails, sentEmails, calendarOk, inboxOk, sentOk } = await exchangeGoogleAuthCode(
      code,
      baseUrl,
      ws.dataDir,
      ws.profile.getTimeZone()
    );
    ws.connectors.replaceRealGoogleData(events, emails, email, {
      forceCalendar: true,
      forceEnable: true,
      sentEmails,
      calendarOk,
      inboxOk,
      sentOk,
      markBackgroundSynced: true,
    });
    ws.agent.clearCachedIdeas();
    ws.vault.recordAudit({
      category: 'egress_allow',
      summary: `Connected Google Calendar & Gmail${email ? ` (${email})` : ''}`,
      detail: `Official Google Sign-In · Loaded ${events.length} events and ${emails.length} recent emails`,
    });
    await flushAllPendingFileWritesAsync();
    // Quietly run a proactive check shortly after Google connects (skips if user is actively resuming a chat turn!)
    const connectedWid = verifiedState.wid;
    setTimeout(() => {
      if (!workspaces.hasAccount(connectedWid)) return;
      void ws.agent
        .checkProactiveNow({ forceSync: false, ignoreIdleCooldown: false })
        .then(() => flushAllPendingFileWritesAsync())
        .catch(() => {});
    }, 8000);
    res.status(200).send(`<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:40px;text-align:center;background:#FAF8F4;color:#1C1917;">
      <h2 style="color:#146C4B;">Connected to Google!</h2>
      <p>${email ? `Signed in as ${escapeHtml(email)}` : 'Google Calendar & Gmail are ready.'}</p>
      <p id="close-note" style="color:#57534E;font-size:14px;margin-top:16px;">Returning to Haven…</p>
      <p id="return-btn" style="display:none;margin-top:20px;"><a href="${escapeHtml(redirectSuccess)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#146C4B;color:#fff;text-decoration:none;font-weight:600;">Return to Haven</a></p>
      <script>
        if (window.opener) {
          window.opener.postMessage({ type: 'haven-google-connected', ok: true, email: ${safeJsJson(email || '')}, events: ${safeJsJson(events.length)}, emails: ${safeJsJson(emails.length)} }, ${safeJsJson(returnOrigin)});
          setTimeout(() => window.close(), 350);
        } else if (${safeJsJson(isPopup)}) {
          window.close();
          setTimeout(() => {
            var n = document.getElementById('close-note');
            if (n) n.textContent = 'All set! You can close this window and go back to your Haven tab.';
            var b = document.getElementById('return-btn');
            if (b) b.style.display = 'block';
          }, 450);
        } else {
          window.location.href = ${safeJsJson(redirectSuccess)};
        }
      </script>
    </body></html>`);
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    const redirectErr = appendParam(returnTo, 'google_error', msg.slice(0, 140));
    res.status(isPopup ? 500 : 200).send(`<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:36px;text-align:center;background:#FAF8F4;color:#1C1917;">
      <h3>Could not finish Google sign-in</h3>
      <p style="color:#57534E;">${escapeHtml(msg)}</p>
      <script>
        if (window.opener) {
          window.opener.postMessage({type:'haven-google-connected',ok:false,error:${safeJsJson(msg)}},${safeJsJson(returnOrigin)});
        } else if (!${safeJsJson(isPopup)}) {
          window.location.href = ${safeJsJson(redirectErr)};
        }
      </script>
    </body></html>`);
  }
});

app.post('/api/oauth/google/sync', async (_req, res) => {
  const ws = getReqWorkspace(res);
  try {
    const { email, events, emails, sentEmails, calendarOk, inboxOk, sentOk } = await syncGoogleCalendarAndGmail(
      ws.dataDir,
      ws.profile.getTimeZone()
    );
    ws.connectors.replaceRealGoogleData(events, emails, email, {
      sentEmails,
      calendarOk,
      inboxOk,
      sentOk,
    });
    res.json({
      ok: true,
      email,
      eventsCount: events.length,
      emailsCount: emails.length,
      connectors: ws.connectors.getSnapshot(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

function sanitizePlaidRedirectUri(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = sanitizeReturnTo(raw);
  if (!cleaned) return '';
  try {
    const u = new URL(cleaned);
    // Plaid OAuth redirect_uri MUST be HTTPS and have no query string
    if (u.protocol !== 'https:') return '';
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

app.post('/api/plaid/link-token', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { redirectUri } = (req.body || {}) as { redirectUri?: string };
  const safeRedirectUri = sanitizePlaidRedirectUri(redirectUri);
  try {
    const token = await createPlaidLinkToken({
      workspaceId: ws.id,
      redirectUri: safeRedirectUri || undefined,
    });
    res.json(token);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/plaid/exchange', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { public_token, institution } = req.body as {
    public_token?: string;
    institution?: { name?: string; institution_id?: string };
  };
  if (!public_token) {
    res.status(400).json({ error: 'public_token required' });
    return;
  }
  try {
    const synced = await exchangePlaidPublicToken(public_token, ws.dataDir, institution);
    ws.connectors.replaceRealPlaidData(
      synced.accounts,
      synced.transactions,
      synced.institutionNames,
      synced.holdings
    );
    ws.agent.clearCachedIdeas();
    ws.vault.recordAudit({
      category: 'egress_allow',
      summary: `Connected ${synced.institutionName} via Plaid (read-only)`,
      detail: `Loaded ${synced.accounts.length} accounts, ${synced.holdings.length} holdings, and ${synced.transactions.length} recent transactions`,
    });
    await flushAllPendingFileWritesAsync();
    res.json({
      ok: true,
      count: synced.transactions.length,
      accountsCount: synced.accounts.length,
      holdingsCount: synced.holdings.length,
      transactionsCount: synced.transactions.length,
      institutionName: synced.institutionName,
      needsRelinkInstitutions: synced.needsRelinkInstitutions,
      connectors: ws.connectors.getSnapshot(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/plaid/sync', async (_req, res) => {
  const ws = getReqWorkspace(res);
  if (!hasPlaidItems(ws.dataDir)) {
    res.status(400).json({ error: 'No bank connected via Plaid yet.' });
    return;
  }
  try {
    const synced = await syncAllPlaidItems(ws.dataDir);
    if (synced.accounts.length > 0 || synced.transactions.length > 0 || synced.holdings.length > 0) {
      ws.connectors.replaceRealPlaidData(
        synced.accounts,
        synced.transactions,
        synced.institutionNames,
        synced.holdings
      );
    }
    res.json({
      ok: true,
      accountsCount: synced.accounts.length,
      holdingsCount: synced.holdings.length,
      transactionsCount: synced.transactions.length,
      needsRelinkInstitutions: synced.needsRelinkInstitutions,
      connectors: ws.connectors.getSnapshot(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Encrypted Local Profile & Personalization API
app.get('/api/profile', (_req, res) => {
  const ws = getReqWorkspace(res);
  res.json({ profile: ws.profile.get() });
});

app.post('/api/profile', async (req, res) => {
  const ws = getReqWorkspace(res);
  const prev = ws.profile.get();
  const updated = ws.profile.update(req.body || {});
  if (
    prev.homeLocation !== updated.homeLocation ||
    prev.userName !== updated.userName ||
    prev.assistantName !== updated.assistantName
  ) {
    ws.agent.clearCachedIdeas();
  }
  await flushAllPendingFileWritesAsync();
  res.json({ ok: true, profile: updated });
});

// Privacy-first opt-in Location & Timezone API (reverse-geocodes neighborhood/city, encrypted per workspace!)
app.post('/api/location', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { lat, lon, timeZone, homeLocation, clear } = (req.body || {}) as {
    lat?: number;
    lon?: number;
    timeZone?: string;
    homeLocation?: string;
    clear?: boolean;
  };
  try {
    const patch: Record<string, unknown> = {};
    if (typeof timeZone === 'string' && timeZone.trim()) {
      patch.timeZone = timeZone.trim();
    }
    if (typeof homeLocation === 'string') {
      patch.homeLocation = homeLocation.trim().slice(0, 120);
    }
    if (clear) {
      patch.currentLocation = null;
    } else if (lat !== undefined || lon !== undefined) {
      const nLat = Number(lat);
      const nLon = Number(lon);
      if (!Number.isFinite(nLat) || !Number.isFinite(nLon) || nLat < -90 || nLat > 90 || nLon < -180 || nLon > 180) {
        res.status(400).json({ error: 'Invalid location coordinates.' });
        return;
      }
      const label = await reverseGeocodeLocation(nLat, nLon);
      patch.currentLocation = {
        lat: Math.round(nLat * 100000) / 100000,
        lon: Math.round(nLon * 100000) / 100000,
        label,
        updatedAt: new Date().toISOString(),
      };
    }
    const updated = ws.profile.update(patch);
    ws.agent.clearCachedIdeas();
    await flushAllPendingFileWritesAsync();
    res.json({ ok: true, profile: updated });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Encrypted Local Memory API
app.get('/api/memory', (_req, res) => {
  const ws = getReqWorkspace(res);
  res.json({ items: ws.memory.list() });
});

app.post('/api/memory', async (req, res) => {
  const ws = getReqWorkspace(res);
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    category?: MemoryCategory;
    title?: unknown;
    detail?: unknown;
    goalArea?: unknown;
    subject?: unknown;
    relevantDate?: unknown;
    status?: unknown;
    followUpAt?: unknown;
    needsDetail?: unknown;
    links?: unknown;
  };
  const cleanTitle = typeof body.title === 'string' ? body.title.trim() : '';
  const cleanDetail = typeof body.detail === 'string' ? body.detail.trim() : '';
  const cleanGoalArea: GoalArea | undefined =
    body.goalArea !== undefined && body.goalArea !== null && body.goalArea !== ''
      ? sanitizeGoalArea(body.goalArea)
      : undefined;
  if (body.goalArea !== undefined && body.goalArea !== null && body.goalArea !== '' && !cleanGoalArea) {
    res.status(400).json({ error: 'Invalid goalArea' });
    return;
  }
  const cleanSubject = typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim() : undefined;
  const cleanDate =
    typeof body.relevantDate === 'string' && body.relevantDate.trim() ? body.relevantDate.trim() : undefined;
  const cleanStatus: MemoryStatus | undefined =
    body.status === 'active' || body.status === 'done' ? body.status : undefined;
  const cleanFollowUp =
    typeof body.followUpAt === 'string' && body.followUpAt.trim() ? body.followUpAt.trim() : undefined;
  const cleanNeedsDetail =
    typeof body.needsDetail === 'string' && body.needsDetail.trim() ? body.needsDetail.trim() : undefined;
  const cleanLinks = Array.isArray(body.links)
    ? body.links.filter((x): x is string => typeof x === 'string')
    : undefined;

  if (!cleanTitle) {
    res.status(400).json({ error: 'title is required' });
    return;
  }
  if (
    isUnsafeSecretMemory(
      cleanTitle,
      `${cleanDetail} ${(cleanLinks || []).join(' ')}`.trim(),
      cleanSubject || '',
      cleanNeedsDetail || ''
    )
  ) {
    res.status(400).json({
      error: 'Please store passwords, card numbers, or sensitive IDs in Saved Logins & Info rather than notes.',
    });
    return;
  }
  try {
    const item = ws.memory.add({
      category: body.category || 'idea',
      title: cleanTitle,
      detail: cleanDetail,
      ...(cleanGoalArea ? { goalArea: cleanGoalArea } : {}),
      subject: cleanSubject,
      relevantDate: cleanDate,
      status: cleanStatus,
      followUpAt: cleanFollowUp,
      needsDetail: cleanNeedsDetail,
      links: cleanLinks,
      source: 'manual',
    });
    ws.agent.touchActivity();
    await flushAllPendingFileWritesAsync();
    res.json({ ok: true, item, items: ws.memory.list() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save memory note.' });
  }
});

app.patch('/api/memory/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  const existing = ws.memory.getById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Memory note not found.' });
    return;
  }
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    category?: MemoryCategory;
    title?: unknown;
    detail?: unknown;
    goalArea?: unknown;
    subject?: unknown;
    relevantDate?: unknown;
    status?: unknown;
    followUpAt?: unknown;
    needsDetail?: unknown;
    links?: unknown;
  };
  if (body.title !== undefined && (typeof body.title !== 'string' || !body.title.trim())) {
    res.status(400).json({ error: 'title cannot be empty' });
    return;
  }
  if (body.detail !== undefined && typeof body.detail !== 'string') {
    res.status(400).json({ error: 'detail must be a string' });
    return;
  }
  let cleanGoalAreaPatch: GoalArea | null | undefined = undefined;
  if (body.goalArea === null || body.goalArea === '') {
    cleanGoalAreaPatch = null;
  } else if (body.goalArea !== undefined) {
    const parsedArea = sanitizeGoalArea(body.goalArea);
    if (!parsedArea) {
      res.status(400).json({ error: 'Invalid goalArea' });
      return;
    }
    cleanGoalAreaPatch = parsedArea;
  }
  if (body.status !== undefined && body.status !== null && body.status !== 'active' && body.status !== 'done') {
    res.status(400).json({ error: 'status must be active or done' });
    return;
  }
  if (body.links !== undefined && body.links !== null && !Array.isArray(body.links)) {
    res.status(400).json({ error: 'links must be an array of note paths or null' });
    return;
  }
  const nextTitle = typeof body.title === 'string' ? body.title.trim() : existing.title;
  const nextDetail = typeof body.detail === 'string' ? body.detail.trim() : existing.detail;
  const nextSubject =
    body.subject === null
      ? ''
      : typeof body.subject === 'string'
        ? body.subject.trim()
        : existing.subject || '';
  const nextNeedsDetail =
    body.needsDetail === null || body.needsDetail === ''
      ? ''
      : typeof body.needsDetail === 'string'
        ? body.needsDetail.trim()
        : existing.needsDetail || '';
  const nextLinksText = Array.isArray(body.links)
    ? body.links.filter((x): x is string => typeof x === 'string').join(' ')
    : '';
  if (isUnsafeSecretMemory(nextTitle, `${nextDetail} ${nextLinksText}`.trim(), nextSubject, nextNeedsDetail)) {
    res.status(400).json({
      error: 'Please store passwords, card numbers, or sensitive IDs in Saved Logins & Info rather than notes.',
    });
    return;
  }
  try {
    const editedContentOrMeta =
      body.category !== undefined ||
      typeof body.title === 'string' ||
      typeof body.detail === 'string' ||
      cleanGoalAreaPatch !== undefined ||
      body.subject !== undefined ||
      body.relevantDate !== undefined ||
      body.links !== undefined;
    const updated = ws.memory.update(req.params.id, {
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.detail === 'string' ? { detail: body.detail } : {}),
      ...(cleanGoalAreaPatch !== undefined ? { goalArea: cleanGoalAreaPatch } : {}),
      ...(body.subject === null || typeof body.subject === 'string' ? { subject: body.subject } : {}),
      ...(body.relevantDate === null || typeof body.relevantDate === 'string'
        ? { relevantDate: body.relevantDate }
        : {}),
      ...(body.status === null || body.status === 'active' || body.status === 'done'
        ? { status: body.status as MemoryStatus | null }
        : {}),
      ...(body.followUpAt === null || typeof body.followUpAt === 'string'
        ? { followUpAt: body.followUpAt }
        : {}),
      ...(body.needsDetail === null || typeof body.needsDetail === 'string'
        ? { needsDetail: body.needsDetail }
        : {}),
      ...(body.links === null
        ? { links: null }
        : Array.isArray(body.links)
          ? { links: body.links.filter((x): x is string => typeof x === 'string') }
          : {}),
      ...(editedContentOrMeta ? { source: 'manual' as const } : {}),
    });
    if (!updated) {
      res.status(404).json({ error: 'Memory note not found.' });
      return;
    }
    ws.agent.touchActivity();
    ws.agent.clearCachedIdeas();
    await flushAllPendingFileWritesAsync();
    res.json({ ok: true, item: updated, items: ws.memory.list() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update memory note.' });
  }
});

app.delete('/api/memory/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  const deleted = ws.memory.delete(req.params.id);
  if (deleted) {
    ws.agent.clearCachedIdeas();
    await flushAllPendingFileWritesAsync();
  }
  res.json({ ok: deleted, items: ws.memory.list() });
});

// Personalized Ideas API (cached & encrypted per workspace, generated from what Haven privately knows)
app.get('/api/ideas', async (_req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  try {
    const allowLlm = ideasRateLimiter.canAutoGenerateLlm(ws.id);
    const snapshot = await ws.agent.getOrGenerateIdeas({
      allowLlm,
      onLlmStart: () => ideasRateLimiter.recordLlmGeneration(ws.id, 'auto'),
    });
    await flushAllPendingFileWritesAsync();
    res.json({ ok: true, ...snapshot });
  } catch (err) {
    console.error('[Ideas] fetch error:', err);
    res.status(502).json({ error: 'Could not load ideas right now — please try again in a moment.' });
  }
});

app.post('/api/ideas/refresh', async (_req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  const needsLlm = ws.agent.hasIdeasPersonalizationSignal();
  if (needsLlm) {
    const check = ideasRateLimiter.checkManualRefresh(ws.id);
    if (!check.allowed) {
      res.status(429).json({
        error: check.error || 'Please wait a moment before refreshing ideas again.',
        retryAfterSec: check.retryAfterSec,
      });
      return;
    }
  }
  try {
    const snapshot = await ws.agent.getOrGenerateIdeas({
      force: true,
      onLlmStart: () => ideasRateLimiter.recordLlmGeneration(ws.id, 'manual'),
    });
    await flushAllPendingFileWritesAsync();
    res.json({ ok: true, ...snapshot });
  } catch (err) {
    console.error('[Ideas] refresh error:', err);
    res.status(502).json({ error: 'Could not refresh ideas right now — please try again shortly.' });
  }
});

app.post('/api/ideas/:id/dismiss', async (req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  const result = ws.agent.dismissIdea(req.params.id);
  await flushAllPendingFileWritesAsync();
  res.json({ ok: result.dismissed, ...result.snapshot });
});

// Server-enforced Idea execution: runs ONLY the persisted, sanitized idea prompt with full
// indirect-prompt-injection guardrails (`fromProactiveAction: true`: blocks alert muting,
// DNS/HTTPS probing, site login hijacking, memory deletion/overwrites, and unconfirmed mutations).
app.post('/api/ideas/:id/run', async (req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  const idea = ws.agent.getIdeaById(req.params.id);
  if (!idea) {
    res.status(404).json({ error: 'That idea is no longer available — try refreshing your ideas.' });
    return;
  }
  const { viewport, timeZone } = (req.body || {}) as {
    viewport?: 'mobile' | 'desktop';
    timeZone?: string;
  };
  if (typeof timeZone === 'string' && timeZone.trim() && timeZone.trim() !== ws.profile.getTimeZone()) {
    ws.profile.update({ timeZone: timeZone.trim() });
  }
  if (viewport === 'mobile' || viewport === 'desktop') {
    await ws.vm.setViewportMode(viewport);
  }
  res.json({ ok: true, ideaId: idea.id });
  const ideaContext = `${idea.title} — ${idea.whyItFits}`.slice(0, 260);
  void ws.agent
    .handleUserMessage(idea.prompt, {
      fromProactiveAction: true,
      proactiveSourceText: ideaContext,
    })
    .catch(() => {});
});

// Encrypted Linked-Markdown Brain API (SOUL.md, SELF.md, PROACTIVE.md, REFLECTION.md + per-user MEMORY.md, USER.md & linked notes)
app.get('/api/brain', (_req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  res.json(ws.brain.getSnapshot());
});

app.post('/api/brain/sweep', async (_req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  const coalescingExisting =
    manualBrainSweepInFlight.has(ws.id) && ws.agent.isBrainSweepInFlight();
  let ownsInFlight = false;
  if (!coalescingExisting) {
    const throttleErr = getBrainSweepThrottleError(ws.id);
    if (throttleErr) {
      res.status(429).json({ error: throttleErr });
      return;
    }
    manualBrainSweepInFlight.add(ws.id);
    ownsInFlight = true;
  }
  try {
    const result = await ws.agent.runBrainConsolidationSweep({ force: true });
    // Release manual in-flight lock IMMEDIATELY once sweep settles (before GCS FUSE flush!)
    // so a request arriving during flushAllPendingFileWritesAsync() cannot skip rate-limiting!
    if (ownsInFlight) {
      manualBrainSweepInFlight.delete(ws.id);
      ownsInFlight = false;
    }
    if (result.skippedReason === 'busy') {
      res.status(409).json({
        error: 'Haven is currently replying in chat — please try tidying again in a moment.',
      });
      return;
    }
    if (!coalescingExisting) {
      recordBrainSweepAttempt(ws.id);
    }
    if (result.skippedReason === 'stale') {
      res.status(409).json({
        error: 'Your memories changed while tidying — please wait a minute and try again.',
      });
      return;
    }
    if (result.skippedReason === 'error' || !result.ran) {
      res.status(502).json({
        error: 'Could not tidy brain notes right now — please wait a minute and try again.',
      });
      return;
    }
    await flushAllPendingFileWritesAsync();
    res.json({
      ok: true,
      result,
      brain: ws.brain.getSnapshot(),
      memory: ws.memory.list(),
    });
  } catch (err) {
    console.error('[BrainSweep] manual error:', err);
    res.status(502).json({
      error: 'Could not tidy brain notes right now — please wait a minute and try again.',
    });
  } finally {
    if (ownsInFlight) {
      manualBrainSweepInFlight.delete(ws.id);
    }
  }
});

app.put('/api/brain/note', async (req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    path?: unknown;
    content?: unknown;
    createOnly?: unknown;
  };
  if (typeof body.path !== 'string' || typeof body.content !== 'string') {
    res.status(400).json({ error: 'Both path and content are required.' });
    return;
  }
  try {
    const result = ws.brain.saveUserNote(body.path, body.content, {
      createOnly: body.createOnly === true,
    });
    ws.agent.clearCachedIdeas();
    await flushAllPendingFileWritesAsync();
    res.json({
      ok: true,
      note: result.note,
      brain: result.brain,
      memory: ws.memory.list(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save brain note.' });
  }
});

app.delete('/api/brain/note', async (req, res) => {
  const ws = getReqWorkspace(res);
  ws.agent.touchActivity();
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { path?: unknown };
  const rawPath =
    typeof body.path === 'string'
      ? body.path
      : typeof req.query.path === 'string'
        ? req.query.path
        : '';
  if (!rawPath) {
    res.status(400).json({ error: 'Note path is required.' });
    return;
  }
  try {
    const result = ws.brain.deleteUserNote(rawPath);
    if (result.deleted) {
      ws.agent.clearCachedIdeas();
      await flushAllPendingFileWritesAsync();
    }
    res.json({
      ok: true,
      deleted: result.deleted,
      brain: result.brain,
      memory: ws.memory.list(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not delete brain note.' });
  }
});

// Real Calendar (.ics iCal feed), Real Email (strictly read-only TLS IMAP), Real Bank Vault & Disconnect APIs
app.post('/api/connect/calendar/ics', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { url } = req.body as { url?: string };
  if (!url?.trim()) {
    res.status(400).json({ error: 'Please paste your calendar link.' });
    return;
  }
  try {
    const { normalizedUrl, events } = await fetchRealIcsCalendar(url, ws.profile.getTimeZone());
    const host = new URL(normalizedUrl).hostname.replace(/^www\./, '').toLowerCase();
    const sourceLabel = host.includes('google')
      ? 'Google Calendar'
      : host.includes('icloud')
        ? 'Apple iCloud Calendar'
        : host.includes('outlook') || host.includes('office365') || host.includes('live.com')
          ? 'Outlook Calendar'
          : host;
    const snap = ws.connectors.connectRealCalendar(events, sourceLabel, normalizedUrl);
    ws.agent.clearCachedIdeas();
    ws.vault.recordAudit({
      category: 'egress_allow',
      summary: `Connected real calendar (${sourceLabel})`,
      detail: `Loaded ${events.length} real events privately on your device`,
    });
    await flushAllPendingFileWritesAsync();
    res.json({
      ok: true,
      count: events.length,
      sourceLabel,
      previewEvents: events.slice(0, 3),
      connectors: snap,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connect/calendar/refresh', async (_req, res) => {
  const ws = getReqWorkspace(res);
  const icsUrl = ws.connectors.getCalendarIcsUrl();
  if (!icsUrl) {
    res.status(400).json({ error: 'No calendar link saved to refresh.' });
    return;
  }
  try {
    const { normalizedUrl, events } = await fetchRealIcsCalendar(icsUrl, ws.profile.getTimeZone());
    const existing = ws.connectors.getSnapshot().connectors.find((c) => c.id === 'calendar');
    const snap = ws.connectors.connectRealCalendar(
      events,
      existing?.sourceLabel || new URL(normalizedUrl).hostname,
      normalizedUrl
    );
    res.json({ ok: true, count: events.length, previewEvents: events.slice(0, 3), connectors: snap });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connect/email/imap', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { email, appPassword, host } = req.body as {
    email?: string;
    appPassword?: string;
    host?: string;
  };
  if (!email?.trim() || !appPassword?.trim()) {
    res.status(400).json({ error: 'Please enter your email address and App Password.' });
    return;
  }
  try {
    const result = await fetchRealImapInbox({
      email: email.trim(),
      appPassword: appPassword.trim(),
      host: host?.trim() || undefined,
    });
    ws.vault.upsertSiteLogin({
      siteName: `Email (${email.trim()})`,
      domain: result.host,
      username: email.trim(),
      password: appPassword.replace(/\s+/g, ''),
    });
    const snap = ws.connectors.connectRealEmail(result.emails, email.trim());
    ws.agent.clearCachedIdeas();
    ws.vault.recordAudit({
      category: 'egress_allow',
      summary: `Connected real email (${email.trim()}) strictly read-only`,
      detail: `Loaded ${result.emails.length} recent inbox headers via TLS IMAP (${result.host})`,
    });
    await flushAllPendingFileWritesAsync();
    res.json({
      ok: true,
      count: result.emails.length,
      host: result.host,
      previewEmails: result.emails.slice(0, 3),
      connectors: snap,
      vault: ws.vault.listMasked(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connect/bank', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { siteName, domain, username, password } = req.body as {
    siteName?: string;
    domain?: string;
    username?: string;
    password?: string;
  };
  const cleanSite = siteName?.trim() || '';
  const cleanDomain = normalizeBaseDomain(domain || '');
  if (!cleanSite || !cleanDomain || isSharedMultiTenantDomain(cleanDomain) || !username?.trim() || !password?.trim()) {
    res.status(400).json({ error: 'Please enter a valid website domain, username, and password.' });
    return;
  }
  ws.vault.upsertSiteLogin({
    siteName: cleanSite,
    domain: domain!.trim(),
    username: username.trim(),
    password,
  });
  ws.agent.clearCachedIdeas();
  ws.vault.recordAudit({
    category: 'vault_inject',
    summary: `Locked ${cleanSite} sign-in in your private workspace`,
    detail: `Domain-pinned strictly to ${cleanDomain}`,
  });
  await flushAllPendingFileWritesAsync();
  res.json({ ok: true, entries: ws.vault.listMasked() });
});

app.post('/api/connect/bank/interactive-open', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { siteName, domain, loginUrl, viewport, credentialPromptId } = req.body as {
    siteName?: string;
    domain?: string;
    loginUrl?: string;
    viewport?: 'mobile' | 'desktop';
    credentialPromptId?: string;
  };
  const cleanDomain = normalizeBaseDomain(domain || '');
  const trimmedLoginUrl = loginUrl?.trim() || '';
  const targetUrl =
    trimmedLoginUrl &&
    /^https?:\/\//i.test(trimmedLoginUrl) &&
    normalizeBaseDomain(trimmedLoginUrl) === cleanDomain
      ? trimmedLoginUrl
      : cleanDomain
        ? `https://${cleanDomain}`
        : '';
  if (!siteName?.trim() || !cleanDomain || isSharedMultiTenantDomain(cleanDomain) || !targetUrl) {
    res.status(400).json({ error: 'Please choose a valid bank website to sign in.' });
    return;
  }
  if (
    !ws.agent.tryBeginInteractiveBrowserLock({
      cancelExistingVmPrompts: true,
      preserveCredentialPromptId: credentialPromptId,
    })
  ) {
    res.status(409).json({
      error: 'Haven is finishing another step right now — please tap again in a moment.',
    });
    return;
  }
  try {
    ws.vm.setSilent(false);
    if (viewport === 'mobile' || viewport === 'desktop') {
      await ws.vm.shred('Switching to fresh private sign-in window').catch(() => {});
      await ws.vm.setViewportMode(viewport);
    }
    await ws.vm.ensureBooted();
    await ws.vm.clearContextCookies(cleanDomain);
    await ws.vm.navigate(targetUrl, `Opening ${siteName.trim()}`);
    ws.vm.setStatus('takeover');
    const frame = await ws.vm.waitForLoginPageReady(10000);
    ws.vm.setStatus('takeover');
    let resumeMode = false;
    if (credentialPromptId) {
      resumeMode = Boolean(ws.agent.prepareManualSignInFromCredentialPrompt(credentialPromptId));
    }
    res.json({ ok: true, frame, vm: ws.vm.getState(), resumeMode });
  } catch (err) {
    // Always shred on failure so a failed bank open NEVER leaves a zombie "Checking online..." browser in the header!
    await ws.vm.shred('Cancelled after error').catch(() => {});
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    ws.agent.endInteractiveBrowserLock();
  }
});

app.post('/api/connect/bank/interactive-save', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { siteName, domain } = req.body as { siteName?: string; domain?: string };
  const cleanSite = (siteName || '').trim();
  const cleanDomain = normalizeBaseDomain(domain || '');
  if (!cleanSite || !cleanDomain || isSharedMultiTenantDomain(cleanDomain)) {
    res.status(400).json({ error: 'Missing or invalid bank website domain.' });
    return;
  }
  if (!ws.agent.tryBeginInteractiveBrowserLock()) {
    res.status(409).json({
      error: 'Haven is finishing another step right now — please tap Save again in a moment.',
    });
    return;
  }
  try {
    const authState = await ws.vm.inspectAuthState();
    if (authState.state === 'waf_blocked') {
      await ws.vm.shred(`${cleanSite} blocked cloud browser access`).catch(() => {});
      res.status(400).json({
        error: `${cleanSite} blocked our cloud server browser (Access Denied from their firewall). Use Connect with Plaid instead for view-only access.`,
      });
      return;
    }
    if (
      authState.state === 'login_form' ||
      authState.state === 'login_error' ||
      authState.state === 'captcha' ||
      authState.state === 'two_factor' ||
      authState.state === 'interstitial'
    ) {
      res.status(400).json({
        error:
          authState.state === 'captcha'
            ? `${cleanSite} is still showing a security check — finish that first, then tap Save.`
            : authState.state === 'two_factor'
              ? `${cleanSite} is still waiting for security verification — finish 2FA first, then tap Save.`
              : authState.state === 'interstitial'
                ? `Finish the prompt on ${cleanSite} until your account dashboard appears, then tap Save.`
                : `Looks like you’re still on ${cleanSite}’s sign-in screen. Finish signing in first, then tap Save.`,
      });
      return;
    }
    if (!authState.url || normalizeBaseDomain(authState.url) !== cleanDomain) {
      res.status(400).json({
        error: `Wait until you’re signed in on ${cleanSite} (${cleanDomain}) before tapping Save.`,
      });
      return;
    }
    const persisted = await ws.vm.persistSiteSession(cleanDomain);
    if (!persisted) {
      res.status(400).json({
        error: `Looks like ${cleanSite} hasn’t finished loading your signed-in account yet. Wait until your account summary appears, then tap Save.`,
      });
      return;
    }
    const existing = ws.vault.findByDomain(cleanDomain);
    if (!existing) {
      const slug = cleanSite.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      ws.vault.upsertEntry({
        label: `${cleanSite} Login`,
        vaultRef: `vault://site_${slug}`,
        pinnedDomains: [cleanDomain],
        fields: { signIn: 'Signed in directly (no password stored)' },
      });
    }
    ws.agent.clearCachedIdeas();
    ws.vault.recordAudit({
      category: 'vault_inject',
      summary: `Saved private browser session for ${cleanSite}`,
      detail: `Signed in directly on ${cleanDomain} — no password entered in Haven`,
    });
    await flushAllPendingFileWritesAsync();
    await ws.vm.shred(`Saved ${cleanSite} session`);
    res.json({ ok: true, entries: ws.vault.listMasked(), vm: ws.vm.getState() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    ws.agent.endInteractiveBrowserLock();
  }
});

app.post('/api/connectors/:id/disconnect', async (req, res) => {
  const ws = getReqWorkspace(res);
  const id = req.params.id as ConnectorId;
  if (!(id in CONNECTOR_META)) {
    res.status(400).json({ error: 'Invalid connector id' });
    return;
  }
  if (id === 'plaid') {
    await removeAllPlaidItems(ws.dataDir).catch(() => {});
  }
  if (
    (id === 'calendar' || id === 'gmail') &&
    (id === 'calendar' ? !ws.connectors.isConnected('gmail') : !ws.connectors.isConnected('calendar'))
  ) {
    clearGoogleOAuthTokens(ws.dataDir);
  }
  const snap = ws.connectors.disconnect(id);
  ws.agent.clearCachedIdeas();
  ws.vault.recordAudit({
    category: 'vm_lifecycle',
    summary: `Disconnected ${CONNECTOR_META[id].name}`,
    detail: 'Cached items cleared from this device',
  });
  await flushAllPendingFileWritesAsync();
  res.json({ ok: true, connectors: snap });
});

app.post('/api/connectors/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  const id = req.params.id as ConnectorId;
  const { enabled } = req.body as { enabled?: boolean };
  if (!(id in CONNECTOR_META) || typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'valid connector id and boolean enabled required' });
    return;
  }
  if (!enabled) {
    if (id === 'plaid') {
      await removeAllPlaidItems(ws.dataDir).catch(() => {});
    }
    if (
      (id === 'calendar' || id === 'gmail') &&
      (id === 'calendar' ? !ws.connectors.isConnected('gmail') : !ws.connectors.isConnected('calendar'))
    ) {
      clearGoogleOAuthTokens(ws.dataDir);
    }
    const snap = ws.connectors.disconnect(id);
    ws.agent.clearCachedIdeas();
    await flushAllPendingFileWritesAsync();
    res.json({ ok: true, connectors: snap });
    return;
  }
  if (id !== 'reminders') {
    res.status(400).json({
      error: `Please connect your real ${CONNECTOR_META[id].name} account instead of flipping a switch.`,
    });
    return;
  }
  const snap = ws.connectors.setEnabled(id, true);
  await flushAllPendingFileWritesAsync();
  res.json({ ok: true, connectors: snap });
});

// Encrypted Recovery Backup & Restore (strictly scoped to authenticated workspace's dataDir!)
const BACKUP_FILE_NAMES = [
  '.haven-profile.enc',
  '.haven-memory.enc',
  '.haven-brain.enc',
  '.haven-vault.enc',
  '.haven-sessions.enc',
  '.haven-connectors-v2.enc',
  '.haven-google-oauth.enc',
  '.haven-plaid-items.enc',
  '.haven-messages.enc',
  '.haven-context.enc',
  '.haven-ideas.enc',
] as const;

app.post('/api/backup/export', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { passphrase } = req.body as { passphrase?: string };
  const cleanPhrase = (passphrase || '').trim();
  if (cleanPhrase.length < 6) {
    res.status(400).json({ error: 'Please pick a recovery phrase that is at least 6 characters long.' });
    return;
  }
  try {
    ws.agent.flushPendingWrites();
    await flushAllPendingFileWritesAsync();
    const files: Record<string, string> = {};
    for (const name of BACKUP_FILE_NAMES) {
      const fullPath = path.resolve(ws.dataDir, name);
      if (fs.existsSync(fullPath)) {
        files[name] = fs.readFileSync(fullPath, 'utf8');
      }
    }
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(cleanPhrase, salt, 32);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(
      JSON.stringify({
        format: 'haven-recovery-v1',
        exportedAt: new Date().toISOString(),
        files,
      }),
      'utf8'
    );
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const backupPayload = {
      format: 'haven-recovery-v1',
      alg: 'AES-256-GCM',
      kdf: 'scrypt',
      exportedAt: new Date().toISOString(),
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
    ws.vault.recordAudit({
      category: 'vault_inject',
      summary: 'Created encrypted Recovery Backup file',
      detail: 'Protected with your private recovery phrase for moving to a new device',
    });
    res.json({
      ok: true,
      filename: `haven-backup-${new Date().toISOString().slice(0, 10)}.haven`,
      backupJson: JSON.stringify(backupPayload, null, 2),
      summary: {
        memories: ws.memory.list().length,
        savedLogins: ws.vault.listMasked().length,
        connectedApps: ws.connectors.getConnectedIds().length,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/backup/restore', async (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.agent.isBusyNow()) {
    res.status(409).json({
      error: 'Haven is finishing a task right now — please wait a moment before restoring a backup.',
    });
    return;
  }
  const { passphrase, backupJson } = req.body as { passphrase?: string; backupJson?: string };
  const cleanPhrase = (passphrase || '').trim();
  if (!cleanPhrase || !backupJson?.trim()) {
    res.status(400).json({ error: 'Please choose your .haven backup file and enter your recovery phrase.' });
    return;
  }
  let restoreLockAcquired = false;
  try {
    const parsed = JSON.parse(backupJson) as {
      format?: string;
      salt?: string;
      iv?: string;
      tag?: string;
      ciphertext?: string;
    };
    if (parsed.format !== 'haven-recovery-v1' || !parsed.salt || !parsed.iv || !parsed.tag || !parsed.ciphertext) {
      res.status(400).json({ error: 'That file does not look like a Haven recovery backup.' });
      return;
    }
    const key = crypto.scryptSync(cleanPhrase, Buffer.from(parsed.salt, 'base64'), 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(parsed.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');

    const bundle = JSON.parse(plain) as { format?: string; files?: Record<string, string> };
    if (bundle.format !== 'haven-recovery-v1' || !bundle.files) {
      res.status(400).json({ error: 'Backup contents could not be verified.' });
      return;
    }

    if (!ws.agent.tryBeginRestoreLock()) {
      res.status(409).json({
        error: 'Haven is finishing a task right now — please wait a moment before restoring a backup.',
      });
      return;
    }
    restoreLockAcquired = true;

    await ws.vm.wipePersistentProfile().catch(() => {});

    // Cancel any trailing deferred writes AFTER awaiting VM wipe (zero async yield before writing/unlinking files!)
    ws.agent.cancelPendingMessageWrites();
    cancelPendingWritesUnder(ws.dataDir);

    // Write every file included in the backup AND remove any stale workspace files absent from the backup
    // (so restoring an older/pre-session backup NEVER leaves stale .haven-sessions.enc, OAuth tokens, or messages on disk!).
    for (const name of BACKUP_FILE_NAMES) {
      const dest = path.resolve(ws.dataDir, name);
      const content = bundle.files[name];
      if (typeof content === 'string') {
        fs.writeFileSync(dest, content, { mode: 0o600 });
      } else if (fs.existsSync(dest)) {
        try {
          fs.unlinkSync(dest);
        } catch {
          // ignore
        }
      }
      recordFileWriteNow(dest);
    }

    const restoredProfile = ws.profile.reloadFromDisk();
    const { memory: restoredMemory, brain: restoredBrain } = ws.brain.reloadAfterRestore(() =>
      ws.memory.reloadFromDisk()
    );
    const restoredVault = ws.vault.reloadFromDisk();
    const restoredConnectors = ws.connectors.reloadFromDisk();
    const restoredMessages = ws.agent.reloadMessagesFromDisk();
    ws.vault.recordAudit({
      category: 'vault_inject',
      summary: 'Restored Haven from Recovery Backup',
      detail: 'Profile, memories, linked brain notes, saved logins, and connected feeds restored on this device',
    });
    // Ensure any post-reload migration writes (e.g. legacy stripping or slug migration) flush durably before HTTP 200!
    await flushAllPendingFileWritesAsync();

    res.json({
      ok: true,
      profile: restoredProfile,
      memory: restoredMemory,
      brain: restoredBrain,
      vault: restoredVault,
      connectors: restoredConnectors,
      messages: restoredMessages,
      ideas: ws.agent.getIdeasSnapshot().ideas,
    });
  } catch {
    res.status(400).json({
      error: 'That recovery phrase didn’t unlock this backup file. Double-check the phrase and try again.',
    });
  } finally {
    if (restoreLockAcquired) {
      ws.agent.endRestoreLock();
    }
  }
});

// VM Controls (Desktop + Mobile iOS Touch Viewport, strictly per-workspace!)
app.post('/api/vm/viewport', async (req, res) => {
  const ws = getReqWorkspace(res);
  try {
    const { mode } = req.body as { mode?: 'mobile' | 'desktop' };
    if (mode === 'mobile' || mode === 'desktop') {
      await ws.vm.setViewportMode(mode);
    }
    res.json({ ok: true, vm: ws.vm.getState() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/vm/shred', async (req, res) => {
  const ws = getReqWorkspace(res);
  const keepSavedSessions = Boolean((req.body as { keepSavedSessions?: boolean } | undefined)?.keepSavedSessions);
  if (!ws.agent.tryBeginInteractiveBrowserLock({ cancelExistingVmPrompts: true })) {
    res.status(409).json({
      ok: false,
      error: 'Haven is finishing another step — please tap Erase again in a moment.',
    });
    return;
  }
  try {
    ws.agent.clearRecentSiteSessions(undefined, { deferQueueDrain: true });
    if (!keepSavedSessions) {
      ws.vault.clearAllSiteSessions();
      ws.agent.clearCachedIdeas();
      await flushAllPendingFileWritesAsync();
    }
    const wiped = await ws.vm.shred('Erased by user', { wipeProfile: !keepSavedSessions });
    if (!wiped) {
      res.status(502).json({
        ok: false,
        vm: ws.vm.getState(),
        error: 'Closed the active browser, but could not confirm remote profile wipe — please try erasing again.',
      });
      return;
    }
    res.json({ ok: true, vm: ws.vm.getState() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    ws.agent.endInteractiveBrowserLock();
  }
});

app.post('/api/vm/resume-after-signin', async (_req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.agent.isBusyNow()) {
    res.status(409).json({
      error: 'Haven is finishing another step — please tap again in a moment.',
    });
    return;
  }
  try {
    const result = await ws.agent.resumeAfterManualSignIn();
    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Finish signing in first, then tap again.' });
      return;
    }
    res.json({ ok: true, vm: ws.vm.getState(), entries: ws.vault.listMasked() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/vm/takeover', async (req, res) => {
  const ws = getReqWorkspace(res);
  try {
    const { active } = req.body as { active?: boolean };
    if (active) {
      if (!ws.agent.tryBeginInteractiveBrowserLock()) {
        res.status(409).json({
          ok: false,
          error: 'Haven is finishing a browser step — please tap Step in again in a moment.',
        });
        return;
      }
      try {
        // Taking manual control invalidates any pending live-VM click approval so stale element indices cannot fire later!
        ws.agent.invalidateLiveVmApprovalOnTakeover();
        await ws.vm.ensureBooted();
        ws.vm.setStatus('takeover');
        const frame = await ws.vm.captureFrame('Direct user control');
        res.json({ ok: true, frame, vm: ws.vm.getState() });
      } finally {
        ws.agent.endInteractiveBrowserLock();
      }
    } else {
      // Never re-boot a sleeping/shredded browser when returning control!
      if (!ws.vm.isRunning()) {
        ws.agent.notifyTakeoverEnded();
        res.json({ ok: true, vm: ws.vm.getState() });
        return;
      }
      ws.vm.setStatus(ws.agent.hasWaitingVmPrompt() ? 'waiting_approval' : 'active');
      const frame = await ws.vm.captureFrame('Returned control to Haven').catch(() => undefined);
      ws.agent.notifyTakeoverEnded();
      res.json({ ok: true, ...(frame ? { frame } : {}), vm: ws.vm.getState() });
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/vm/input', async (req, res) => {
  const ws = getReqWorkspace(res);
  const body = req.body as
    | { type: 'click'; xRatio: number; yRatio: number }
    | { type: 'type'; text: string }
    | { type: 'key'; key: string }
    | { type: 'scroll'; deltaY: number }
    | { type: 'navigate'; url: string };

  if (!ws.vm.isRunning() || ws.vm.getState().status !== 'takeover') {
    res.status(409).json({
      ok: false,
      error: 'Tap Step in first to control the private browser directly.',
    });
    return;
  }
  if (!ws.agent.tryBeginInteractiveBrowserLock()) {
    res.status(409).json({
      ok: false,
      error: 'Haven is currently using the browser — please try again in a moment.',
    });
    return;
  }
  try {
    if (!ws.vm.isRunning() || ws.vm.getState().status !== 'takeover') {
      res.status(409).json({
        ok: false,
        error: 'Tap Step in first to control the private browser directly.',
      });
      return;
    }
    let frame;
    if (body.type === 'click') {
      frame = await ws.vm.userClick(body.xRatio, body.yRatio);
    } else if (body.type === 'type') {
      frame = await ws.vm.userType(body.text);
    } else if (body.type === 'key') {
      frame = await ws.vm.userKey(body.key);
    } else if (body.type === 'scroll') {
      frame = await ws.vm.scrollPage(body.deltaY);
    } else if (body.type === 'navigate') {
      let safeNavUrl = '';
      try {
        const raw = String(body.url || '').trim();
        const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          res.status(400).json({ ok: false, error: 'Only http:// and https:// URLs are allowed.' });
          return;
        }
        safeNavUrl = parsed.toString();
      } catch {
        res.status(400).json({ ok: false, error: 'Please enter a valid website URL.' });
        return;
      }
      frame = await ws.vm.navigate(safeNavUrl, `Opened ${safeNavUrl}`);
    }
    res.json({ ok: true, frame });
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    ws.agent.endInteractiveBrowserLock();
  }
});

// Saved Info (Encrypted Vault, strictly per-workspace!)
app.get('/api/vault', (_req, res) => {
  const ws = getReqWorkspace(res);
  res.json({ entries: ws.vault.listMasked() });
});

app.post('/api/vault', async (req, res) => {
  const ws = getReqWorkspace(res);
  const { id, label, vaultRef, pinnedDomains, fields } = req.body as {
    id?: string;
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  };
  if (!label || !vaultRef) {
    res.status(400).json({ error: 'label and vaultRef required' });
    return;
  }
  const rawDomains = Array.isArray(pinnedDomains)
    ? pinnedDomains.map((d) => String(d || '').trim()).filter(Boolean)
    : [];
  const validDomains = rawDomains.filter((d) => {
    const base = normalizeBaseDomain(d);
    return Boolean(base) && !isSharedMultiTenantDomain(base);
  });
  if (rawDomains.length > 0 && validDomains.length === 0) {
    res.status(400).json({ error: 'Please specify a valid website domain (not a shared hosting root).' });
    return;
  }
  const saved = ws.vault.upsertEntry({
    id,
    label,
    vaultRef,
    pinnedDomains: validDomains,
    fields: fields || {},
  });
  ws.agent.clearCachedIdeas();
  await flushAllPendingFileWritesAsync();
  res.json({ ok: true, entry: saved, entries: ws.vault.listMasked() });
});

app.delete('/api/vault/:id', async (req, res) => {
  const ws = getReqWorkspace(res);
  const existing = ws.vault.listMasked().find((e) => e.id === req.params.id);
  const deleted = ws.vault.deleteEntry(req.params.id);
  if (deleted) {
    ws.agent.clearCachedIdeas();
    if (existing && existing.pinnedDomains.length > 0) {
      for (const d of existing.pinnedDomains) {
        await ws.vm.clearContextCookies(d).catch(() => {});
      }
      // Always wipe the remote desktop profile whenever any saved site login is removed so
      // cookies/localStorage/IndexedDB for that site can never linger on disk (remaining sites auto-restore from vault).
      await ws.vm.wipePersistentProfile().catch(() => {});
    }
    await flushAllPendingFileWritesAsync();
  }
  res.json({ ok: deleted, entries: ws.vault.listMasked() });
});

// Advanced Model Config (owner-only!)
app.post('/api/config', async (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Owner access required.' });
    return;
  }
  const incoming = req.body as Partial<EngineConfig>;
  const nextKey =
    incoming.apiKey !== undefined && !incoming.apiKey.startsWith('••••')
      ? incoming.apiKey
      : engineConfig.apiKey;

  engineConfig = {
    ...engineConfig,
    ...incoming,
    apiKey: nextKey,
  };
  workspaces.updateIdleTimeouts(engineConfig.autoShredIdleSec);
  const models = await listAvailableModels(engineConfig);
  res.json({ ok: true, config: sanitizeConfigForClient(engineConfig, models) });
});

app.post('/api/config/test', async (req, res) => {
  const ws = getReqWorkspace(res);
  if (ws.role !== 'owner') {
    res.status(403).json({ error: 'Owner access required.' });
    return;
  }
  const incoming = req.body as Partial<EngineConfig>;
  const testCfg: EngineConfig = {
    ...engineConfig,
    ...incoming,
    apiKey:
      incoming.apiKey && !incoming.apiKey.startsWith('••••')
        ? incoming.apiKey
        : engineConfig.apiKey,
  };
  const result = await testEngineConnection(testCfg);
  res.json(result);
});

app.get('/api/audit', (_req, res) => {
  const ws = getReqWorkspace(res);
  res.json({ audit: ws.vault.getAuditLog() });
});

// Serve built React PWA for direct iPhone / LAN / HTTPS tunnel access on single port 4310
const CLIENT_DIST = path.resolve(process.cwd(), '../client/dist');
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  let runtime: WorkspaceRuntime | null = null;
  try {
    const ip = getClientIp(req);
    const parsed = new URL(req.url || '/ws', 'http://localhost');
    const hasExplicitCred = Boolean(
      (parsed.searchParams.get('token') || '').trim() || (parsed.searchParams.get('pin') || '').trim()
    );

    if (!isDirectLocalRequest(req) || hasExplicitCred) {
      if (getLockoutRemainingSec(ip) > 0) {
        ws.close(4429, 'Too many attempts');
        return;
      }
    }

    const resolved = resolveWorkspaceFromRequest(req, { allowQueryCreds: true });
    if (!resolved) {
      if (hasExplicitCred) recordAuthFailure(ip);
      ws.close(4401, 'Sign-in required');
      return;
    }

    if (resolved.providedCred) authFailures.delete(ip);
    runtime = workspaces.getOrCreateRuntime(resolved.workspaceId);
  } catch {
    ws.close(4401, 'Sign-in required');
    return;
  }

  runtime.sockets.add(ws);
  const boundRuntime = runtime;
  ws.on('close', () => boundRuntime.sockets.delete(ws));
});

server.listen(PORT, '0.0.0.0', () => {
  const info = getIntegrationReadiness(PORT);
  console.log(`\nHaven multi-user server listening on port ${PORT} (${IS_CLOUD_RUN ? 'Cloud Run 24/7' : 'local'})`);
  if (!IS_CLOUD_RUN) {
    console.log(`Owner Passcode: ${workspaces.getOwnerPin()} | Friend Invite Code: ${workspaces.getInviteCode()}`);
    if (info.lanUrls.length) {
      console.log(`Open on your iPhone (same Wi-Fi): ${info.lanUrls[0]}`);
    }
  }
  console.log(`Open-source model: ${engineConfig.model} @ ${engineConfig.baseUrl}\n`);
});

process.on('SIGINT', async () => {
  await workspaces.shutdownAll();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await workspaces.shutdownAll();
  process.exit(0);
});
