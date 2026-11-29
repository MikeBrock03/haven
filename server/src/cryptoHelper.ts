import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LEGACY_LOCAL_PASSPHRASE = 'haven-user-device-key-local';
const keyCache = new Map<string, Buffer>();
const lastWriteAt = new Map<string, number>();
const pendingWrites = new Map<string, { content: string; timer: NodeJS.Timeout }>();
const GCS_COALESCE_MS = 1250;

/**
 * Writes an encrypted store file cleanly while respecting GCS FUSE's 1-write/sec per-object rate limit
 * on Cloud Run (leading-edge immediate write when idle, trailing-edge coalesce during rapid bursts).
 */
export function writeFileSafe(filePath: string, content: string): void {
  const abs = path.resolve(filePath);
  if (!process.env.K_SERVICE) {
    fs.writeFileSync(abs, content, { mode: 0o600 });
    return;
  }
  const now = Date.now();
  const existing = pendingWrites.get(abs);
  if (existing) {
    existing.content = content;
    return;
  }
  const prevAt = lastWriteAt.get(abs) || 0;
  const waitMs = prevAt + GCS_COALESCE_MS - now;
  if (waitMs <= 0) {
    lastWriteAt.set(abs, now);
    fs.writeFileSync(abs, content, { mode: 0o600 });
    return;
  }
  const entry = {
    content,
    timer: setTimeout(() => {
      pendingWrites.delete(abs);
      lastWriteAt.set(abs, Date.now());
      try {
        fs.writeFileSync(abs, entry.content, { mode: 0o600 });
      } catch (err) {
        console.error('[Storage] Deferred write failed for', path.basename(abs), err);
      }
    }, waitMs),
  };
  pendingWrites.set(abs, entry);
}

export function cancelPendingWritesUnder(dirPath: string): void {
  const prefix = path.resolve(dirPath) + path.sep;
  for (const [filePath, entry] of pendingWrites.entries()) {
    if (filePath.startsWith(prefix)) {
      clearTimeout(entry.timer);
      pendingWrites.delete(filePath);
      lastWriteAt.delete(filePath);
    }
  }
}

export function flushAllPendingFileWrites(): void {
  for (const [filePath, entry] of pendingWrites.entries()) {
    clearTimeout(entry.timer);
    pendingWrites.delete(filePath);
    try {
      fs.writeFileSync(filePath, entry.content, { mode: 0o600 });
    } catch (err) {
      console.error('[Storage] Shutdown flush failed for', path.basename(filePath), err);
    }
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
