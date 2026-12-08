import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import type {
  PrivacyAuditEntry,
  StoredSiteCookie,
  StoredSiteOrigin,
  VaultEntryMeta,
  VaultEntrySecret,
} from './types.js';

const LOCAL_SALT = 'haven-local-prototype-salt-v2';

const CC_TLD_PUBLIC_SUFFIXES = new Set([
  // Explicit 2-part ccTLD public suffixes (including non-standard registry SLDs beyond standard co/com/org/net/edu/gov)
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'ltd.uk',
  'plc.uk',
  'sch.uk',
  'nhs.uk',
  'mod.uk',
  'police.uk',
  'parliament.uk',
  'mil.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'asn.au',
  'id.au',
  'gc.ca',
  'gouv.fr',
  'asso.fr',
  'nom.fr',
  'tm.fr',
  'presse.fr',
  'prd.fr',
  'co.nz',
  'org.nz',
  'net.nz',
  'ac.nz',
  'govt.nz',
  'mil.nz',
  'gen.nz',
  'geek.nz',
  'kiwi.nz',
  'iwi.nz',
  'maori.nz',
  'school.nz',
  'cri.nz',
  'health.nz',
  'parliament.nz',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'go.jp',
  'ed.jp',
  'gr.jp',
  'ad.jp',
  'lg.jp',
  'com.br',
  'org.br',
  'gov.br',
  'com.mx',
  'gob.mx',
  'gob.es',
  'com.es',
  'nom.es',
  'org.es',
  'edu.es',
  'gob.ar',
  'gob.pe',
  'gob.cl',
  'gob.co',
  'gob.ec',
  'gob.ve',
  'gv.at',
  'co.at',
  'co.de',
  'co.in',
  'org.in',
  'gov.in',
  'nic.in',
  'firm.in',
  'gen.in',
  'ind.in',
  'res.in',
  'ernet.in',
  'co.il',
  'co.id',
  'com.tr',
  'av.tr',
  'dr.tr',
  'pol.tr',
  'bel.tr',
  'k12.tr',
  'gen.tr',
  'web.tr',
  'bbs.tr',
  'tel.tr',
  'name.tr',
  'com.ar',
  'com.sg',
  'gov.sg',
  'edu.sg',
  'org.sg',
  'com.hk',
  'co.za',
  'org.za',
  'gov.za',
  'web.za',
  'law.za',
  'ngo.za',
  'nom.za',
  'school.za',
  'com.cn',
  'co.kr',
  'go.kr',
  'or.kr',
  'com.tw',
  'idv.tw',
  'ebiz.tw',
  'club.tw',
  'game.tw',
  'off.ai',
  'priv.me',
  'its.me',
  'fed.us',
  'state.us',
  'k12.us',
  'gov.it',
  'edu.it',
]);

// Universal standard 2-part ccTLD public-suffix rule (covers .co.th, .com.pl, .com.co, .com.pe, .co.ke,
// .com.my, .com.ph, .com.vn, .com.ng, .co.hu, .com.pt, .gov.*, .edu.*, .org.*, .ac.*, etc. while
// excluding vanity/flat ccTLDs that do not partition 2nd-level registry spaces like .io/.tv/.sh/.to).
const CC_TLD_SECOND_LEVEL_RE =
  /^(?:co|com|org|net|edu|gov|govt|gouv|gob|gv|ac|mil|ne|or|go|gr|ed|ad|lg|re|sch|ltd|plc|nom|asso|biz|info|fin|med|int|per|tur|jus|leg)\.(?!(?:io|tv|sh|to|ly|fm|am|cc|ws|so|nu)$)[a-z]{2}$/;

// Common 3-part ccTLD public suffixes (Australian state edu/gov, Isle of Man ltd/plc, Canadian provincial gov, US k12/state)
const THREE_PART_CC_TLD_PUBLIC_SUFFIX_RE =
  /^(?:(?:act|nsw|nt|qld|sa|tas|vic|wa)\.(?:edu|gov)\.au|(?:ltd|plc)\.co\.im|(?:gov|gouv)\.[a-z]{2}\.ca|(?:k12|state)\.[a-z]{2}\.us)$/;

