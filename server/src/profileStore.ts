import fs from 'node:fs';
import path from 'node:path';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { DEFAULT_USER_TIMEZONE, sanitizeTimeZone } from './timeUtils.js';
import type { AvatarStyle, UserLocation, UserProfile } from './types.js';

const SALT = 'haven-profile-salt-v1';

const VALID_STYLES = new Set<AvatarStyle>(['doorway', 'pebble', 'sunbeam', 'sprout', 'owl', 'cloud']);

const DEFAULT_PROFILE: UserProfile = {
  userName: '',
  assistantName: 'Haven',
  avatarStyle: 'doorway',
  textSize: 'normal',
  onboardingCompleted: false,
  timeZone: DEFAULT_USER_TIMEZONE,
  homeLocation: '',
  currentLocation: null,
};

function sanitizeUserLocation(raw: unknown): UserLocation | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const lat = Number(obj.lat);
  const lon = Number(obj.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return null;
  }
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 100) : 'Current location';
  const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString();
  return { lat, lon, label, updatedAt };
}

function encryptJson(data: unknown): string {
  return encryptAesGcmJson(data, SALT);
}

function decryptJson<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, SALT);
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
          timeZone: sanitizeTimeZone(parsed.timeZone),
          homeLocation: typeof parsed.homeLocation === 'string' ? parsed.homeLocation.trim().slice(0, 120) : '',
          currentLocation: sanitizeUserLocation(parsed.currentLocation),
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
      writeFileSafe(this.profileFile, encryptJson(this.profile));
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
    if (typeof patch.timeZone === 'string' && patch.timeZone.trim()) {
      this.profile.timeZone = sanitizeTimeZone(patch.timeZone);
    }
    if (typeof patch.homeLocation === 'string') {
      this.profile.homeLocation = patch.homeLocation.trim().slice(0, 120);
    }
    if (patch.currentLocation === null) {
      this.profile.currentLocation = null;
    } else if (patch.currentLocation !== undefined) {
      const cleanLoc = sanitizeUserLocation(patch.currentLocation);
      if (cleanLoc) this.profile.currentLocation = cleanLoc;
    }
    this.persist();
    return this.get();
  }

  getTimeZone(): string {
    return sanitizeTimeZone(this.profile.timeZone);
  }

  getLocationSummary(): string | null {
    if (this.profile.currentLocation?.label) {
      return this.profile.currentLocation.label;
    }
    if (this.profile.homeLocation?.trim()) {
      return this.profile.homeLocation.trim();
    }
    return null;
  }

  toPromptContext(): string {
    const bits = [`Your assistant name is ${this.profile.assistantName}.`];
    if (this.profile.userName) {
      bits.push(
        `You are texting directly with ${this.profile.userName}. ALWAYS address them directly as "you" and "your" — NEVER refer to them in the third person (never write "${this.profile.userName}'s", "he", "she", or "they" when talking to them).`
      );
    }
    bits.push(`User timezone: ${this.getTimeZone()}.`);
    if (this.profile.currentLocation?.label) {
      bits.push(`User current location: Near ${this.profile.currentLocation.label}.`);
    } else if (this.profile.homeLocation?.trim()) {
      bits.push(`User home area: ${this.profile.homeLocation.trim()}.`);
    }
    return bits.join(' ');
  }
}
