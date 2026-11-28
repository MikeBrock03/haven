import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import type {
  PrivacyAuditEntry,
  StoredSiteCookie,
  StoredSiteOrigin,
  VaultEntryMeta,
  VaultEntrySecret,
} from './types.js';

const LOCAL_SALT = 'haven-local-prototype-salt-v2';
const LOCAL_PASSPHRASE = process.env.HAVEN_VAULT_PASSPHRASE || 'haven-user-device-key-local';

export function normalizeBaseDomain(domainOrUrl: string): string {
  const clean = domainOrUrl.trim().toLowerCase();
  let host = clean;
  try {
    if (clean.includes('://')) host = new URL(clean).hostname.toLowerCase();
    else host = clean.split('/')[0];
  } catch {
    host = clean.split('/')[0];
  }
  host = host.replace(/^www\./, '');
  const parts = host.split('.').filter(Boolean);
  if (parts.length >= 2) {
    return parts.slice(-2).join('.');
  }
  return host;
}

function deriveKey(): Buffer {
  return crypto.scryptSync(LOCAL_PASSPHRASE, LOCAL_SALT, 32);
}

function encryptJson(data: unknown): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    alg: 'AES-256-GCM',
    kdf: 'scrypt',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  });
}

function decryptJson<T>(raw: string): T {
  const payload = JSON.parse(raw) as { iv: string; tag: string; ciphertext: string };
  const key = deriveKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}

function maskValue(key: string, val: string): string {
  const lower = key.toLowerCase();
  if (lower.includes('password') || lower.includes('cvv') || lower.includes('pin')) {
    return '••••••••';
  }
  if (lower.includes('card')) {
    const digits = val.replace(/\D/g, '');
    return digits.length >= 4 ? `•••• •••• •••• ${digits.slice(-4)}` : '••••';
  }
  if (lower.includes('email') && val.includes('@')) {
    const [u, d] = val.split('@');
    return `${u.slice(0, 2)}•••@${d}`;
  }
  if (val.length <= 3) return '•••';
  return `${val.slice(0, 2)}${'•'.repeat(Math.min(6, val.length - 3))}${val.slice(-1)}`;
}

const DEFAULT_SECRETS: VaultEntrySecret[] = [];