function isTwoPartCcTldPublicSuffix(suffix: string): boolean {
  return CC_TLD_PUBLIC_SUFFIXES.has(suffix) || CC_TLD_SECOND_LEVEL_RE.test(suffix);
}

function isThreePartCcTldPublicSuffix(suffix: string): boolean {
  return THREE_PART_CC_TLD_PUBLIC_SUFFIX_RE.test(suffix);
}

// Regional Blogger hosting roots (blogspot.com, blogspot.co.uk, blogspot.de, blogspot.com.au, etc.)
const BLOGSPOT_MULTI_TENANT_ROOT_RE = /^blogspot\.[a-z]{2,3}(?:\.[a-z]{2})?$/;

// Multi-tenant hosting, PaaS, cloud, and IdP platforms: subdomains at ANY depth (3, 4, 5+ labels,
// e.g. <app>.scm.azurewebsites.net, <repl>.<cluster>.replit.dev, <vm>.<region>.cloudapp.azure.com)
// can belong to mutually untrusted tenants. Concrete tenant hosts ALWAYS normalize to their exact
// hostname (never collapsing to a shared parent suffix) and require exact-host equality on injection.
const MULTI_TENANT_PLATFORM_ROOTS = new Set([
  'herokuapp.com',
  'github.io',
  'gitlab.io',
  'bitbucket.io',
  'run.app',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'workers.dev',
  'r2.dev',
  'appspot.com',
  'web.app',
  'firebaseapp.com',
  'googleusercontent.com',
  'cloudfunctions.net',
  'cloud.goog',
  'cloudfront.net',
  'amplifyapp.com',
  'elasticbeanstalk.com',
  'awsapprunner.com',
  'amazoncognito.com',
  'amazonaws.com',
  'on.aws',
  'azurewebsites.net',
  'azurestaticapps.net',
  'azurecontainerapps.io',
  'azurecontainer.io',
  'azurefd.net',
  'azureedge.net',
  'trafficmanager.net',
  'cloudapp.azure.com',
  'windows.net',
  'cloudapp.net',
  'b2clogin.com',
  'auth0.com',
  'okta.com',
  'oktapreview.com',
  'myshopify.com',
  'webflow.io',
  'wixsite.com',
  'notion.site',
  'blogspot.com',
  'myportfolio.com',
  'fly.dev',
  'onrender.com',
  'railway.app',
  'replit.app',
  'replit.dev',
  'ngrok-free.app',
  'ngrok.io',
  'trycloudflare.com',
  'deno.dev',
  'glitch.me',
  'pythonanywhere.com',
  'koyeb.app',
  'surge.sh',
  'stackblitz.io',
  'codesandbox.io',
  'hf.space',
  'streamlit.app',
  'b-cdn.net',
]);

const SHARED_MULTI_TENANT_SUFFIX_RE =
  /^(?:on\.aws|lambda-url\.[a-z0-9-]+\.on\.aws|up\.railway\.app|[a-z0-9-]{1,32}\.run\.app|r\.appspot\.com|[a-z0-9-]{1,32}\.r\.appspot\.com|(?:us|eu|au|jp|uk|ca)\.auth0\.com|scm\.azurewebsites\.net|[a-z0-9-]{1,32}\.replit\.dev|[a-z0-9-]{1,32}\.(?:cloudapp\.azure\.com|elasticbeanstalk\.com|awsapprunner\.com|azurecontainerapps\.io|azurecontainer\.io|cloudfunctions\.net)|auth\.[a-z0-9-]+\.amazoncognito\.com|(?:core|(?:blob|web|dfs|file|queue|table)\.core|z\d+\.web\.core|database|servicebus|vault|azurecr)\.windows\.net|(?:s3(?:-[a-z0-9-]+)?|s3-website(?:-[a-z0-9-]+)?|s3-accesspoint(?:-[a-z0-9-]+)?|compute(?:-\d+)?|elb|rds|vpce|es|aoss)\.amazonaws\.com|(?:s3(?:[-.]website|-accesspoint)?|execute-api|compute|rds|vpce)\.[a-z0-9-]+\.amazonaws\.com|[a-z]{2}(?:-[a-z]+)+-\d\.(?:elb|compute|rds|vpce)\.amazonaws\.com|s3\.dualstack\.[a-z0-9-]+\.amazonaws\.com)$/i;

