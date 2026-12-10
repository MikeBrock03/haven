import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import { EncryptedActivityStore, recordActivityFromChatMessage } from './activityStore.js';
import { AgentOrchestrator } from './agentOrchestrator.js';
import { EncryptedBrainStore } from './brainStore.js';
import { LocalConnectorsStore } from './connectors.js';
import {
  cancelPendingWritesUnder,
  decryptAesGcmJson,
  encryptAesGcmJson,
  flushAllPendingFileWrites,
  flushAllPendingFileWritesAsync,
  writeFileSafe,
} from './cryptoHelper.js';
import { EncryptedMemoryStore } from './memoryStore.js';
import { LocalProfileStore } from './profileStore.js';
import {
  clearAllPushSubscriptionsFromDisk,
  PushNotificationService,
  removePushEndpointFromDisk,
} from './pushService.js';
import { saveEnvVarsLocally } from './realIntegrations.js';
import type { ChatMessage, EngineConfig } from './types.js';
import { clearGoogleOAuthTokens, removeAllPlaidItems } from './realIntegrations.js';
import { RemoteBrowserWorkerClient, getRemoteWorkerConfigFromEnv } from './browserDriver.js';
import { EncryptedVault } from './vault.js';
import { EphemeralVMManager } from './vmManager.js';

export type WorkspaceRole = 'owner' | 'tester';

function getOwnerEmailAlias(): string {
  return (process.env.HAVEN_OWNER_EMAIL || 'brockman.michael2003@gmail.com').trim().toLowerCase();
}

export interface WorkspaceAccountRecord {
  id: string;
  handle: string;
  displayName: string;
  role: WorkspaceRole;
  pinSalt: string;
  pinHash: string;
  createdAt: string;
  lastActiveAt: string;
}

export interface WorkspaceRuntime {
  id: string;
  handle: string;
  displayName: string;
  role: WorkspaceRole;
  dataDir: string;
  vault: EncryptedVault;
  memory: EncryptedMemoryStore;
  brain: EncryptedBrainStore;
  activity: EncryptedActivityStore;
  profile: LocalProfileStore;
  connectors: LocalConnectorsStore;
  push: PushNotificationService;
  vm: EphemeralVMManager;
  agent: AgentOrchestrator;
  sockets: Set<WebSocket>;
  lastUsedAt: number;
  broadcast: (type: string, payload: unknown) => void;
}

const REGISTRY_SALT = 'haven-workspaces-registry-salt-v1';
const PASSWORD_RESET_SALT = 'haven-password-resets-salt-v1';
export const MIN_PASSCODE_LEN = 6;
export const MAX_PASSCODE_LEN = 64;
export const RESET_CODE_TTL_MS = 15 * 60 * 1000;
const RESET_CODE_MAX_ATTEMPTS = 5;
const RESET_EMAIL_COOLDOWN_MS = 60 * 1000;
const RESET_EMAIL_MAX_PER_HOUR = 4;
const RESET_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const DUMMY_RESET_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_RESET_HASH = crypto.scryptSync('HAVEN-DUMMY-CODE', DUMMY_RESET_SALT, 32).toString('hex');

interface PasswordResetChallengeRecord {
  workspaceId: string;
  codeSalt: string;
  codeHash: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  source: 'email' | 'owner';
}

export function normalizeResetCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 16);
}

export function performDummyResetScrypt(input = 'HAVEN-DUMMY-TIMING'): void {
  verifyPasscodeHash(input, DUMMY_RESET_SALT, DUMMY_RESET_HASH);
}

function generateResetCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += RESET_CODE_ALPHABET[crypto.randomInt(0, RESET_CODE_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function getMaxConcurrentBrowsers(): number {
  return getRemoteWorkerConfigFromEnv() ? 8 : 3;
}

function encryptJson(data: unknown): string {
  return encryptAesGcmJson(data, REGISTRY_SALT);
}

function decryptJson<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, REGISTRY_SALT);
}

function encryptResetStore(data: unknown): string {
  return encryptAesGcmJson(data, PASSWORD_RESET_SALT);
}

function decryptResetStore<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, PASSWORD_RESET_SALT);
}

function hashPasscode(passcode: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 32).toString('hex');
  return { salt, hash: derived };
}

