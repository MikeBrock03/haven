import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AvatarStyle, UserProfile } from './types.js';

const SALT = 'haven-profile-salt-v1';
const PASSPHRASE = process.env.HAVEN_VAULT_PASSPHRASE || 'haven-user-device-key-local';

const VALID_STYLES = new Set<AvatarStyle>(['doorway', 'pebble', 'sunbeam', 'sprout', 'owl', 'cloud']);

const DEFAULT_PROFILE: UserProfile = {
  userName: '',
  assistantName: 'Haven',
  avatarStyle: 'doorway',
  textSize: 'normal',
  onboardingCompleted: false,
};

function deriveKey(): Buffer {
  return crypto.scryptSync(PASSPHRASE, SALT, 32);
}

function encryptJson(data: unknown): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(data), 'utf8')), cipher.final()]);
  return JSON.stringify({
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: encrypted.toString('base64'),
  });
}

function decryptJson<T>(raw: string): T {
  const p = JSON.parse(raw) as { iv: string; tag: string; ciphertext: string };
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(), Buffer.from(p.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(p.tag, 'base64'));
  return JSON.parse(
    Buffer.concat([decipher.update(Buffer.from(p.ciphertext, 'base64')), decipher.final()]).toString('utf8')
  ) as T;
}

export class LocalProfileStore {
  private readonly profileFile: string;
  private profile: UserProfile = { ...DEFAULT_PROFILE };
  private listeners = new Set<(p: UserProfile) => void>();

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.profileFile = path.resolve(dataDir, '.haven-profile.enc');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.profileFile)) {
        const parsed = decryptJson<Partial<UserProfile>>(fs.readFileSync(this.profileFile, 'utf8'));
        this.profile = {
          userName: typeof parsed.userName === 'string' ? parsed.userName.trim().slice(0, 40) : '',
          assistantName:
            typeof parsed.assistantName === 'string' && parsed.assistantName.trim()
              ? parsed.assistantName.trim().slice(0, 32)
              : 'Haven',
          avatarStyle:
            parsed.avatarStyle && VALID_STYLES.has(parsed.avatarStyle) ? parsed.avatarStyle : 'doorway',
          textSize: parsed.textSize === 'large' ? 'large' : 'normal',
          onboardingCompleted: Boolean(parsed.onboardingCompleted),
        };
        return;
      }
    } catch {
      // Fresh fallback
    }
    this.profile = { ...DEFAULT_PROFILE };
  }

  private persist() {
    try {
      fs.writeFileSync(this.profileFile, encryptJson(this.profile), { mode: 0o600 });
    } catch (err) {
      console.error('[Profile] Failed to write profile:', err);
    }
    const snap = this.get();
    for (const fn of this.listeners) fn(snap);
  }

  onChange(fn: (p: UserProfile) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(): UserProfile {
    return { ...this.profile };
  }

  reloadFromDisk(): UserProfile {
    this.load();
    const snap = this.get();
    for (const fn of this.listeners) fn(snap);
    return snap;
  }

  update(patch: Partial<UserProfile>): UserProfile {
    if (typeof patch.userName === 'string') {
      this.profile.userName = patch.userName.trim().slice(0, 40);
    }
    if (typeof patch.assistantName === 'string' && patch.assistantName.trim()) {
      this.profile.assistantName = patch.assistantName.trim().slice(0, 32);
    }
    if (patch.avatarStyle && VALID_STYLES.has(patch.avatarStyle)) {
      this.profile.avatarStyle = patch.avatarStyle;
    }
    if (patch.textSize === 'normal' || patch.textSize === 'large') {
      this.profile.textSize = patch.textSize;
    }
    if (typeof patch.onboardingCompleted === 'boolean') {
      this.profile.onboardingCompleted = patch.onboardingCompleted;
    }
    this.persist();
    return this.get();
  }

  toPromptContext(): string {
    const bits = [`Your assistant name is ${this.profile.assistantName}.`];
    if (this.profile.userName) {
      bits.push(
        `You are texting directly with ${this.profile.userName}. ALWAYS address them directly as "you" and "your" — NEVER refer to them in the third person (never write "${this.profile.userName}'s", "he", "she", or "they" when talking to them).`
      );
    }
    return bits.join(' ');
  }
}