export class EncryptedVault {
  private readonly vaultFile: string;
  private readonly sessionsFile: string;
  private entries: VaultEntrySecret[] = [];
  private siteSessions: Record<
    string,
    { updatedAt: string; cookies: StoredSiteCookie[]; origins?: StoredSiteOrigin[] }
  > = {};
  private auditLog: PrivacyAuditEntry[] = [];
  private listeners: Set<(entry: PrivacyAuditEntry) => void> = new Set();
  private changeListeners: Set<(entries: VaultEntryMeta[]) => void> = new Set();

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.vaultFile = path.resolve(dataDir, '.haven-vault.enc');
    this.sessionsFile = path.resolve(dataDir, '.haven-sessions.enc');
    this.load();
    this.loadSessions();
  }

  private load() {
    try {
      if (fs.existsSync(this.vaultFile)) {
        const raw = fs.readFileSync(this.vaultFile, 'utf8');
        const loaded = decryptJson<VaultEntrySecret[]>(raw);
        // Strip old hardcoded Alex Morgan SFO sample entry while preserving all real user logins
        const cleaned = loaded.filter(
          (e) => !(e.id === 'vault-sfo' && e.fields?.email === 'alex.morgan@private.example')
        );
        this.entries = cleaned;
        if (cleaned.length !== loaded.length) {
          this.persist();
        }
        return;
      }
    } catch {
      // Fresh key / version fallback
    }
    this.entries = structuredClone(DEFAULT_SECRETS);
    this.persist();
  }

  reloadFromDisk(): VaultEntryMeta[] {
    this.load();
    this.loadSessions();
    this.emitChange();
    return this.listMasked();
  }

  private loadSessions() {
    try {
      if (fs.existsSync(this.sessionsFile)) {
        const raw = fs.readFileSync(this.sessionsFile, 'utf8');
        this.siteSessions = decryptJson<
          Record<string, { updatedAt: string; cookies: StoredSiteCookie[]; origins?: StoredSiteOrigin[] }>
        >(raw);
      }
    } catch {
      this.siteSessions = {};
    }
  }

  private persist() {
    try {
      fs.writeFileSync(this.vaultFile, encryptJson(this.entries), { mode: 0o600 });
    } catch (err) {
      console.error('[Vault] Failed to write encrypted vault file:', err);
    }
    this.emitChange();
  }

  private persistSessions() {
    try {
      fs.writeFileSync(this.sessionsFile, encryptJson(this.siteSessions), { mode: 0o600 });
    } catch (err) {
      console.error('[Vault] Failed to write encrypted sessions file:', err);
    }
    this.emitChange();
  }

  onChange(listener: (entries: VaultEntryMeta[]) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private emitChange() {
    const masked = this.listMasked();
    for (const l of this.changeListeners) l(masked);
  }

  onAudit(listener: (entry: PrivacyAuditEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  recordAudit(entry: Omit<PrivacyAuditEntry, 'id' | 'timestamp'>): PrivacyAuditEntry {
    const full: PrivacyAuditEntry = {
      id: uuid(),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.auditLog.unshift(full);
    if (this.auditLog.length > 120) this.auditLog.pop();
    for (const l of this.listeners) l(full);
    return full;
  }

  getAuditLog(): PrivacyAuditEntry[] {
    return this.auditLog;
  }

  listMasked(): VaultEntryMeta[] {
    return this.entries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      vaultRef: entry.vaultRef,
      pinnedDomains: entry.pinnedDomains,
      hasSavedSession: entry.pinnedDomains.some((d) => this.hasSiteSession(d)),
      updatedAt: entry.updatedAt,
      fields: Object.fromEntries(
        Object.entries(entry.fields).map(([k, v]) => [k, maskValue(k, v)])
      ),
    }));
  }

  findByDomain(domainOrUrl: string): VaultEntrySecret | null {
    const base = normalizeBaseDomain(domainOrUrl);
    if (!base) return null;
    return (
      this.entries.find((e) =>
        e.pinnedDomains.some((d) => {
          const pb = normalizeBaseDomain(d);
          return pb === base || d === domainOrUrl.toLowerCase();
        })
      ) || null
    );
  }

  getMaskedUsername(entry: VaultEntrySecret): string {
    const raw = entry.fields.username || entry.fields.email || entry.fields.userId || '';
    if (!raw) return 'Saved account';
    return maskValue(raw.includes('@') ? 'email' : 'username', raw);
  }

  upsertSiteLogin(input: {
    siteName: string;
    domain: string;
    username: string;
    password: string;
  }): { meta: VaultEntryMeta; vaultRef: string } {
    const baseDomain = normalizeBaseDomain(input.domain);
    const fullDomain = input.domain.trim().toLowerCase().replace(/^www\./, '');
    const pinnedDomains = Array.from(new Set([baseDomain, fullDomain].filter(Boolean)));
    const existing = this.findByDomain(baseDomain);
    const slug = baseDomain.replace(/[^a-z0-9]+/g, '_');
    const vaultRef = existing?.vaultRef || `vault://login_${slug}`;

    const meta = this.upsertEntry({
      id: existing?.id,
      label: `${input.siteName} Login`,
      vaultRef,
      pinnedDomains,
      fields: {
        ...(existing?.fields || {}),
        username: input.username.trim(),
        password: input.password,
      },
    });
    return { meta, vaultRef };
  }

  saveSiteSession(domainOrUrl: string, cookies: StoredSiteCookie[], origins: StoredSiteOrigin[] = []) {
    const base = normalizeBaseDomain(domainOrUrl);
    if (!base || !cookies.length) return;
    const filtered = cookies.filter((c) => {
      const cd = c.domain.replace(/^\./, '').toLowerCase();
      return cd === base || cd.endsWith(`.${base}`);
    });
    if (!filtered.length) return;
    const filteredOrigins = origins.filter((o) => {
      try {
        const host = new URL(o.origin).hostname.toLowerCase();
        return host === base || host.endsWith(`.${base}`);
      } catch {
        return false;
      }
    });
    this.siteSessions[base] = {
      updatedAt: new Date().toISOString(),
      cookies: filtered,
      ...(filteredOrigins.length ? { origins: filteredOrigins } : {}),
    };
    this.persistSessions();
    this.recordAudit({
      category: 'vault_inject',
      summary: `Saved encrypted sign-in session for ${base}`,
      detail: `${filtered.length} domain-scoped cookies locked with AES-256-GCM on your device`,
    });
  }

  loadSiteSession(domainOrUrl: string): StoredSiteCookie[] {
    const base = normalizeBaseDomain(domainOrUrl);
    return this.siteSessions[base]?.cookies || [];
  }

  loadSiteOrigins(domainOrUrl: string): StoredSiteOrigin[] {
    const base = normalizeBaseDomain(domainOrUrl);
    return this.siteSessions[base]?.origins || [];
  }

  hasSiteSession(domainOrUrl: string): boolean {
    const base = normalizeBaseDomain(domainOrUrl);
    return Boolean(this.siteSessions[base]?.cookies?.length);
  }

  clearSiteSession(domainOrUrl: string) {
    const base = normalizeBaseDomain(domainOrUrl);
    if (this.siteSessions[base]) {
      delete this.siteSessions[base];
      this.persistSessions();
      this.recordAudit({
        category: 'vm_lifecycle',
        summary: `Cleared saved sign-in session for ${base}`,
        detail: 'Encrypted site cookies removed from device',
      });
    }
  }

  getPromptManifest(): string {
    if (!this.entries.length) return '(no saved vault entries)';
    return this.entries
      .map(
        (e) =>
          `- ${e.vaultRef} (${e.label}) | pinned domains: ${e.pinnedDomains.join(', ')} | fields: ${Object.keys(e.fields).join(', ')}`
      )
      .join('\n');
  }

  upsertEntry(input: {
    id?: string;
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  }): VaultEntryMeta {
    const existingIdx = input.id ? this.entries.findIndex((e) => e.id === input.id) : -1;
    const normalizedRef = input.vaultRef.startsWith('vault://')
      ? input.vaultRef
      : `vault://${input.vaultRef.toLowerCase().replace(/[^a-z0-9_]+/g, '_')}`;

    const entry: VaultEntrySecret = {
      id: existingIdx >= 0 ? this.entries[existingIdx].id : `vault-${uuid().slice(0, 8)}`,
      label: input.label,
      vaultRef: normalizedRef,
      pinnedDomains: input.pinnedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean),
      fields: input.fields,
      updatedAt: new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      this.entries[existingIdx] = entry;
    } else {
      this.entries.push(entry);
    }
    this.persist();

    this.recordAudit({
      category: 'vault_inject',
      summary: `Saved encrypted vault item (${entry.label})`,
      detail: `Encrypted with AES-256-GCM · Pinned to ${entry.pinnedDomains.join(', ')}`,
    });

    return this.listMasked().find((m) => m.id === entry.id)!;
  }

  deleteEntry(id: string): boolean {
    const target = this.entries.find((e) => e.id === id);
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length !== before) {
      if (target) {
        for (const d of target.pinnedDomains) {
          this.clearSiteSession(d);
        }
      }
      this.persist();
      return true;
    }
    return false;
  }

  resolveForInjection(
    vaultRef: string,
    field: string,
    currentUrl: string,
    strictPinning: boolean
  ): { ok: true; value: string; masked: string } | { ok: false; error: string } {
    const entry = this.entries.find((e) => e.vaultRef === vaultRef);
    if (!entry) {
      return { ok: false, error: `Unknown vault reference: ${vaultRef}` };
    }

    let hostname = '';
    try {
      hostname = new URL(currentUrl).hostname.toLowerCase();
    } catch {
      return { ok: false, error: 'Cannot verify website domain for autofill.' };
    }

    const domainAllowed =
      !strictPinning ||
      entry.pinnedDomains.some((pinned) => hostname === pinned || hostname.endsWith(`.${pinned}`));

    if (!domainAllowed) {
      this.recordAudit({
        category: 'egress_block',
        summary: `Blocked autofill on unapproved website (${hostname})`,
        detail: `${entry.label} is only allowed on ${entry.pinnedDomains.join(', ')}`,
      });
      return {
        ok: false,
        error: `${vaultRef} is not pinned to "${hostname}".`,
      };
    }

    const value = entry.fields[field];
    if (value === undefined) {
      return { ok: false, error: `Field "${field}" not found in ${vaultRef}` };
    }

    const masked = maskValue(field, value);
    this.recordAudit({
      category: 'vault_inject',
      summary: `Filled ${field} privately on ${hostname}`,
      detail: 'Typed directly from your AES-256 vault without showing the AI model',
      modelSaw: `fill_vault("${vaultRef}", "${field}") -> [SEALED: ${masked}]`,
      vmExecuted: `Typed directly into isolated browser memory on ${hostname}`,
    });

    return { ok: true, value, masked };
  }

  redactTextForModel(text: string): { redacted: string; count: number } {
    let out = text;
    let count = 0;

    for (const entry of this.entries) {
      for (const [field, value] of Object.entries(entry.fields)) {
        if (value && value.length >= 4 && out.includes(value)) {
          out = out.split(value).join(`[SEALED::${entry.vaultRef}.${field}]`);
          count++;
        }
      }
    }

    const patterns: Array<[RegExp, string]> = [
      [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g, '[REDACTED_EMAIL]'],
      [/\b(?:\d[ -]*?){13,16}\b/g, '[REDACTED_CARD]'],
      [/\b\d{3}[-.\s]?\d{2}[-.\s]?\d{4}\b/g, '[REDACTED_SSN]'],
    ];

    for (const [re, token] of patterns) {
      const matches = out.match(re);
      if (matches) {
        count += matches.length;
        out = out.replace(re, token);
      }
    }

    if (count > 0) {
      this.recordAudit({
        category: 'pii_redacted',
        summary: `Hid ${count} personal detail${count === 1 ? '' : 's'} before AI inspection`,
        detail: 'Scrubbed sensitive text from page snapshot before sending to the open-source model',
      });
    }

    return { redacted: out, count };
  }
}