function extractHostname(domainOrUrl: string): string {
  const clean = (domainOrUrl || '').trim().toLowerCase();
  if (!clean) return '';
  try {
    const withScheme = clean.includes('://') ? clean : `https://${clean}`;
    const parsed = new URL(withScheme);
    return parsed.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/^www\./, '')
      .replace(/\.+$/, '');
  } catch {
    let host = clean.split('/')[0];
    if (host.startsWith('[')) {
      const end = host.indexOf(']');
      if (end > 0) host = host.slice(1, end);
    } else if ((host.match(/:/g) || []).length === 1) {
      host = host.split(':')[0];
    }
    return host.replace(/^www\./, '').replace(/\.+$/, '');
  }
}

export function isUnderMultiTenantPlatform(domainOrUrl: string): boolean {
  const host = extractHostname(domainOrUrl);
  if (!host) return false;
  const parts = host.split('.').filter(Boolean);
  if (parts.length < 2) return false;
  const lastTwo = parts.slice(-2).join('.');
  const lastThree = parts.length >= 3 ? parts.slice(-3).join('.') : '';
  return (
    MULTI_TENANT_PLATFORM_ROOTS.has(lastTwo) ||
    MULTI_TENANT_PLATFORM_ROOTS.has(lastThree) ||
    BLOGSPOT_MULTI_TENANT_ROOT_RE.test(lastTwo) ||
    (Boolean(lastThree) && BLOGSPOT_MULTI_TENANT_ROOT_RE.test(lastThree))
  );
}

export function isSharedMultiTenantDomain(domainOrUrl: string): boolean {
  const norm = normalizeBaseDomain(domainOrUrl);
  if (!norm) return true;
  const isIpLiteral = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(norm) || norm.includes(':');
  // Reject bare single-label TLDs / non-FQDN strings (e.g. "com", "org", "net", "io") except explicit "localhost"!
  if (!isIpLiteral && !norm.includes('.') && norm !== 'localhost') {
    return true;
  }
  return (
    isTwoPartCcTldPublicSuffix(norm) ||
    isThreePartCcTldPublicSuffix(norm) ||
    MULTI_TENANT_PLATFORM_ROOTS.has(norm) ||
    SHARED_MULTI_TENANT_SUFFIX_RE.test(norm) ||
    BLOGSPOT_MULTI_TENANT_ROOT_RE.test(norm)
  );
}

export function normalizeBaseDomain(domainOrUrl: string): string {
  const host = extractHostname(domainOrUrl);
  if (!host) return '';
  // Preserve IPv4 / IPv6 literals intact (never collapse 1.2.3.4 -> 3.4 or [::1]:8080 -> [!)
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    return host;
  }
  // Preserve bare public / shared multi-tenant suffixes intact so they NEVER collapse into a broad
  // parent domain and are cleanly rejected by isSharedMultiTenantDomain()!
  if (
    isTwoPartCcTldPublicSuffix(host) ||
    isThreePartCcTldPublicSuffix(host) ||
    MULTI_TENANT_PLATFORM_ROOTS.has(host) ||
    SHARED_MULTI_TENANT_SUFFIX_RE.test(host) ||
    BLOGSPOT_MULTI_TENANT_ROOT_RE.test(host)
  ) {
    return host;
  }
  // Universal multi-tenant isolation rule: ANY concrete host at ANY depth under a multi-tenant cloud,
  // PaaS, SaaS, or IdP platform preserves its EXACT hostname (never collapses 4+ labels like
  // victim-app.scm.azurewebsites.net, victim.picard.replit.dev, or victim.eastus.cloudapp.azure.com)!
  if (isUnderMultiTenantPlatform(host)) {
    return host;
  }
  const parts = host.split('.').filter(Boolean);
  if (parts.length >= 4) {
    const lastThree = parts.slice(-3).join('.');
    if (isThreePartCcTldPublicSuffix(lastThree)) {
      return parts.slice(-4).join('.');
    }
  }
  if (parts.length >= 3) {
    const lastTwo = parts.slice(-2).join('.');
    if (isTwoPartCcTldPublicSuffix(lastTwo)) {
      return parts.slice(-3).join('.');
    }
  }
  if (parts.length >= 2) {
    return parts.slice(-2).join('.');
  }
  return host;
}