function verifyPasscodeHash(passcode: string, salt: string, expectedHash: string): boolean {
  try {
    const derived = crypto.scryptSync(passcode, salt, 32);
    const expected = Buffer.from(expectedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function normalizeHandle(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^a-z0-9._@+-]/g, '')
    .slice(0, 80);
}

export class WorkspaceManager {
  private readonly rootDir: string;
  private readonly workspacesDir: string;
  private readonly registryFile: string;
  private readonly resetChallengesFile: string;
  private readonly getConfig: () => EngineConfig;
  private sessionSecret: string;
  private inviteCode: string;
  private ownerPin: string;
  private ownerPinEnvBaseline: string;
  private accounts = new Map<string, WorkspaceAccountRecord>();
  private runtimes = new Map<string, WorkspaceRuntime>();
  private resetChallenges = new Map<string, PasswordResetChallengeRecord>();
  private resetEmailHistory = new Map<string, number[]>();

  constructor(params: { rootDir: string; getConfig: () => EngineConfig; ownerPin: string }) {
    this.rootDir = path.resolve(params.rootDir);
    this.workspacesDir = path.join(this.rootDir, 'workspaces');
    this.registryFile = path.join(this.rootDir, '.haven-workspaces.enc');
    this.resetChallengesFile = path.join(this.rootDir, '.haven-password-resets.enc');
    this.getConfig = params.getConfig;
    this.ownerPin = params.ownerPin;

    fs.mkdirSync(this.workspacesDir, { recursive: true, mode: 0o700 });

    // Persist stable session signing secret, invite code, and owner PIN override (on local Mac in server/.env, AND in persistent DATA_ROOT!)
    const secretsFile = path.join(this.rootDir, '.haven-runtime-secrets.enc');
    let persistedSecrets: {
      sessionSecret?: string;
      inviteCode?: string;
      ownerPin?: string;
      ownerPinEnvBaseline?: string;
    } = {};
    try {
      if (fs.existsSync(secretsFile)) {
        persistedSecrets = decryptJson(fs.readFileSync(secretsFile, 'utf8'));
      }
    } catch {
      // ignore
    }

    const envOwnerPinBaseline = (params.ownerPin || '').trim();
    this.ownerPinEnvBaseline = envOwnerPinBaseline;

    let secret = (process.env.HAVEN_SESSION_SECRET || persistedSecrets.sessionSecret || '').trim();
    // Prefer persisted runtime inviteCode when present so admin invite-code changes survive Cloud Run restarts!
    let invite = (persistedSecrets.inviteCode || process.env.HAVEN_INVITE_CODE || '').trim();
    const envUpdates: Record<string, string> = {};
    // Prefer persisted runtime ownerPin whenever:
    //  1) HAVEN_ACCESS_PIN env var is unset (envOwnerPinBaseline === ''), OR
    //  2) HAVEN_ACCESS_PIN env var still equals the recorded baseline (operator did not deploy an emergency reset).
    // Only generate a random 6-digit PIN if neither an env PIN nor a persisted PIN exists!
    let secretsDirty = false;
    if (
      persistedSecrets.ownerPin &&
      (!envOwnerPinBaseline ||
        persistedSecrets.ownerPinEnvBaseline === envOwnerPinBaseline ||
        (!persistedSecrets.ownerPinEnvBaseline && !process.env.HAVEN_ACCESS_PIN))
    ) {
      this.ownerPin = persistedSecrets.ownerPin;
      if (persistedSecrets.ownerPinEnvBaseline !== envOwnerPinBaseline) {
        secretsDirty = true;
      }
    } else if (envOwnerPinBaseline) {
      this.ownerPin = envOwnerPinBaseline;
      if (persistedSecrets.ownerPinEnvBaseline !== envOwnerPinBaseline || persistedSecrets.ownerPin !== envOwnerPinBaseline) {
        secretsDirty = true;
      }
    } else {
      this.ownerPin = String(crypto.randomInt(100000, 999999));
      envUpdates.HAVEN_ACCESS_PIN = this.ownerPin;
      secretsDirty = true;
    }
    if (secret.length < 32) {
      secret = crypto.randomBytes(32).toString('hex');
      envUpdates.HAVEN_SESSION_SECRET = secret;
      secretsDirty = true;
    }
    if (invite.length < 6) {
      const codeNum = crypto.randomInt(1000, 9999);
      invite = `HAVEN-${codeNum}`;
      envUpdates.HAVEN_INVITE_CODE = invite;
      secretsDirty = true;
    }
    this.sessionSecret = secret;
    this.inviteCode = invite;
    if (secretsDirty || !fs.existsSync(secretsFile)) {
      this.persistRuntimeSecrets();
      if (!process.env.K_SERVICE && !process.env.HAVEN_DATA_DIR && Object.keys(envUpdates).length > 0) {
        try {
          saveEnvVarsLocally(envUpdates);
        } catch {
          // non-fatal
        }
      }
    }

    this.loadRegistry();
    this.ensureOwnerAccount();
    this.loadResetChallenges();
  }

  getOwnerDataDir(): string {
    return this.rootDir;
  }

  private loadResetChallenges() {
    try {
      if (!fs.existsSync(this.resetChallengesFile)) return;
      const list = decryptResetStore<PasswordResetChallengeRecord[]>(
        fs.readFileSync(this.resetChallengesFile, 'utf8')
      );
      const now = Date.now();
      let pruned = false;
      for (const rec of list) {
        if (
          rec?.workspaceId &&
          rec.codeSalt &&
          rec.codeHash &&
          typeof rec.expiresAt === 'number' &&
          rec.expiresAt > now &&
          this.accounts.has(rec.workspaceId)
        ) {
          this.resetChallenges.set(rec.workspaceId, rec);
        } else {
          pruned = true;
        }
      }
      if (pruned) {
        this.persistResetChallenges();
      }
    } catch (err) {
      console.error('[Workspaces] Failed to read password reset store:', err);
    }
  }

  private persistResetChallenges() {
    try {
      const now = Date.now();
      for (const [wid, rec] of this.resetChallenges.entries()) {
        if (rec.expiresAt <= now) this.resetChallenges.delete(wid);
      }
      writeFileSafe(
        this.resetChallengesFile,
        encryptResetStore(Array.from(this.resetChallenges.values()))
      );
    } catch (err) {
      console.error('[Workspaces] Failed to persist password reset store:', err);
    }
  }

  private persistRuntimeSecrets() {
    try {
      const secretsFile = path.join(this.rootDir, '.haven-runtime-secrets.enc');
      writeFileSafe(
        secretsFile,
        encryptJson({
          sessionSecret: this.sessionSecret,
          inviteCode: this.inviteCode,
          ownerPin: this.ownerPin,
          ownerPinEnvBaseline: this.ownerPinEnvBaseline,
        })
      );
    } catch (err) {
      console.error('[Workspaces] Could not persist runtime secrets file:', err);
    }
  }

  private loadRegistry() {
    try {
      if (fs.existsSync(this.registryFile)) {
        const list = decryptJson<WorkspaceAccountRecord[]>(fs.readFileSync(this.registryFile, 'utf8'));
        for (const rec of list) {
          if (rec?.id && rec?.handle) {
            this.accounts.set(rec.id, rec);
          }
        }
      }
    } catch (err) {
      console.error('[Workspaces] Failed to read workspace registry:', err);
    }
  }

  private persistRegistry() {
    try {
      writeFileSafe(this.registryFile, encryptJson(Array.from(this.accounts.values())));
    } catch (err) {
      console.error('[Workspaces] Failed to persist workspace registry:', err);
    }
  }

  private ensureOwnerAccount() {
    const existing = this.accounts.get('owner');
    const hashed = hashPasscode(this.ownerPin);
    if (!existing) {
      this.accounts.set('owner', {
        id: 'owner',
        handle: 'michael',
        displayName: 'Michael',
        role: 'owner',
        pinSalt: hashed.salt,
        pinHash: hashed.hash,
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
      });
      this.persistRegistry();
    } else if (!verifyPasscodeHash(this.ownerPin, existing.pinSalt, existing.pinHash)) {
      // Keep owner hash synchronized with HAVEN_ACCESS_PIN
      existing.pinSalt = hashed.salt;
      existing.pinHash = hashed.hash;
      this.persistRegistry();
    }
  }

  getOwnerPin(): string {
    return this.ownerPin;
  }

  setOwnerPin(newPin: string): void {
    this.ownerPin = newPin;
    const owner = this.accounts.get('owner');
    if (owner) {
      const hashed = hashPasscode(newPin);
      owner.pinSalt = hashed.salt;
      owner.pinHash = hashed.hash;
      this.persistRegistry();
    }
  }

  getInviteCode(): string {
    return this.inviteCode;
  }

  setInviteCode(newCode: string): string {
    const clean = newCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    this.inviteCode = clean;
    this.persistRuntimeSecrets();
    if (!process.env.K_SERVICE && !process.env.HAVEN_DATA_DIR) {
      try {
        saveEnvVarsLocally({ HAVEN_INVITE_CODE: clean });
      } catch {
        // non-fatal
      }
    }
    return clean;
  }

  inviteCodeMatches(provided: string): boolean {
    const clean = provided.trim().toUpperCase();
    const expected = this.inviteCode.trim().toUpperCase();
    if (!clean || !expected || clean.length !== expected.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  ownerPinMatches(provided: string): boolean {
    const clean = provided.trim();
    if (!this.ownerPin) return true;
    if (!clean || clean.length !== this.ownerPin.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(this.ownerPin));
    } catch {
      return false;
    }
  }

  private computePinDigest(rec: WorkspaceAccountRecord): string {
    return crypto
      .createHmac('sha256', this.sessionSecret)
      .update(`pv:${rec.id}:${rec.pinSalt}:${rec.pinHash}`)
      .digest('base64url')
      .slice(0, 16);
  }

  signSessionToken(workspaceId: string, role: WorkspaceRole): string {
    const rec = this.accounts.get(workspaceId);
    const payload = Buffer.from(
      JSON.stringify({
        wid: workspaceId,
        role,
        ...(rec ? { pv: this.computePinDigest(rec) } : {}),
        iat: Date.now(),
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
      }),
      'utf8'
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', this.sessionSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifySessionToken(token: string): { workspaceId: string; role: WorkspaceRole } | null {
    const clean = token.trim();
    const dot = clean.indexOf('.');
    if (dot <= 0) return null;
    const payloadB64 = clean.slice(0, dot);
    const sigB64 = clean.slice(dot + 1);
    const expectedSig = crypto.createHmac('sha256', this.sessionSecret).update(payloadB64).digest('base64url');
    try {
      const a = Buffer.from(sigB64);
      const b = Buffer.from(expectedSig);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        wid?: string;
        role?: WorkspaceRole;
        pv?: string;
        exp?: number;
      };
      if (!parsed.wid || !parsed.exp || parsed.exp < Date.now()) return null;
      const rec = this.accounts.get(parsed.wid);
      if (!rec) return null;
      if (typeof parsed.pv !== 'string' || !parsed.pv) return null;
      const expectedPv = Buffer.from(this.computePinDigest(rec));
      const actualPv = Buffer.from(parsed.pv);
      if (actualPv.length !== expectedPv.length || !crypto.timingSafeEqual(actualPv, expectedPv)) return null;
      return { workspaceId: rec.id, role: rec.role };
    } catch {
      return null;
    }
  }

  signOAuthState(payload: { wid: string; returnTo?: string; popup?: boolean }): string {
    const body = Buffer.from(
      JSON.stringify({ ...payload, ts: Date.now() }),
      'utf8'
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', this.sessionSecret).update(`oauth:${body}`).digest('base64url');
    return `${body}.${sig}`;
  }

  verifyOAuthState(rawState: string): { wid: string; returnTo?: string; popup?: boolean } | null {
    const clean = rawState.trim();
    const dot = clean.indexOf('.');
    if (dot <= 0) return null;
    const body = clean.slice(0, dot);
    const sig = clean.slice(dot + 1);
    const expected = crypto.createHmac('sha256', this.sessionSecret).update(`oauth:${body}`).digest('base64url');
    try {
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
        wid?: string;
        returnTo?: string;
        popup?: boolean;
        ts?: number;
      };
      if (!parsed.wid || !this.accounts.has(parsed.wid)) return null;
      // OAuth state expires in 20 minutes
      if (parsed.ts && Date.now() - parsed.ts > 20 * 60 * 1000) return null;
      return { wid: parsed.wid, returnTo: parsed.returnTo, popup: Boolean(parsed.popup) };
    } catch {
      return null;
    }
  }

  authenticateLogin(params: { handle?: string; pin: string }): {
    account: WorkspaceAccountRecord;
    token: string;
  } | null {
    const cleanPin = params.pin.trim();
    if (!cleanPin) return null;
    const cleanHandle = normalizeHandle(params.handle || '');

    // If handle/email is provided, match strictly against that account
    if (cleanHandle) {
      const ownerEmail = getOwnerEmailAlias();
      for (const rec of this.accounts.values()) {
        const isOwnerEmailAlias =
          rec.id === 'owner' && Boolean(ownerEmail) && cleanHandle === ownerEmail;
        if (rec.handle === cleanHandle || isOwnerEmailAlias) {
          const matched =
            rec.id === 'owner'
              ? this.ownerPinMatches(cleanPin)
              : verifyPasscodeHash(cleanPin, rec.pinSalt, rec.pinHash);
          if (!matched) return null;
          rec.lastActiveAt = new Date().toISOString();
          this.persistRegistry();
          return { account: rec, token: this.signSessionToken(rec.id, rec.role) };
        }
      }
      return null;
    }

    // No handle provided: check ALL accounts (owner + testers) so a colliding tester passcode NEVER escalates to owner!
    const matches: WorkspaceAccountRecord[] = [];
    if (this.ownerPinMatches(cleanPin)) {
      const owner = this.accounts.get('owner');
      if (owner) matches.push(owner);
    }
    for (const rec of this.accounts.values()) {
      if (rec.id !== 'owner' && verifyPasscodeHash(cleanPin, rec.pinSalt, rec.pinHash)) {
        matches.push(rec);
      }
    }
    if (matches.length === 1) {
      const rec = matches[0];
      rec.lastActiveAt = new Date().toISOString();
      this.persistRegistry();
      return { account: rec, token: this.signSessionToken(rec.id, rec.role) };
    }
    return null;
  }

  isInviteRequired(): boolean {
    return process.env.HAVEN_REQUIRE_INVITE === 'true';
  }

  registerTester(params: {
    name: string;
    handle: string;
    passcode: string;
    inviteCode?: string;
  }): { ok: true; account: WorkspaceAccountRecord; token: string } | { ok: false; error: string; status: number } {
    if (this.isInviteRequired() && !this.inviteCodeMatches(params.inviteCode || '')) {
      return { ok: false, error: 'That invite code didn’t match. Double-check and try again.', status: 403 };
    }
    if (this.accounts.size >= 200) {
      return { ok: false, error: 'Haven preview is currently at capacity — please check back soon.', status: 503 };
    }
    const displayName = params.name.trim().slice(0, 40);
    if (!displayName) {
      return { ok: false, error: 'Please enter your name.', status: 400 };
    }
    const handle = normalizeHandle(params.handle || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(handle)) {
      return { ok: false, error: 'Please enter a valid email address.', status: 400 };
    }
    const cleanPass = params.passcode.trim();
    if (cleanPass.length < MIN_PASSCODE_LEN || cleanPass.length > MAX_PASSCODE_LEN) {
      return {
        ok: false,
        error: `Please choose a passcode that is ${MIN_PASSCODE_LEN}–${MAX_PASSCODE_LEN} characters long.`,
        status: 400,
      };
    }
    const ownerEmail = getOwnerEmailAlias();
    const reservedOwnerHandles = new Set(['michael', 'owner', ...(ownerEmail ? [ownerEmail] : [])]);
    if (reservedOwnerHandles.has(handle)) {
      return {
        ok: false,
        error: `An account for “${handle}” already exists — tap Sign in to open your private Haven.`,
        status: 409,
      };
    }
    for (const existing of this.accounts.values()) {
      if (existing.handle === handle) {
        return {
          ok: false,
          error: `An account for “${handle}” already exists — tap Sign in to open your private Haven.`,
          status: 409,
        };
      }
    }

    const id = `ws-${crypto.randomBytes(6).toString('hex')}`;
    const hashed = hashPasscode(cleanPass);
    const now = new Date().toISOString();
    const record: WorkspaceAccountRecord = {
      id,
      handle,
      displayName,
      role: 'tester',
      pinSalt: hashed.salt,
      pinHash: hashed.hash,
      createdAt: now,
      lastActiveAt: now,
    };
    this.accounts.set(id, record);
    this.persistRegistry();

    // Initialize their isolated workspace directory & profile immediately
    const rt = this.getOrCreateRuntime(id);
    rt.profile.update({ userName: displayName });

    return { ok: true, account: record, token: this.signSessionToken(id, 'tester') };
  }

  clearWorkspacePushSubscriptions(workspaceId: string): boolean {
    const rt = this.runtimes.get(workspaceId);
    if (rt) {
      return rt.push.clearAllSubscriptions() > 0;
    }
    if (!this.accounts.has(workspaceId)) return false;
    return clearAllPushSubscriptionsFromDisk(this.getDataDirForWorkspace(workspaceId));
  }

  updateWorkspacePasscode(workspaceId: string, newPasscode: string): boolean {
    const clean = newPasscode.trim();
    if (clean.length < MIN_PASSCODE_LEN || clean.length > MAX_PASSCODE_LEN) return false;
    if (this.resetChallenges.delete(workspaceId)) {
      this.persistResetChallenges();
    }
    if (workspaceId === 'owner') {
      if (!process.env.K_SERVICE && !process.env.HAVEN_DATA_DIR) {
        try {
          saveEnvVarsLocally({ HAVEN_ACCESS_PIN: clean });
        } catch {
          // non-fatal
        }
      }
      this.setOwnerPin(clean);
      this.persistRuntimeSecrets();
      this.clearWorkspacePushSubscriptions(workspaceId);
      return true;
    }
    const rec = this.accounts.get(workspaceId);
    if (!rec) return false;
    const hashed = hashPasscode(clean);
    rec.pinSalt = hashed.salt;
    rec.pinHash = hashed.hash;
    this.persistRegistry();
    this.clearWorkspacePushSubscriptions(workspaceId);
    return true;
  }

  findAccountByHandleOrEmail(rawHandle: string): WorkspaceAccountRecord | null {
    const cleanHandle = normalizeHandle(rawHandle || '');
    if (!cleanHandle) return null;
    const ownerEmail = getOwnerEmailAlias();
    for (const rec of this.accounts.values()) {
      const isOwnerEmailAlias = rec.id === 'owner' && Boolean(ownerEmail) && cleanHandle === ownerEmail;
      if (rec.handle === cleanHandle || isOwnerEmailAlias) {
        return rec;
      }
    }
    return null;
  }

  getAccountResetEmail(rec: WorkspaceAccountRecord): string | null {
    const candidate =
      rec.id === 'owner'
        ? rec.handle.includes('@')
          ? rec.handle
          : getOwnerEmailAlias()
        : rec.handle;
    const clean = (candidate || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) ? clean : null;
  }

  createPasswordResetChallenge(
    workspaceId: string,
    source: 'email' | 'owner'
  ):
    | {
        ok: true;
        code: string;
        expiresAt: number;
        account: WorkspaceAccountRecord;
        email: string | null;
        rollback: () => void;
      }
    | { ok: false; reason: 'not_found' | 'cooldown' | 'rate_limited' } {
    const account = this.accounts.get(workspaceId);
    if (!account) return { ok: false, reason: 'not_found' };

    const now = Date.now();
    // Prune expired challenges
    for (const [wid, rec] of this.resetChallenges.entries()) {
      if (rec.expiresAt <= now) this.resetChallenges.delete(wid);
    }

    if (source === 'email') {
      const history = (this.resetEmailHistory.get(workspaceId) || []).filter((ts) => now - ts < 60 * 60 * 1000);
      const lastTs = history[history.length - 1] || 0;
      if (lastTs && now - lastTs < RESET_EMAIL_COOLDOWN_MS) {
        this.resetEmailHistory.set(workspaceId, history);
        return { ok: false, reason: 'cooldown' };
      }
      if (history.length >= RESET_EMAIL_MAX_PER_HOUR) {
        this.resetEmailHistory.set(workspaceId, history);
        return { ok: false, reason: 'rate_limited' };
      }
      history.push(now);
      this.resetEmailHistory.set(workspaceId, history);
    }

    const previousChallenge = this.resetChallenges.get(workspaceId) || null;
    const code = generateResetCode();
    const normalized = normalizeResetCode(code);
    const hashed = hashPasscode(normalized);
    const expiresAt = now + RESET_CODE_TTL_MS;
    const challenge: PasswordResetChallengeRecord = {
      workspaceId,
      codeSalt: hashed.salt,
      codeHash: hashed.hash,
      createdAt: now,
      expiresAt,
      attempts: 0,
      source,
    };
    this.resetChallenges.set(workspaceId, challenge);
    this.persistResetChallenges();

    const rollback = () => {
      if (this.resetChallenges.get(workspaceId) === challenge) {
        if (previousChallenge && previousChallenge.expiresAt > Date.now()) {
          this.resetChallenges.set(workspaceId, previousChallenge);
        } else {
          this.resetChallenges.delete(workspaceId);
        }
        this.persistResetChallenges();
      }
      if (source === 'email') {
        const cur = this.resetEmailHistory.get(workspaceId) || [];
        const idx = cur.lastIndexOf(now);
        if (idx !== -1) {
          cur.splice(idx, 1);
          if (cur.length === 0) this.resetEmailHistory.delete(workspaceId);
          else this.resetEmailHistory.set(workspaceId, cur);
        }
      }
    };

    return {
      ok: true,
      code,
      expiresAt,
      account,
      email: this.getAccountResetEmail(account),
      rollback,
    };
  }

  consumePasswordResetCode(params: {
    handle: string;
    code: string;
    newPasscode: string;
  }):
    | { ok: true; account: WorkspaceAccountRecord; token: string; priorSockets: WebSocket[] }
    | { ok: false; error: string; status: number; countsAsAuthFailure: boolean } {
    const cleanPasscode = (params.newPasscode || '').trim();
    if (cleanPasscode.length < MIN_PASSCODE_LEN || cleanPasscode.length > MAX_PASSCODE_LEN) {
      return {
        ok: false,
        error: `Passcode must be ${MIN_PASSCODE_LEN}–${MAX_PASSCODE_LEN} characters long.`,
        status: 400,
        countsAsAuthFailure: false,
      };
    }

    const normalizedCode = normalizeResetCode(params.code);
    const account = this.findAccountByHandleOrEmail(params.handle);
    const genericErr = 'That reset code is invalid or expired. Request a new code and try again.';

    if (!normalizedCode || normalizedCode.length < 6 || !account) {
      // Constant-time dummy scrypt work so missing accounts/short codes don't leak via timing
      verifyPasscodeHash(normalizedCode || 'INVALID', DUMMY_RESET_SALT, DUMMY_RESET_HASH);
      return { ok: false, error: genericErr, status: 400, countsAsAuthFailure: true };
    }

    const challenge = this.resetChallenges.get(account.id);
    const now = Date.now();
    if (!challenge || challenge.expiresAt <= now) {
      if (challenge) {
        this.resetChallenges.delete(account.id);
        this.persistResetChallenges();
      }
      verifyPasscodeHash(normalizedCode, DUMMY_RESET_SALT, DUMMY_RESET_HASH);
      return { ok: false, error: genericErr, status: 400, countsAsAuthFailure: true };
    }

    const matched = verifyPasscodeHash(normalizedCode, challenge.codeSalt, challenge.codeHash);
    if (!matched) {
      challenge.attempts += 1;
      if (challenge.attempts >= RESET_CODE_MAX_ATTEMPTS) {
        this.resetChallenges.delete(account.id);
      }
      this.persistResetChallenges();
      return { ok: false, error: genericErr, status: 400, countsAsAuthFailure: true };
    }

    // Consume single-use code atomically before updating passcode
    this.resetChallenges.delete(account.id);
    this.persistResetChallenges();

    const updated = this.updateWorkspacePasscode(account.id, cleanPasscode);
    if (!updated) {
      return { ok: false, error: 'Could not update passcode right now.', status: 500, countsAsAuthFailure: false };
    }

    account.lastActiveAt = new Date().toISOString();
    this.persistRegistry();
    const rt = this.runtimes.get(account.id);
    const priorSockets = rt ? Array.from(rt.sockets) : [];
    const token = this.signSessionToken(account.id, account.role);
    return { ok: true, account, token, priorSockets };
  }

  getDataDirForWorkspace(workspaceId: string): string {
    if (workspaceId === 'owner') return this.rootDir;
    const safeId = workspaceId.replace(/[^a-z0-9_-]/gi, '');
    return path.join(this.workspacesDir, safeId);
  }

  private enforceBrowserConcurrencyLimit(activeWorkspaceId: string) {
    const maxBrowsers = getMaxConcurrentBrowsers();
    const running = Array.from(this.runtimes.values())
      .filter((rt) => rt.id !== activeWorkspaceId && rt.vm.isRunning())
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    while (running.length >= maxBrowsers) {
      const oldest = running.shift();
      if (oldest) {
        void oldest.vm.shred('Freed memory for another active private browser').catch(() => {});
      }
    }
  }

  getOrCreateRuntime(workspaceId: string): WorkspaceRuntime {
    const existing = this.runtimes.get(workspaceId);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }

    const account = this.accounts.get(workspaceId);
    if (!account) {
      throw new Error(`Unknown workspace: ${workspaceId}`);
    }

    const dataDir = this.getDataDirForWorkspace(workspaceId);
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

    const vault = new EncryptedVault(dataDir);
    const memory = new EncryptedMemoryStore(dataDir);
    const brain = new EncryptedBrainStore(dataDir, memory);
    const activity = new EncryptedActivityStore(dataDir, (text) => vault.scrubVaultSecretsOnly(text));
    const profile = new LocalProfileStore(dataDir);
    const connectors = new LocalConnectorsStore(dataDir);
    const push = new PushNotificationService(dataDir);
    const vm = new EphemeralVMManager(vault, workspaceId);
    vm.setIdleTimeout(this.getConfig().autoShredIdleSec);

    const sockets = new Set<WebSocket>();
    const broadcast = (type: string, payload: unknown) => {
      const serialized = JSON.stringify({ type, payload });
      for (const ws of sockets) {
        if (ws.readyState === ws.OPEN) {
          ws.send(serialized);
        }
      }
    };

    const agent = new AgentOrchestrator({
      vault,
      vm,
      memory,
      brain,
      profile,
      connectors,
      push,
      dataDir,
      getConfig: this.getConfig,
    });

    agent.subscribe(({ type, payload }) => {
      if (type === 'message_add' || type === 'message_update') {
        try {
          recordActivityFromChatMessage(activity, payload as ChatMessage);
        } catch {
          // non-fatal
        }
      }
      broadcast(type, payload);
    });
    let lastVmStatus = vm.getState().status;
    vm.onStateChange((state) => {
      if (state.status === 'booting' && lastVmStatus !== 'booting') {
        this.enforceBrowserConcurrencyLimit(workspaceId);
      }
      lastVmStatus = state.status;
      broadcast('vm_state', state);
    });
    vm.onFrame((frame) => broadcast('browser_frame', frame));
    vault.onAudit((entry) => broadcast('audit_entry', entry));
    vault.onChange((entries) => broadcast('vault_update', entries));
    memory.onChange((items) => broadcast('memory_update', items));
    brain.onChange((snap) => broadcast('brain_update', snap));
    activity.onChange((items) => broadcast('activity_update', items));
    profile.onChange((p) => broadcast('profile_update', p));
    connectors.onChange((snap) => broadcast('connectors_update', snap));

    const runtime: WorkspaceRuntime = {
      id: account.id,
      handle: account.handle,
      displayName: account.displayName,
      role: account.role,
      dataDir,
      vault,
      memory,
      brain,
      activity,
      profile,
      connectors,
      push,
      vm,
      agent,
      sockets,
      lastUsedAt: Date.now(),
      broadcast,
    };

    this.runtimes.set(workspaceId, runtime);
    return runtime;
  }

  getAccountSummary(workspaceId: string) {
    const rec = this.accounts.get(workspaceId);
    if (!rec) return null;
    const ownerEmail = getOwnerEmailAlias();
    const displayHandle =
      rec.role === 'owner' && !rec.handle.includes('@') && ownerEmail
        ? ownerEmail
        : rec.handle;
    return {
      id: rec.id,
      handle: displayHandle,
      displayName: rec.displayName,
      role: rec.role,
      createdAt: rec.createdAt,
    };
  }

  listTestersSummary() {
    return Array.from(this.accounts.values()).map((a) => ({
      id: a.id,
      handle: a.handle,
      displayName: a.displayName,
      role: a.role,
      createdAt: a.createdAt,
      lastActiveAt: a.lastActiveAt,
    }));
  }

  async deleteTesterWorkspace(workspaceId: string): Promise<boolean> {
    if (workspaceId === 'owner') return false;
    const rt = this.runtimes.get(workspaceId);
    if (rt) {
      rt.agent.shutdown({ discardPendingWrites: true });
      for (const ws of rt.sockets) {
        try {
          ws.close(4401, 'Workspace removed');
        } catch {
          // ignore
        }
      }
      this.runtimes.delete(workspaceId);
      await rt.vm.wipePersistentProfile().catch(() => {});
      await rt.vm.shutdown().catch(() => {});
    } else {
      const workerCfg = getRemoteWorkerConfigFromEnv();
      if (workerCfg) {
        await new RemoteBrowserWorkerClient(workerCfg).wipeProfile(workspaceId).catch(() => {});
      }
    }
    const existed = this.accounts.delete(workspaceId);
    if (existed) {
      if (this.resetChallenges.delete(workspaceId)) {
        this.persistResetChallenges();
      }
      this.resetEmailHistory.delete(workspaceId);
      this.persistRegistry();
      const dir = this.getDataDirForWorkspace(workspaceId);
      cancelPendingWritesUnder(dir);
      // Best-effort revoke external OAuth & Plaid access tokens before wiping workspace files
      try {
        clearGoogleOAuthTokens(dir);
      } catch {
        // ignore
      }
      try {
        await removeAllPlaidItems(dir).catch(() => {});
      } finally {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
    return existed;
  }

  hasAccount(workspaceId: string): boolean {
    return this.accounts.has(workspaceId);
  }

  /**
   * Defensively removes a browser push subscription endpoint from every OTHER workspace
   * (both in-memory runtimes and unloaded encrypted stores on disk) so signing out or
   * switching accounts on a shared browser/phone can NEVER leak private push notifications across workspaces!
   */
  revokePushEndpointFromOtherWorkspaces(endpoint: string, keepWorkspaceId?: string): number {
    const clean = (endpoint || '').trim();
    if (!clean) return 0;
    let removed = 0;
    for (const id of this.accounts.keys()) {
      if (keepWorkspaceId && id === keepWorkspaceId) continue;
      const rt = this.runtimes.get(id);
      if (rt) {
        if (rt.push.unsubscribe(clean)) removed++;
      } else {
        if (removePushEndpointFromDisk(this.getDataDirForWorkspace(id), clean)) removed++;
      }
    }
    return removed;
  }

  async runProactiveTickAll(): Promise<{ checked: number; triggered: number }> {
    let checked = 0;
    let triggered = 0;
    let sweepsAttempted = 0;
    const MAX_SWEEPS_PER_TICK = 3;
    const ids = Array.from(this.accounts.keys());
    const BATCH_SIZE = 3;

    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      const batch = ids.slice(i, i + BATCH_SIZE);
      await Promise.allSettled(
        batch.map(async (id) => {
          let timer: NodeJS.Timeout | undefined;
          let sweepTimer: NodeJS.Timeout | undefined;
          try {
            const rt = this.getOrCreateRuntime(id);
            const res = await Promise.race([
              rt.agent.checkProactiveNow(),
              new Promise<{ triggered: boolean }>((r) => {
                timer = setTimeout(() => r({ triggered: false }), 22000);
              }),
            ]);
            checked++;
            if (res.triggered) triggered++;
            // Run silent daily Brain Consolidation Sweep only for truly eligible workspaces (capped per tick; never starves later workspaces!)
            if (!res.triggered && sweepsAttempted < MAX_SWEEPS_PER_TICK && rt.agent.isBackgroundBrainSweepEligible()) {
              sweepsAttempted++;
              await Promise.race([
                rt.agent.runBrainConsolidationSweep(),
                new Promise<void>((r) => {
                  sweepTimer = setTimeout(() => r(), 20000);
                }),
              ]);
            }
          } catch {
            // non-fatal
          } finally {
            if (timer) clearTimeout(timer);
            if (sweepTimer) clearTimeout(sweepTimer);
          }
        })
      );
    }
    // Ensure all nudged keys, evaluated emails & proactive messages flush safely to GCS (respecting 1-write/sec!) before HTTP 200
    await flushAllPendingFileWritesAsync();
    return { checked, triggered };
  }

  updateIdleTimeouts(idleSec: number) {
    for (const rt of this.runtimes.values()) {
      rt.vm.setIdleTimeout(idleSec);
    }
  }

  broadcastAll(type: string, payload: unknown) {
    for (const rt of this.runtimes.values()) {
      rt.broadcast(type, payload);
    }
  }

  async shutdownAll() {
    for (const rt of this.runtimes.values()) {
      rt.agent.shutdown();
      await rt.vm.shutdown().catch(() => {});
    }
    flushAllPendingFileWrites();
  }
}
