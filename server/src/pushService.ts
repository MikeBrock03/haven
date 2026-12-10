import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';
import type { PushSubscription } from 'web-push';
import { decryptAesGcmJson, encryptAesGcmJson, recordFileWriteNow, writeFileSafe } from './cryptoHelper.js';

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

const PUSH_SUBS_SALT = 'haven-push-subs-salt-v1';
const VAPID_KEYS_SALT = 'haven-vapid-keys-salt-v1';
const MAX_SUBS_PER_WORKSPACE = 15;

const ALLOWED_PUSH_HOST_PATTERNS: RegExp[] = [
  /^fcm\.googleapis\.com$/i,
  /^android\.googleapis\.com$/i,
  /^web\.push\.apple\.com$/i,
  /^[a-z0-9-]+\.push\.apple\.com$/i,
  /^updates\.push\.services\.mozilla\.com$/i,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/i,
  /^[a-z0-9-]+\.notify\.windows\.com$/i,
  /^[a-z0-9-]+\.push\.microsoft\.com$/i,
  /^[a-z0-9-]+\.webpush\.opera\.com$/i,
  /^[a-z0-9-]+\.push\.samsungosp\.com$/i,
];

const BASE64URL_RE = /^[A-Za-z0-9_-]{10,220}={0,2}$/;

/**
 * Strictly validates a W3C Web Push subscription against an allowlist of genuine
 * browser push services so untrusted clients can NEVER trigger SSRF to internal/metadata IPs.
 */
