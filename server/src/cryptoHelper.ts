import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LEGACY_LOCAL_PASSPHRASE = 'haven-user-device-key-local';
const keyCache = new Map<string, Buffer>();
const lastWriteAt = new Map<string, number>();
const writeVersion = new Map<string, number>();
const pendingWrites = new Map<string, { content: string; version: number; timer: NodeJS.Timeout }>();
const inFlightFlushes = new Map<string, Promise<void>>();
const GCS_COALESCE_MS = 1250;

function bumpWriteVersion(absPath: string): number {
  const next = (writeVersion.get(absPath) || 0) + 1;
  writeVersion.set(absPath, next);
  return next;
}

/**
 * Records an out-of-band direct fs.writeFileSync (e.g. during backup restore or one-time migration)
 * so subsequent GCS-coalesced writes respect the 1-write/sec window and stale in-flight flushes abort.
 */
export function recordFileWriteNow(filePath: string): void {
  const abs = path.resolve(filePath);
  bumpWriteVersion(abs);
  lastWriteAt.set(abs, Date.now());
}

/**
 * Writes an encrypted store file cleanly while respecting GCS FUSE's 1-write/sec per-object rate limit
 * on Cloud Run (leading-edge immediate write when idle, trailing-edge coalesce during rapid bursts).
 */
export function writeFileSafe(filePath: string, content: string): void {
  const abs = path.resolve(filePath);
  const ver = bumpWriteVersion(abs);

  if (!process.env.K_SERVICE) {
    fs.writeFileSync(abs, content, { mode: 0o600 });
    return;
  }

  const now = Date.now();
  const existing = pendingWrites.get(abs);
  if (existing) {
    existing.content = content;
    existing.version = ver;
    return;
  }

  const prevAt = lastWriteAt.get(abs) || 0;
  const waitMs = prevAt + GCS_COALESCE_MS - now;
  if (waitMs <= 0 && !inFlightFlushes.has(abs)) {
    lastWriteAt.set(abs, now);
    fs.writeFileSync(abs, content, { mode: 0o600 });
    return;
  }

  const delayMs = Math.max(waitMs, 50);
  const entry = {
    content,
    version: ver,
    timer: setTimeout(() => {
      pendingWrites.delete(abs);
      if ((writeVersion.get(abs) || 0) !== entry.version) return;
      lastWriteAt.set(abs, Date.now());
      try {
        fs.writeFileSync(abs, entry.content, { mode: 0o600 });
      } catch (err) {
        console.error('[Storage] Deferred write failed for', path.basename(abs), err);
      }
    }, delayMs),
  };
  pendingWrites.set(abs, entry);
}

export function cancelPendingWritesUnder(dirPath: string): void {
  const prefix = path.resolve(dirPath) + path.sep;
  const affected = new Set<string>();
  for (const filePath of pendingWrites.keys()) {
    if (filePath.startsWith(prefix)) affected.add(filePath);
  }
  for (const filePath of inFlightFlushes.keys()) {
    if (filePath.startsWith(prefix)) affected.add(filePath);
  }
  for (const filePath of lastWriteAt.keys()) {
    if (filePath.startsWith(prefix)) affected.add(filePath);
  }
  for (const filePath of affected) {
    const entry = pendingWrites.get(filePath);
    if (entry) {
      clearTimeout(entry.timer);
      pendingWrites.delete(filePath);
    }
    // Bump version so any sleeping flushAllPendingFileWritesAsync aborts cleanly on wakeup!
    bumpWriteVersion(filePath);
    lastWriteAt.delete(filePath);
  }
}

export function flushAllPendingFileWrites(): void {
  for (const [filePath, entry] of pendingWrites.entries()) {
    clearTimeout(entry.timer);
    pendingWrites.delete(filePath);
    if ((writeVersion.get(filePath) || 0) !== entry.version) continue;
    try {
      lastWriteAt.set(filePath, Date.now());
      fs.writeFileSync(filePath, entry.content, { mode: 0o600 });
    } catch (err) {
      console.error('[Storage] Shutdown flush failed for', path.basename(filePath), err);
    }
  }
}

/**
 * Cloud-Run-safe async flush that respects GCS FUSE's 1-write/sec per-object limit,
 * drains both in-flight and mid-wait writes, aborts stale versions cleanly if superseded or cancelled,
 * and retries once on transient EIO/429 errors so nudgedKeys & proactive messages never drop!
 */