function encryptJson(data: unknown): string {
  return encryptAesGcmJson(data, LOCAL_SALT);
}

function decryptJson<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, LOCAL_SALT);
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
        // Strip old hardcoded Alex Morgan SFO sample entry and sanitize legacy pinnedDomains (strip shared roots/TLDs)
        let dirty = false;
        const cleaned = loaded
          .filter((e) => !(e.id === 'vault-sfo' && e.fields?.email === 'alex.morgan@private.example'))
          .map((e) => {
            const rawList = Array.isArray(e.pinnedDomains) ? e.pinnedDomains : [];
            const sanitized = Array.from(
              new Set(
                rawList
                  .map((d) => extractHostname(d))
                  .filter((h) => Boolean(h) && !isSharedMultiTenantDomain(h))
              )
            );
            if (
              sanitized.length !== rawList.length ||
              sanitized.some((d, i) => d !== rawList[i])
            ) {
              dirty = true;
              return { ...e, pinnedDomains: sanitized };
            }
            return e;
          });
        this.entries = cleaned;
        if (cleaned.length !== loaded.length || dirty) {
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
    this.siteSessions = {};
    try {
      if (fs.existsSync(this.sessionsFile)) {
        const raw = fs.readFileSync(this.sessionsFile, 'utf8');
        const loaded = decryptJson<
          Record<string, { updatedAt: string; cookies: StoredSiteCookie[]; origins?: StoredSiteOrigin[] }>
        >(raw);
        let dirty = false;
        const cleaned: typeof this.siteSessions = {};
        for (const [key, val] of Object.entries(loaded || {})) {
          if (!key || isSharedMultiTenantDomain(key)) {
            dirty = true;
            continue;
          }
          cleaned[key] = val;
        }
        this.siteSessions = cleaned;
        if (dirty) {
          this.persistSessions();
        }
      }
    } catch {
      this.siteSessions = {};
    }
  }

  private persist() {
    try {
      writeFileSafe(this.vaultFile, encryptJson(this.entries));
    } catch (err) {
      console.error('[Vault] Failed to write encrypted vault file:', err);
    }
    this.emitChange();
  }

  private persistSessions() {
    try {
      writeFileSafe(this.sessionsFile, encryptJson(this.siteSessions));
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
    if (!base || isSharedMultiTenantDomain(base)) return null;
    const rawHost = extractHostname(domainOrUrl);
    return (
      this.entries.find((e) =>
        e.pinnedDomains.some((d) => {
          const pb = normalizeBaseDomain(d);
          if (!pb || isSharedMultiTenantDomain(pb)) return false;
          return pb === base || (Boolean(rawHost) && extractHostname(d) === rawHost);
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
    const fullDomain = extractHostname(input.domain);
    const pinnedDomains = Array.from(
      new Set([baseDomain, fullDomain].filter((d) => Boolean(d) && !isSharedMultiTenantDomain(d)))
    );
    const effectiveDomain = pinnedDomains[0] || fullDomain || baseDomain;
    const existing = this.findByDomain(effectiveDomain);
    const slug = effectiveDomain.replace(/[^a-z0-9]+/g, '_');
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

  saveSiteSession(domainOrUrl: string, cookies: StoredSiteCookie[], origins: StoredSiteOrigin[] = []): boolean {
    const base = normalizeBaseDomain(domainOrUrl);
    if (!base || !cookies.length || isSharedMultiTenantDomain(base)) return false;
    const exactOnly = isUnderMultiTenantPlatform(base);
    const filtered = cookies.filter((c) => {
      const cd = c.domain.replace(/^\./, '').toLowerCase();
      return exactOnly ? cd === base : cd === base || cd.endsWith(`.${base}`);
    });
    if (!filtered.length) return false;
    const filteredOrigins = origins.filter((o) => {
      try {
        const host = new URL(o.origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
        return exactOnly ? host === base : host === base || host.endsWith(`.${base}`);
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
    return true;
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

  clearAllSiteSessions() {
    if (Object.keys(this.siteSessions).length === 0) return;
    this.siteSessions = {};
    this.persistSessions();
    this.recordAudit({
      category: 'vm_lifecycle',
      summary: 'Cleared all saved sign-in sessions',
      detail: 'All encrypted site cookies and storage removed from device',
    });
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

    const normalizedPinned = Array.from(
      new Set(
        input.pinnedDomains
          .map((d) => extractHostname(d))
          .filter((h) => Boolean(h) && !isSharedMultiTenantDomain(h))
      )
    );
    const entry: VaultEntrySecret = {
      id: existingIdx >= 0 ? this.entries[existingIdx].id : `vault-${uuid().slice(0, 8)}`,
      label: input.label,
      vaultRef: normalizedRef,
      pinnedDomains: normalizedPinned,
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
      hostname = new URL(currentUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    } catch {
      return { ok: false, error: 'Cannot verify website domain for autofill.' };
    }

    const domainAllowed =
      !strictPinning ||
      entry.pinnedDomains.some((rawPinned) => {
        const pinned = rawPinned.trim().toLowerCase().replace(/^\[|\]$/g, '');
        if (!pinned || isSharedMultiTenantDomain(pinned)) return false;
        if (isUnderMultiTenantPlatform(pinned)) {
          return hostname === pinned;
        }
        return hostname === pinned || hostname.endsWith(`.${pinned}`);
      });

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

  redactTextForModel(
    text: string,
    opts?: { preserveEmails?: boolean; silent?: boolean }
  ): { redacted: string; count: number } {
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
      ...(opts?.preserveEmails
        ? ([] as Array<[RegExp, string]>)
        : ([
            [/(?<![A-Za-z0-9])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![A-Za-z0-9])/g, '[REDACTED_EMAIL]'],
          ] as Array<[RegExp, string]>)),
      [/(?<![A-Za-z0-9])(?:\d[ -]*?){13,16}(?![A-Za-z0-9])/g, '[REDACTED_CARD]'],
      [/(?<![A-Za-z0-9])\d{3}[-.\s]?\d{2}[-.\s]?\d{4}(?![A-Za-z0-9])/g, '[REDACTED_SSN]'],
      [/(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})(?![A-Za-z0-9])/g, '[REDACTED_API_KEY]'],
    ];

    for (const [re, token] of patterns) {
      const matches = out.match(re);
      if (matches) {
        count += matches.length;
        out = out.replace(re, token);
      }
    }

    if (count > 0 && !opts?.silent) {
      this.recordAudit({
        category: 'pii_redacted',
        summary: `Hid ${count} personal detail${count === 1 ? '' : 's'} before AI inspection`,
        detail: 'Scrubbed sensitive text from page snapshot before sending to the open-source model',
      });
    }

    return { redacted: out, count };
  }

  /**
   * Non-auditing secret scrubber for encrypted workspace persistence (e.g. `.haven-context.enc`):
   * replaces all active vault secret field values (passwords, PINs, CVVs, cards, SSNs, tokens, security answers,
   * account/routing numbers, etc.) plus card/SSN patterns without polluting the privacy audit log or falsely
   * wiping ordinary display identifiers like usernames/emails.
   */
  redactSecretsForPersistence(text: string): string {
    let out = String(text || '');
    if (!out) return out;
    const NON_SECRET_IDENTIFIERS = new Set(['username', 'email', 'login', 'userid', 'label', 'sitename', 'url', 'domain']);
    for (const entry of this.entries) {
      for (const [field, value] of Object.entries(entry.fields)) {
        if (NON_SECRET_IDENTIFIERS.has(field.toLowerCase())) continue;
        if (value && value.length >= 4 && out.includes(value)) {
          out = out.split(value).join(`[SEALED::${entry.vaultRef}.${field}]`);
        }
      }
    }
    out = out
      .replace(/(?<![A-Za-z0-9])(?:\d[ -]*?){13,16}(?![A-Za-z0-9])/g, '[REDACTED_CARD]')
      .replace(/(?<![A-Za-z0-9])\d{3}[-.\s]?\d{2}[-.\s]?\d{4}(?![A-Za-z0-9])/g, '[REDACTED_SSN]')
      .replace(/(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})(?![A-Za-z0-9])/g, '[REDACTED_API_KEY]');
    return out;
  }
}