export function validatePushSubscription(
  raw: unknown
): { ok: true; subscription: PushSubscription } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Invalid push subscription payload.' };
  }
  const obj = raw as Record<string, unknown>;
  const endpoint = typeof obj.endpoint === 'string' ? obj.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 1024) {
    return { ok: false, error: 'Invalid push endpoint.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { ok: false, error: 'Push endpoint must be a valid URL.' };
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { ok: false, error: 'Push endpoint must use HTTPS.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'Push endpoint must use standard HTTPS port.' };
  }

  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_PUSH_HOST_PATTERNS.some((re) => re.test(host));
  if (!allowed) {
    return { ok: false, error: 'Unsupported push notification provider host.' };
  }

  const keys = obj.keys as Record<string, unknown> | undefined;
  const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys?.auth === 'string' ? keys.auth.trim() : '';
  if (!BASE64URL_RE.test(p256dh) || !BASE64URL_RE.test(auth)) {
    return { ok: false, error: 'Invalid push subscription encryption keys.' };
  }

  return {
    ok: true,
    subscription: {
      endpoint: parsed.toString(),
      keys: { p256dh, auth },
    },
  };
}

function getVapidFilePaths(): { encFile: string; legacyPlainFile: string } {
  const root = path.resolve(process.env.HAVEN_DATA_DIR || process.cwd());
  return {
    encFile: path.join(root, '.haven-vapid.enc'),
    legacyPlainFile: path.join(root, '.haven-vapid.json'),
  };
}

/**
 * Scrubs a browser push endpoint from an unloaded workspace's encrypted subscription store on disk
 * so signing into another workspace on the same browser/device can NEVER leave stale cross-workspace pushes behind.
 */
export function removePushEndpointFromDisk(dataDir: string, endpoint: string): boolean {
  const cleanEndpoint = (endpoint || '').trim();
  if (!cleanEndpoint) return false;
  const subsFile = path.resolve(dataDir, '.haven-push-subs.enc');
  if (!fs.existsSync(subsFile)) return false;
  try {
    const rawList = decryptAesGcmJson<PushSubscription[]>(fs.readFileSync(subsFile, 'utf8'), PUSH_SUBS_SALT);
    if (!Array.isArray(rawList)) return false;
    const filtered = rawList.filter((s) => s?.endpoint !== cleanEndpoint);
    if (filtered.length === rawList.length) return false;
    writeFileSafe(subsFile, encryptAesGcmJson(filtered, PUSH_SUBS_SALT));
    return true;
  } catch {
    return false;
  }
}

export function clearAllPushSubscriptionsFromDisk(dataDir: string): boolean {
  const subsFile = path.resolve(dataDir, '.haven-push-subs.enc');
  const legacyFile = path.resolve(dataDir, '.haven-push-subs.json');
  let changed = false;
  if (fs.existsSync(subsFile)) {
    try {
      const rawList = decryptAesGcmJson<PushSubscription[]>(fs.readFileSync(subsFile, 'utf8'), PUSH_SUBS_SALT);
      if (Array.isArray(rawList) && rawList.length > 0) {
        writeFileSafe(subsFile, encryptAesGcmJson([], PUSH_SUBS_SALT));
        changed = true;
      }
    } catch {
      try {
        writeFileSafe(subsFile, encryptAesGcmJson([], PUSH_SUBS_SALT));
        changed = true;
      } catch {
        // non-fatal
      }
    }
  }
  if (fs.existsSync(legacyFile)) {
    try {
      fs.unlinkSync(legacyFile);
      changed = true;
    } catch {
      // non-fatal
    }
  }
  return changed;
}

export class PushNotificationService {
  private readonly subsFile: string;
  private readonly legacyPlainSubsFile: string;
  private keys: VapidKeys;
  private subscriptions: PushSubscription[] = [];

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.subsFile = path.resolve(dataDir, '.haven-push-subs.enc');
    this.legacyPlainSubsFile = path.resolve(dataDir, '.haven-push-subs.json');
    this.keys = this.loadOrCreateKeys();
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:brockman.michael2003@gmail.com',
      this.keys.publicKey,
      this.keys.privateKey
    );
    this.loadSubscriptions();
  }

  private loadOrCreateKeys(): VapidKeys {
    const { encFile, legacyPlainFile } = getVapidFilePaths();
    fs.mkdirSync(path.dirname(encFile), { recursive: true, mode: 0o700 });

    // 1. Prefer encrypted VAPID key store (.haven-vapid.enc)
    try {
      if (fs.existsSync(encFile)) {
        const parsed = decryptAesGcmJson<VapidKeys>(fs.readFileSync(encFile, 'utf8'), VAPID_KEYS_SALT);
        if (parsed?.publicKey && parsed?.privateKey) {
          // Clean up any leftover legacy plaintext file only because encrypted file is verified readable
          if (fs.existsSync(legacyPlainFile)) {
            try {
              fs.unlinkSync(legacyPlainFile);
            } catch {
              // non-fatal
            }
          }
          return parsed;
        }
      }
    } catch {
      // fall through to legacy migration or fresh generation
    }

    // 2. Transparent one-time migration from legacy plaintext .haven-vapid.json -> .haven-vapid.enc
    let migrated: VapidKeys | null = null;
    try {
      if (fs.existsSync(legacyPlainFile)) {
        const parsed = JSON.parse(fs.readFileSync(legacyPlainFile, 'utf8')) as VapidKeys;
        if (parsed?.publicKey && parsed?.privateKey) {
          migrated = { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
        }
      }
    } catch {
      // regenerate below
    }

    const active = migrated || webpush.generateVAPIDKeys();
    let persisted = false;
    try {
      fs.writeFileSync(encFile, encryptAesGcmJson(active, VAPID_KEYS_SALT), { mode: 0o600 });
      recordFileWriteNow(encFile);
      persisted = fs.existsSync(encFile);
    } catch (err) {
      console.error('[Push] Failed to persist encrypted VAPID keys:', err);
    }

    if (persisted && fs.existsSync(legacyPlainFile)) {
      try {
        fs.unlinkSync(legacyPlainFile);
      } catch {
        // non-fatal
      }
    }
    return active;
  }

  private loadSubscriptions() {
    let rawList: unknown[] = [];
    const hadLegacyPlain = fs.existsSync(this.legacyPlainSubsFile);
    const hadEncrypted = fs.existsSync(this.subsFile);
    try {
      if (hadEncrypted) {
        rawList = decryptAesGcmJson<unknown[]>(fs.readFileSync(this.subsFile, 'utf8'), PUSH_SUBS_SALT);
      } else if (hadLegacyPlain) {
        // Transparent one-time migration from legacy plaintext file -> encrypted store
        rawList = JSON.parse(fs.readFileSync(this.legacyPlainSubsFile, 'utf8')) as unknown[];
      }
    } catch {
      rawList = [];
    }

    const clean: PushSubscription[] = [];
    for (const item of Array.isArray(rawList) ? rawList : []) {
      const checked = validatePushSubscription(item);
      if (checked.ok && !clean.some((s) => s.endpoint === checked.subscription.endpoint)) {
        clean.push(checked.subscription);
      }
    }
    this.subscriptions = clean.slice(-MAX_SUBS_PER_WORKSPACE);

    if (hadLegacyPlain) {
      // Write synchronously during migration and ONLY unlink plaintext if encrypted store is verified on disk!
      const saved = hadEncrypted ? true : this.persistSubscriptions(true);
      if (saved && fs.existsSync(this.subsFile)) {
        try {
          fs.unlinkSync(this.legacyPlainSubsFile);
        } catch {
          // non-fatal
        }
      }
    }
  }

  private persistSubscriptions(syncImmediate = false): boolean {
    try {
      const payload = encryptAesGcmJson(this.subscriptions, PUSH_SUBS_SALT);
      if (syncImmediate) {
        fs.writeFileSync(this.subsFile, payload, { mode: 0o600 });
        recordFileWriteNow(this.subsFile);
      } else {
        writeFileSafe(this.subsFile, payload);
      }
      return true;
    } catch (err) {
      console.error('[Push] Failed to save subscriptions:', err);
      return false;
    }
  }

  getPublicKey(): string {
    return this.keys.publicKey;
  }

  getSubscriptionCount(): number {
    return this.subscriptions.length;
  }

  subscribe(rawSub: unknown): { ok: true; endpoint: string } | { ok: false; error: string } {
    const checked = validatePushSubscription(rawSub);
    if (!checked.ok) return checked;

    const sub = checked.subscription;
    const idx = this.subscriptions.findIndex((s) => s.endpoint === sub.endpoint);
    if (idx >= 0) {
      // Update encryption keys cleanly if browser rotated keys for the same endpoint
      this.subscriptions[idx] = sub;
    } else {
      this.subscriptions.push(sub);
      if (this.subscriptions.length > MAX_SUBS_PER_WORKSPACE) {
        this.subscriptions = this.subscriptions.slice(-MAX_SUBS_PER_WORKSPACE);
      }
    }
    this.persistSubscriptions();
    return { ok: true, endpoint: sub.endpoint };
  }

  unsubscribe(endpoint: string): boolean {
    const clean = (endpoint || '').trim();
    if (!clean) return false;
    const before = this.subscriptions.length;
    this.subscriptions = this.subscriptions.filter((s) => s.endpoint !== clean);
    if (this.subscriptions.length === before) return false;
    this.persistSubscriptions();
    return true;
  }

  clearAllSubscriptions(): number {
    const count = this.subscriptions.length;
    if (count === 0) return 0;
    this.subscriptions = [];
    this.persistSubscriptions();
    return count;
  }

  async sendAll(payload: { title: string; body: string; tag?: string; url?: string }): Promise<number> {
    if (!this.subscriptions.length) return 0;
    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      tag: payload.tag || 'haven-dm',
      url: payload.url || '/',
    });

    let delivered = 0;
    const stale: string[] = [];

    await Promise.all(
      this.subscriptions.map(async (sub) => {
        // Re-validate defensively before sending outbound HTTP request
        const checked = validatePushSubscription(sub);
        if (!checked.ok) {
          stale.push(sub.endpoint);
          return;
        }
        try {
          await webpush.sendNotification(checked.subscription, body);
          delivered++;
        } catch (err: unknown) {
          const status = (err as { statusCode?: number })?.statusCode;
          // Prune permanently gone (404/410) or VAPID-mismatched (401/403) subscriptions
          if (status === 404 || status === 410 || status === 401 || status === 403) {
            stale.push(sub.endpoint);
          }
        }
      })
    );

    if (stale.length) {
      this.subscriptions = this.subscriptions.filter((s) => !stale.includes(s.endpoint));
      this.persistSubscriptions();
    }
    return delivered;
  }
}