export async function flushAllPendingFileWritesAsync(): Promise<void> {
  for (let pass = 0; pass < 12; pass++) {
    if (inFlightFlushes.size > 0) {
      await Promise.allSettled(Array.from(inFlightFlushes.values()));
    }

    const snapshot = Array.from(pendingWrites.entries());
    if (!snapshot.length) {
      if (inFlightFlushes.size === 0) return;
      continue;
    }

    await Promise.all(
      snapshot.map(async ([filePath, entry]) => {
        clearTimeout(entry.timer);
        pendingWrites.delete(filePath);
        const targetVer = entry.version;
        const contentToWrite = entry.content;

        const run = (async () => {
          for (let attempt = 0; attempt < 2; attempt++) {
            // Abort immediately if a newer write or cancelPendingWritesUnder superseded this snapshot
            if ((writeVersion.get(filePath) || 0) !== targetVer) return;

            if (process.env.K_SERVICE) {
              const prevAt = lastWriteAt.get(filePath) || 0;
              const waitMs = prevAt + GCS_COALESCE_MS - Date.now();
              if (waitMs > 0) {
                await new Promise((r) => setTimeout(r, waitMs));
              }
              // Re-check after awaiting: never overwrite newer data or a restored backup!
              if ((writeVersion.get(filePath) || 0) !== targetVer) return;
            }

            try {
              lastWriteAt.set(filePath, Date.now());
              fs.writeFileSync(filePath, contentToWrite, { mode: 0o600 });
              return;
            } catch (err) {
              if (attempt === 0 && process.env.K_SERVICE) {
                await new Promise((r) => setTimeout(r, GCS_COALESCE_MS));
                continue;
              }
              console.error('[Storage] Async flush failed for', path.basename(filePath), err);
            }
          }
        })();

        inFlightFlushes.set(filePath, run);
        try {
          await run;
        } finally {
          if (inFlightFlushes.get(filePath) === run) {
            inFlightFlushes.delete(filePath);
          }
        }
      })
    );
  }
}

export function getActiveVaultPassphrase(): string {
  const configured = (process.env.HAVEN_VAULT_PASSPHRASE || '').trim();
  if (configured.length >= 16) return configured;
  if (process.env.K_SERVICE) {
    throw new Error(
      'HAVEN_VAULT_PASSPHRASE (>= 16 chars) is required when running on Cloud Run to protect encrypted workspace data.'
    );
  }
  return LEGACY_LOCAL_PASSPHRASE;
}

function deriveKey(passphrase: string, salt: string): Buffer {
  const cacheKey = `${salt}::${passphrase}`;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;
  const derived = crypto.scryptSync(passphrase, salt, 32);
  keyCache.set(cacheKey, derived);
  return derived;
}

export interface EncryptedBlob {
  alg: 'AES-256-GCM';
  iv: string;
  tag: string;
  ciphertext: string;
}

export function encryptAesGcmJson(data: unknown, salt: string): string {
  const key = deriveKey(getActiveVaultPassphrase(), salt);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const payload: EncryptedBlob = {
    alg: 'AES-256-GCM',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
  return JSON.stringify(payload, null, 2);
}

function tryDecryptWithKey(payload: EncryptedBlob, key: Buffer): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

/**
 * Decrypts AES-256-GCM JSON using the configured HAVEN_VAULT_PASSPHRASE.
 * Transparently falls back once to the legacy local-device passphrase for migrated files
 * so existing local workspaces upgrade seamlessly on next write without data loss.
 */
export function decryptAesGcmJson<T>(raw: string, salt: string): T {
  const payload = JSON.parse(raw) as EncryptedBlob;
  const primaryPass = getActiveVaultPassphrase();
  try {
    return JSON.parse(tryDecryptWithKey(payload, deriveKey(primaryPass, salt))) as T;
  } catch (primaryErr) {
    if (primaryPass !== LEGACY_LOCAL_PASSPHRASE) {
      return JSON.parse(tryDecryptWithKey(payload, deriveKey(LEGACY_LOCAL_PASSPHRASE, salt))) as T;
    }
    throw primaryErr;
  }
}
