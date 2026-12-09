import fs from 'node:fs';
import { isIP } from 'node:net';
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

const STRICT_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function isValidHostnameOrIp(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (isIP(host) !== 0) return true;
  return STRICT_HOSTNAME_RE.test(host);
}

function extractHostname(domainOrUrl: string): string {
  const clean = (typeof domainOrUrl === 'string' ? domainOrUrl : '').trim().toLowerCase();
  // Reject any whitespace or control characters immediately (prevents prompt injection & malformed hosts!)
  if (!clean || /[\s\x00-\x1f\x7f]/.test(clean)) return '';
  let candidate = '';
  try {
    const withScheme = clean.includes('://') ? clean : `https://${clean}`;
    const parsed = new URL(withScheme);
    candidate = parsed.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/^www\./, '')
      .replace(/\.+$/, '');
  } catch {
    let host = clean.split('/')[0];
    if (host.startsWith('[')) {
      const end = host.indexOf(']');
      if (end <= 1) return '';
      const rest = host.slice(end + 1);
      if (rest && !/^:\d+$/.test(rest)) return '';
      host = host.slice(1, end);
    } else if ((host.match(/:/g) || []).length === 1) {
      host = host.split(':')[0];
    }
    candidate = host.replace(/^www\./, '').replace(/\.+$/, '');
  }
  return isValidHostnameOrIp(candidate) ? candidate : '';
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
  const isIpLiteral = isIP(norm) !== 0;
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
  // Preserve valid IPv4 / IPv6 literals intact (never collapse 1.2.3.4 -> 3.4 or ::1!)
  if (isIP(host) !== 0) {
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

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const FORBIDDEN_VAULT_FIELD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_VAULT_FIELDS = 20;
const MAX_VAULT_FIELD_VALUE_LEN = 512;

function sanitizeVaultFieldKey(rawKey: string): string {
  const clean = rawKey.replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 40);
  if (!clean || FORBIDDEN_VAULT_FIELD_KEYS.has(clean.toLowerCase())) return '';
  return clean;
}

function sanitizeVaultLabel(rawLabel: unknown): string {
  return (
    (typeof rawLabel === 'string' ? rawLabel : '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'Saved Login'
  );
}

function sanitizeVaultRef(rawRef: unknown): string {
  const rawBody = (typeof rawRef === 'string' ? rawRef : '')
    .trim()
    .replace(/^vault:\/\//i, '');
  const safeBody =
    rawBody
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'site';
  return `vault://${safeBody}`;
}

function sanitizeVaultFieldsMap(rawFields: unknown): { fields: Record<string, string>; changed: boolean } {
  const out: Record<string, string> = {};
  let changed = false;
  if (!rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields)) {
    return { fields: out, changed: rawFields !== undefined };
  }
  for (const [k, v] of Object.entries(rawFields as Record<string, unknown>)) {
    const cleanKey = sanitizeVaultFieldKey(k);
    if (
      !cleanKey ||
      typeof v !== 'string' ||
      v.length === 0 ||
      (!Object.prototype.hasOwnProperty.call(out, cleanKey) && Object.keys(out).length >= MAX_VAULT_FIELDS)
    ) {
      changed = true;
      continue;
    }
    const cleanVal = v.slice(0, MAX_VAULT_FIELD_VALUE_LEN);
    if (cleanKey !== k || cleanVal !== v) changed = true;
    out[cleanKey] = cleanVal;
  }
  return { fields: out, changed };
}

function buildMarkdownSplitSecretPattern(value: string): string {
  const stripped = value.replace(/[*_`]+/g, '');
  if (stripped.length < 4) return escapeRegExp(value);
  const chars = Array.from(value);
  let pat = '';
  let lastWasWildcard = false;
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '*' || chars[i] === '_' || chars[i] === '`') {
      let runLen = 0;
      while (i < chars.length && (chars[i] === '*' || chars[i] === '_' || chars[i] === '`')) {
        runLen++;
        i++;
      }
      const cap = Math.max(4, runLen + 4);
      pat += `[*_\`]{0,${cap}}`;
      lastWasWildcard = true;
    } else {
      if (pat.length > 0 && !lastWasWildcard) {
        pat += '[*_`]{0,4}';
      }
      pat += escapeRegExp(chars[i]);
      lastWasWildcard = false;
      i++;
    }
  }
  return pat;
}

const VAULT_UNICODE_HSPACE_RE = /[\u00A0\u202F\u2007\u2009\u200A]/g;
const VAULT_VSEP_OPT = '(?:[ \\t]{0,32}\\r?\\n){0,2}[ \\t]{0,32}';
const VAULT_VSEP_REQ = '(?:(?:[ \\t]{0,32}\\r?\\n){1,2}[ \\t]{0,32}|[ \\t]{1,3})';
const VAULT_PREP_QUAL =
  "(?:[ \\t]{1,3}(?:for|on|to|at|of)(?:[ \\t]{1,3}(?!(?:is|are|was|were)\\b)[A-Za-z0-9][A-Za-z0-9'&._-]{0,23}){1,4})?";
const VAULT_BENIGN_PROSE =
  "(?:saved|stored|safe|kept|locked|located|written|backed[ \\t]+up|missing|forgotten|required|updated|changed|cleared|deleted|removed|active|enabled|disabled|set|ready|created|copied|confirmed|verified|encrypted|private|protected|needed|valid|invalid|wrong|incorrect|expired|configured|never|don't|do|keep|please|remember|use|make|check|change|update|reset|enter|type|it|it's|this|that|you|your|we|i|not|no|none|in|on|at|to|for|with|from|will|can|should|must)";
const VAULT_SOFT_ASSIGN_OP = `(?:is(?:[ \\t]{0,2}[:=]|(?=${VAULT_VSEP_REQ}(?!\\s|${VAULT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))|[:=]|(?:[—–]|(?<=[ \\t])-(?=[ \\t]))(?=${VAULT_VSEP_OPT}(?!\\s|${VAULT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))`;
const VAULT_NUM_ASSIGN_OP = '(?:is(?:[ \\t]{0,2}[:=]|(?=[ \\t\\r\\n]))|[:=]|[—–]|(?<=[ \\t])-(?=[ \\t\\r\\n]))';
const VAULT_SECRET_KEY_CORE =
  '(?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|login)[ \\t_-]{1,3}code|otp|routing(?:[ \\t_-]{0,3}(?:number|#|no\\.?))?|account[ \\t_-]{0,3}(?:number|#|no\\.?)|card[ \\t_-]{0,3}(?:number|#|no\\.?)|ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|api[ \\t_-]{0,3}key|secret(?:[ \\t_-]{0,3}key)?|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|bearer)';
const VAULT_INNER_WRAPPED_SECRET_RE = new RegExp(
  `(^|[^A-Za-z0-9])(${VAULT_SECRET_KEY_CORE}${VAULT_PREP_QUAL}[ \\t]{0,4}(?:is(?:[ \\t]{0,2}[:=]|(?=[ \\t]{1,4}(?!\\s|${VAULT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))|[:=]|(?:[—–]|(?<=[ \\t])-(?=[ \\t]))(?=[ \\t]{0,4}(?!\\s|${VAULT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))[ \\t]{0,4})(\\S[\\s\\S]*)$`,
  'i'
);
const VAULT_INNER_WRAPPED_NUMERIC_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:account|routing|card)(?:[ \\t_-]{0,3}(?:#|no\\.?|number)${VAULT_PREP_QUAL}[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP}?[ \\t]{0,3}|${VAULT_PREP_QUAL}[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP}[ \\t]{0,3}|[ \\t]{1,3})|(?:ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|passcode|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login)[ \\t_-]{1,3}code|otp)${VAULT_PREP_QUAL}(?:[ \\t]{0,3}(?:${VAULT_NUM_ASSIGN_OP}|#)[ \\t]{0,3}|[ \\t]{1,3})))((?:[A-Z]{1,3}-)?\\d[\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.-]{1,32}\\d[\\s\\S]*)$`,
  'i'
);
const VAULT_INNER_WRAPPED_OTP_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:(?:verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login|security)[ \\t_-]{1,3}code|otp)${VAULT_PREP_QUAL}(?:[ \\t]{0,3}(?:${VAULT_NUM_ASSIGN_OP}|#)[ \\t]{0,3}|[ \\t]{1,3})|(?:account|routing)(?:[ \\t_-]{0,3}(?:#|no\\.?|number)${VAULT_PREP_QUAL}[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP}?[ \\t]{0,3}|${VAULT_PREP_QUAL}[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP}[ \\t]{0,3})))((?=[A-Za-z0-9-]{0,19}\\d)[A-Za-z0-9][A-Za-z0-9-]{3,19}[\\s\\S]*)$`,
  'i'
);
const VAULT_WRAPPED_SPAN_SPECS: Array<{ re: RegExp; close: string }> = [
  { re: /(\*\*\*)((?:(?!\*\*\*)[^\n]){3,160})\*\*\*/g, close: '***' },
  { re: /(\*)((?:\*\*(?:(?!\*\*)[^\n]){1,60}\*\*|[^*\n]){3,160})(?<!\*)\*(?!\*)/g, close: '*' },
  { re: /(\*\*)((?:(?!\*\*)[^\n]){3,160})\*\*/g, close: '**' },
  { re: /(_)((?:__(?:(?!__)[^\n]){1,60}__|[^_\n]){3,160})(?<!_)_(?!_)/g, close: '_' },
  { re: /(__)((?:(?!__)[^\n]){3,160})__/g, close: '__' },
  { re: /(`)([^`\n]{3,160})`/g, close: '`' },
  { re: /(")([^"\n]{3,160})"/g, close: '"' },
  { re: /(“)([^”\n]{3,160})”/g, close: '”' },
  { re: /(‘)([^’\n]{3,160})’/g, close: '’' },
];
const VAULT_SINGLE_QUOTED_SPAN_RE =
  /(^|[^A-Za-z0-9])'((?:[^'\n]|(?<=[A-Za-z])'(?=[A-Za-z])){3,160})'(?=$|[^A-Za-z0-9])/g;

function buildMarkdownStrippedShadow(
  text: string,
  stripUnderscores = true
): { stripped: string; origIdx: number[] } {
  let stripped = '';
  const origIdx: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '*' || ch === '`' || (stripUnderscores && ch === '_')) continue;
    stripped += ch;
    origIdx.push(i);
  }
  return { stripped, origIdx };
}

function extendSpanIfMarkdownWrapped(text: string, start: number, end: number): { start: number; end: number } {
  const before = text.slice(Math.max(0, start - 3), start);
  const delims = ['***', '**', '__', '*', '_', '`'];
  for (const delim of delims) {
    if (!before.endsWith(delim)) continue;
    const openStart = start - delim.length;
    const lineBreak = text.indexOf('\n', end);
    const searchLimit = Math.min(text.length, start + 160, lineBreak >= 0 ? lineBreak : text.length);
    let pos = end;
    let closeIdx = -1;
    while (pos < searchLimit) {
      const hit = text.indexOf(delim, pos);
      if (hit < 0 || hit + delim.length > searchLimit) break;
      if (delim.length === 1 && (delim === '*' || delim === '_') && text[hit + 1] === delim) {
        pos = hit + 2;
        continue;
      }
      closeIdx = hit;
      break;
    }
    if (closeIdx >= end) {
      return { start: openStart, end: closeIdx + delim.length };
    }
  }
  return { start, end };
}

function redactWrappedInnerValue(
  inner: string,
  valueMap: Map<string, string>,
  strippedValueMap: Map<string, string>
): { redacted: string; matched: boolean } {
  const tryMatch = (
    target: string
  ): { valStart: number; val: string; token: string } | null => {
    const mSecret = VAULT_INNER_WRAPPED_SECRET_RE.exec(target);
    if (mSecret) {
      const val = mSecret[3];
      if (/^\[(?:REDACTED_|SEALED::)/.test(val)) return null;
      return {
        valStart: mSecret.index + mSecret[1].length + mSecret[2].length,
        val,
        token: '[REDACTED_SECRET]',
      };
    }
    const mNum = VAULT_INNER_WRAPPED_NUMERIC_RE.exec(target);
    if (mNum) {
      const val = mNum[3];
      if (/^\[(?:REDACTED_|SEALED::)/.test(val)) return null;
      const isAcct = /^(?:account|routing|card)/i.test(mNum[2]);
      return {
        valStart: mNum.index + mNum[1].length + mNum[2].length,
        val,
        token: isAcct ? '[REDACTED_ACCOUNT]' : '[REDACTED_CODE]',
      };
    }
    const mOtp = VAULT_INNER_WRAPPED_OTP_RE.exec(target);
    if (mOtp) {
      const val = mOtp[3];
      if (/^\[(?:REDACTED_|SEALED::)/.test(val)) return null;
      const isAcct = /^(?:account|routing)/i.test(mOtp[2]);
      return {
        valStart: mOtp.index + mOtp[1].length + mOtp[2].length,
        val,
        token: isAcct ? '[REDACTED_ACCOUNT]' : '[REDACTED_CODE]',
      };
    }
    return null;
  };

  const direct = tryMatch(inner);
  if (direct) {
    const trimmed = direct.val.trim();
    const sealed =
      valueMap.get(trimmed) || strippedValueMap.get(trimmed.replace(/[*_`]+/g, ''));
    return {
      redacted: `${inner.slice(0, direct.valStart)}${sealed || direct.token}`,
      matched: true,
    };
  }
  for (const stripUnderscores of [false, true]) {
    if (stripUnderscores ? !/[*_`]/.test(inner) : !/[*`]/.test(inner)) continue;
    const { stripped, origIdx } = buildMarkdownStrippedShadow(inner, stripUnderscores);
    const shadow = tryMatch(stripped);
    if (shadow) {
      const cutAt = shadow.valStart > 0 ? origIdx[shadow.valStart - 1] + 1 : 0;
      const trimmed = shadow.val.trim();
      const sealed = valueMap.get(trimmed) || strippedValueMap.get(trimmed);
      return {
        redacted: `${inner.slice(0, cutAt)}${sealed || shadow.token}`,
        matched: true,
      };
    }
  }
  return { redacted: inner, matched: false };
}

function buildBoundedVaultRef(baseRef: string, suffix: string): string {
  const baseBody = baseRef.replace(/^vault:\/\//i, '');
  const cleanSuffix =
    suffix
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 20) || uuid().slice(0, 6);
  const prefix = baseBody.slice(0, Math.max(1, 64 - cleanSuffix.length - 1)).replace(/_+$/, '') || 'site';
  return `vault://${prefix}_${cleanSuffix}`;
}

function isNonSecretSignInStatus(key: string, val: string): boolean {
  return (
    key.toLowerCase() === 'signin' &&
    /^(?:signed in directly(?:\s*\(no password stored\))?|saved session)$/i.test(val.trim())
  );
}

function maskValue(key: string, val: string): string {
  if (isNonSecretSignInStatus(key, val)) {
    return val.trim();
  }
  const lower = key.toLowerCase();
  if (
    lower === 'pass' ||
    lower === 'pwd' ||
    lower.includes('password') ||
    lower.includes('passcode') ||
    lower.includes('passphrase') ||
    lower.includes('secret') ||
    lower.includes('ssn') ||
    lower.includes('token') ||
    lower.includes('cvv') ||
    lower.includes('cvc') ||
    lower.includes('apikey') ||
    lower.includes('key') ||
    lower.includes('routing') ||
    lower.includes('account') ||
    lower.includes('security') ||
    lower.includes('otp') ||
    lower.includes('2fa') ||
    lower.includes('auth') ||
    lower.includes('cookie') ||
    lower.includes('bearer') ||
    lower.includes('code') ||
    lower.includes('pin') ||
    lower.includes('phrase') ||
    lower.includes('recovery') ||
    lower.includes('answer') ||
    lower.includes('tax') ||
    lower.includes('itin') ||
    lower.includes('ein')
  ) {
    return '••••••••';
  }
  if (lower.includes('card')) {
    const digits = val.replace(/\D/g, '');
    return digits.length >= 4 ? `•••• •••• •••• ${digits.slice(-4)}` : '••••';
  }
  if ((lower.includes('email') || lower.includes('user')) && val.includes('@')) {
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
        // Strip old hardcoded Alex Morgan SFO sample entry and sanitize pinnedDomains, id, label, vaultRef,
        // updatedAt & field keys, disambiguating any post-sanitization vaultRef collisions!
        let dirty = false;
        const usedRefs = new Set<string>();
        const cleaned = (Array.isArray(loaded) ? loaded : [])
          .filter(
            (e): e is VaultEntrySecret =>
              Boolean(e && typeof e === 'object' && !Array.isArray(e)) &&
              !(e.id === 'vault-sfo' && e.fields?.email === 'alex.morgan@private.example')
          )
          .map((e) => {
            const rawList = Array.isArray(e.pinnedDomains) ? e.pinnedDomains : [];
            const sanitizedDomains = Array.from(
              new Set(
                rawList
                  .map((d) => extractHostname(typeof d === 'string' ? d : ''))
                  .filter((h) => Boolean(h) && !isSharedMultiTenantDomain(h))
              )
            );
            const cleanId =
              typeof e.id === 'string' && e.id.trim() ? e.id.trim().slice(0, 80) : `vault-${uuid().slice(0, 8)}`;
            const cleanUpdatedAt =
              typeof e.updatedAt === 'string' && !Number.isNaN(Date.parse(e.updatedAt))
                ? e.updatedAt
                : new Date().toISOString();
            const cleanLabel = sanitizeVaultLabel(e.label);
            let cleanRef = sanitizeVaultRef(e.vaultRef);
            if (usedRefs.has(cleanRef.toLowerCase())) {
              const domainSuffix = sanitizedDomains[0] ? sanitizedDomains[0].replace(/[^a-z0-9]+/g, '_') : '';
              let candidate = buildBoundedVaultRef(cleanRef, domainSuffix || uuid().slice(0, 6));
              while (usedRefs.has(candidate.toLowerCase())) {
                candidate = buildBoundedVaultRef(cleanRef, uuid().slice(0, 6));
              }
              cleanRef = candidate;
            }
            usedRefs.add(cleanRef.toLowerCase());
            const { fields: cleanFields, changed: fieldsChanged } = sanitizeVaultFieldsMap(e.fields);
            const domainsChanged =
              sanitizedDomains.length !== rawList.length ||
              sanitizedDomains.some((d, i) => d !== rawList[i]);
            if (
              domainsChanged ||
              cleanId !== e.id ||
              cleanUpdatedAt !== e.updatedAt ||
              cleanLabel !== e.label ||
              cleanRef !== e.vaultRef ||
              fieldsChanged
            ) {
              dirty = true;
              return {
                ...e,
                id: cleanId,
                label: cleanLabel,
                vaultRef: cleanRef,
                pinnedDomains: sanitizedDomains,
                fields: cleanFields,
                updatedAt: cleanUpdatedAt,
              };
            }
            return e;
          });
        this.entries = cleaned;
        if (!Array.isArray(loaded) || cleaned.length !== loaded.length || dirty) {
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
        const loaded = decryptJson<unknown>(raw);
        let dirty = false;
        const cleaned: typeof this.siteSessions = {};
        if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
          for (const [key, val] of Object.entries(loaded as Record<string, unknown>)) {
            const normKey = normalizeBaseDomain(key);
            if (!normKey || isSharedMultiTenantDomain(normKey)) {
              dirty = true;
              continue;
            }
            if (normKey !== key) {
              dirty = true;
            }
            if (!val || typeof val !== 'object' || Array.isArray(val)) {
              dirty = true;
              continue;
            }
            const rec = val as Record<string, unknown>;
            if (!Array.isArray(rec.cookies)) {
              dirty = true;
              continue;
            }
            const exactOnly = isUnderMultiTenantPlatform(normKey) || isIP(normKey) !== 0;
            const validCookies = rec.cookies.filter((c): c is StoredSiteCookie => {
              if (
                !c ||
                typeof c !== 'object' ||
                Array.isArray(c) ||
                typeof (c as Record<string, unknown>).name !== 'string' ||
                typeof (c as Record<string, unknown>).value !== 'string' ||
                typeof (c as Record<string, unknown>).domain !== 'string'
              ) {
                return false;
              }
              const cd = ((c as Record<string, unknown>).domain as string).replace(/^\./, '').toLowerCase();
              return exactOnly ? cd === normKey : cd === normKey || cd.endsWith(`.${normKey}`);
            });
            if (validCookies.length === 0) {
              dirty = true;
              continue;
            }
            let originsDirty = false;
            const validOrigins: StoredSiteOrigin[] | undefined = Array.isArray(rec.origins)
              ? rec.origins
                  .filter((o): o is Record<string, unknown> => {
                    if (
                      !o ||
                      typeof o !== 'object' ||
                      Array.isArray(o) ||
                      typeof (o as Record<string, unknown>).origin !== 'string' ||
                      !Array.isArray((o as Record<string, unknown>).localStorage)
                    ) {
                      return false;
                    }
                    try {
                      const host = new URL((o as Record<string, unknown>).origin as string)
                        .hostname.toLowerCase()
                        .replace(/^\[|\]$/g, '');
                      return exactOnly ? host === normKey : host === normKey || host.endsWith(`.${normKey}`);
                    } catch {
                      return false;
                    }
                  })
                  .map((o) => {
                    const rawItems = o.localStorage as unknown[];
                    const cleanItems = rawItems.filter(
                      (item): item is { name: string; value: string } =>
                        Boolean(
                          item &&
                            typeof item === 'object' &&
                            !Array.isArray(item) &&
                            typeof (item as Record<string, unknown>).name === 'string' &&
                            typeof (item as Record<string, unknown>).value === 'string'
                        )
                    );
                    if (cleanItems.length !== rawItems.length) originsDirty = true;
                    return {
                      origin: o.origin as string,
                      localStorage: cleanItems,
                    };
                  })
              : undefined;
            if (
              originsDirty ||
              validCookies.length !== rec.cookies.length ||
              (rec.origins !== undefined && !Array.isArray(rec.origins)) ||
              (Array.isArray(rec.origins) && validOrigins && validOrigins.length !== rec.origins.length)
            ) {
              dirty = true;
            }
            const updatedAt =
              typeof rec.updatedAt === 'string' && !Number.isNaN(Date.parse(rec.updatedAt))
                ? rec.updatedAt
                : new Date().toISOString();
            const existing = cleaned[normKey];
            if (existing) {
              dirty = true;
              if (Date.parse(updatedAt) <= Date.parse(existing.updatedAt)) {
                continue;
              }
            }
            cleaned[normKey] = {
              updatedAt,
              cookies: validCookies,
              ...(validOrigins && validOrigins.length > 0 ? { origins: validOrigins } : {}),
            };
          }
        } else {
          dirty = true;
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
    return { meta, vaultRef: meta.vaultRef };
  }

  saveSiteSession(domainOrUrl: string, cookies: StoredSiteCookie[], origins: StoredSiteOrigin[] = []): boolean {
    const base = normalizeBaseDomain(domainOrUrl);
    if (!base || !cookies.length || isSharedMultiTenantDomain(base)) return false;
    const exactOnly = isUnderMultiTenantPlatform(base) || isIP(base) !== 0;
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
    return base && Object.prototype.hasOwnProperty.call(this.siteSessions, base)
      ? this.siteSessions[base].cookies || []
      : [];
  }

  loadSiteOrigins(domainOrUrl: string): StoredSiteOrigin[] {
    const base = normalizeBaseDomain(domainOrUrl);
    return base && Object.prototype.hasOwnProperty.call(this.siteSessions, base)
      ? this.siteSessions[base].origins || []
      : [];
  }

  hasSiteSession(domainOrUrl: string): boolean {
    const base = normalizeBaseDomain(domainOrUrl);
    return Boolean(
      base &&
        Object.prototype.hasOwnProperty.call(this.siteSessions, base) &&
        this.siteSessions[base].cookies?.length
    );
  }

  clearSiteSession(domainOrUrl: string) {
    const base = normalizeBaseDomain(domainOrUrl);
    if (base && Object.prototype.hasOwnProperty.call(this.siteSessions, base)) {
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
      .map((e) => {
        const safeRef = sanitizeVaultRef(e.vaultRef);
        const safeLabel = sanitizeVaultLabel(e.label);
        const safeDomains = (Array.isArray(e.pinnedDomains) ? e.pinnedDomains : [])
          .map((d) => extractHostname(d))
          .filter(Boolean);
        const safeKeys = Object.keys(e.fields)
          .map((k) => sanitizeVaultFieldKey(k))
          .filter(Boolean);
        return `- ${safeRef} (${safeLabel}) | pinned domains: ${safeDomains.join(', ')} | fields: ${safeKeys.join(', ')}`;
      })
      .join('\n');
  }

  upsertEntry(input: {
    id?: string;
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  }): VaultEntryMeta {
    const cleanLabel = sanitizeVaultLabel(input.label);
    const baseRef = sanitizeVaultRef(input.vaultRef);

    const normalizedPinned = Array.from(
      new Set(
        input.pinnedDomains.flatMap((d) => {
          const h = extractHostname(d);
          if (!h || isSharedMultiTenantDomain(h)) return [];
          if (isUnderMultiTenantPlatform(h)) return [h];
          const base = normalizeBaseDomain(h);
          return base && !isSharedMultiTenantDomain(base) ? [base, h] : [h];
        })
      )
    );
    const incomingBases = Array.from(
      new Set(
        normalizedPinned
          .map((d) => (isUnderMultiTenantPlatform(d) ? d : normalizeBaseDomain(d)))
          .filter((b) => Boolean(b) && !isSharedMultiTenantDomain(b))
      )
    );

    const hasExactSameDomainSet = (entry: VaultEntrySecret): boolean => {
      if (incomingBases.length === 0) return false;
      const existingBases = Array.from(
        new Set(
          entry.pinnedDomains
            .map((d) => {
              const h = extractHostname(d);
              return isUnderMultiTenantPlatform(h) ? h : normalizeBaseDomain(d);
            })
            .filter((b) => Boolean(b) && !isSharedMultiTenantDomain(b))
        )
      );
      if (existingBases.length !== incomingBases.length) return false;
      return incomingBases.every((b) => existingBases.includes(b));
    };

    let existingIdx = input.id ? this.entries.findIndex((e) => e.id === input.id) : -1;
    let matchedByDomainOnly = false;
    if (existingIdx < 0 && incomingBases.length === 1) {
      const refLower = baseRef.toLowerCase();
      // Only update an existing entry in-place when pinned to the EXACT same single domain AND either:
      //  - it has the same vaultRef, OR
      //  - it's an earlier interactive session placeholder (`vault://site_*`) being upgraded with credentials, OR
      //  - both are standard domain login refs (`vault://login_*`), OR
      //  - we're saving a standard login (`vault://login_*`) onto an existing legacy label-based login for that exact domain.
      // Never merge across disjoint/superset domains (prevents cross-domain credential leaks!)
      // and never hijack distinct custom vaultRefs on the same domain.
      existingIdx = this.entries.findIndex((e) => {
        if (!hasExactSameDomainSet(e)) return false;
        const eRefLower = e.vaultRef.toLowerCase();
        const hasLoginFields = Boolean(
          e.fields.username || e.fields.email || e.fields.password || e.fields.signIn
        );
        return (
          eRefLower === refLower ||
          eRefLower.startsWith('vault://site_') ||
          (refLower.startsWith('vault://login_') && (eRefLower.startsWith('vault://login_') || hasLoginFields))
        );
      });
      matchedByDomainOnly = existingIdx >= 0;
    }

    const existing = existingIdx >= 0 ? this.entries[existingIdx] : null;
    // Guarantee vaultRef uniqueness across entries so two sites sharing a friendly label never collide or shadow!
    let finalRef = existing ? existing.vaultRef : baseRef;
    const isRefTaken = (ref: string) => {
      const lower = ref.toLowerCase();
      return this.entries.some((e, idx) => idx !== existingIdx && e.vaultRef.toLowerCase() === lower);
    };
    if (isRefTaken(finalRef)) {
      const domainSuffix = incomingBases[0] ? incomingBases[0].replace(/[^a-z0-9]+/g, '_') : '';
      let candidate = buildBoundedVaultRef(baseRef, domainSuffix || uuid().slice(0, 6));
      while (isRefTaken(candidate)) {
        candidate = buildBoundedVaultRef(baseRef, uuid().slice(0, 6));
      }
      finalRef = candidate;
    }

    const mergedPinned =
      matchedByDomainOnly && existing
        ? Array.from(new Set([...existing.pinnedDomains, ...normalizedPinned]))
        : normalizedPinned;
    const mergedFields: Record<string, string> =
      matchedByDomainOnly && existing ? { ...existing.fields } : {};
    for (const [k, v] of Object.entries(input.fields)) {
      const cleanKey = sanitizeVaultFieldKey(k);
      if (
        cleanKey &&
        typeof v === 'string' &&
        v.length > 0 &&
        (Object.prototype.hasOwnProperty.call(mergedFields, cleanKey) ||
          Object.keys(mergedFields).length < MAX_VAULT_FIELDS)
      ) {
        mergedFields[cleanKey] = v.slice(0, MAX_VAULT_FIELD_VALUE_LEN);
      }
    }
    // Never keep stale "Signed in directly (no password stored)" copy once a real password is saved on this entry!
    if (
      mergedFields.password &&
      mergedFields.signIn &&
      isNonSecretSignInStatus('signIn', mergedFields.signIn)
    ) {
      delete mergedFields.signIn;
    }

    const entry: VaultEntrySecret = {
      id: existing ? existing.id : `vault-${uuid().slice(0, 8)}`,
      label: cleanLabel,
      vaultRef: finalRef,
      pinnedDomains: mergedPinned,
      fields: mergedFields,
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
      const parsed = new URL(currentUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { ok: false, error: 'Autofill is only allowed on http:// or https:// websites.' };
      }
      hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    } catch {
      return { ok: false, error: 'Cannot verify website domain for autofill.' };
    }

    const domainAllowed =
      !strictPinning ||
      entry.pinnedDomains.some((rawPinned) => {
        const pinned = rawPinned.trim().toLowerCase().replace(/^\[|\]$/g, '');
        if (!pinned || isSharedMultiTenantDomain(pinned)) return false;
        if (isUnderMultiTenantPlatform(pinned) || isIP(pinned) !== 0) {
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

    if (!Object.prototype.hasOwnProperty.call(entry.fields, field)) {
      return { ok: false, error: `Field "${field}" not found in ${vaultRef}` };
    }
    const value = entry.fields[field];
    if (typeof value !== 'string') {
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
    // Normalize HTML &nbsp; / iOS narrow NBSP / thin spaces to regular ASCII spaces upfront so DOM/email
    // text scraped from bank or healthcare portals can NEVER bypass redaction patterns!
    let out = text.replace(VAULT_UNICODE_HSPACE_RE, ' ');
    let count = 0;

    const valueMap = new Map<string, string>();
    const strippedValueMap = new Map<string, string>();
    for (const entry of this.entries) {
      for (const [field, value] of Object.entries(entry.fields)) {
        if (isNonSecretSignInStatus(field, value)) continue;
        if (typeof value === 'string' && value.length >= 4) {
          const sealedToken = `[SEALED::${entry.vaultRef}.${field}]`;
          const normVal = value.replace(VAULT_UNICODE_HSPACE_RE, ' ');
          if (!valueMap.has(normVal)) valueMap.set(normVal, sealedToken);
          const mdStripped = normVal.replace(/[*_`]+/g, '');
          if (mdStripped.length >= 4 && !strippedValueMap.has(mdStripped)) {
            strippedValueMap.set(mdStripped, sealedToken);
          }
        }
      }
    }

    // Step 0: Redact wrapped multi-word secret assignments (e.g. **password: Blue Sky 2026**, `passphrase: ...`,
    // **password: *Blue* Sky 2026**, **pa_ss_word: ...**, 'password: ...') BEFORE single-token patterns.
    for (const { re, close } of VAULT_WRAPPED_SPAN_SPECS) {
      out = out.replace(re, (full, open: string, inner: string) => {
        const res = redactWrappedInnerValue(inner, valueMap, strippedValueMap);
        if (!res.matched) return full;
        count++;
        return `${open}${res.redacted}${close}`;
      });
    }
    out = out.replace(VAULT_SINGLE_QUOTED_SPAN_RE, (full, lead: string, inner: string) => {
      const res = redactWrappedInnerValue(inner, valueMap, strippedValueMap);
      if (!res.matched) return full;
      count++;
      return `${lead}'${res.redacted}'`;
    });

    // Step 1: Redact structured PII & unstored secrets BEFORE substring vault replacement so a 4-digit PIN ("4111")
    // or domain-matching username ("chase") can NEVER fragment a card, SSN, email, account, routing, or 2FA code!
    // Every separator quantifier is strictly bounded so adversarial inputs remain O(N) (zero ReDoS).
    const structuredPatterns: Array<[RegExp, string]> = [
      [/(^|[^A-Za-z0-9])(\d(?:[ \t\u00A0\u202F\u2011\u2212–—.*_`-]{0,4}\d){12,18})(?=$|[^A-Za-z0-9])/g, '[REDACTED_CARD]'],
      [
        /(^|[^A-Za-z0-9])(\d{3}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{2}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{4})(?=$|[^A-Za-z0-9])/g,
        '[REDACTED_SSN]',
      ],
      [
        /(^|[^A-Za-z0-9])((?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|(?:sk|rk)_{1,3}(?:live|test)_{1,3}[A-Za-z0-9]{12,}|gsk_{1,3}[A-Za-z0-9_-]{12,}|ghp_{1,3}[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|access-(?:sandbox|development|production)-[A-Za-z0-9-]{12,}|(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer(?:[ \t]{0,2}[:=][ \t]{0,3}|[ \t]{1,4})[A-Za-z0-9._/+=-]{12,}))/gi,
        '[REDACTED_TOKEN]',
      ],
      ...(opts?.preserveEmails
        ? ([] as Array<[RegExp, string]>)
        : ([
            [
              /(^|[^A-Za-z0-9._%+-])((?:[A-Za-z0-9._%+-][A-Za-z0-9._%+*_`-]{0,96}|\[SEALED::[^\[\]\n]{1,80}\])@(?:[A-Za-z0-9*_`-]{1,63}\.){1,6}[*_`]{0,3}[A-Za-z](?:[*_`]{0,3}[A-Za-z]){1,23})(?![A-Za-z])/g,
              '[REDACTED_EMAIL]',
            ],
          ] as Array<[RegExp, string]>)),
    ];

    for (const [re, fallbackToken] of structuredPatterns) {
      out = out.replace(re, (_full, lead: string, core: string) => {
        count++;
        const exactSealed = valueMap.get(core) || strippedValueMap.get(core.replace(/[*_`]+/g, ''));
        return `${lead}${exactSealed || fallbackToken}`;
      });
    }

    // Step 1a: Pre-Step-1b shadow pass for structured patterns (cards, SSNs, tokens, emails) so Markdown-decorated
    // 13-19 digit cards like `Card number: **4111** - **2222** - **3333** - **4444**` redact in ONE complete span
    // before Step 1b numeric patterns can partially slice them!
    const runStructuredShadowPass = (stripUnderscores: boolean) => {
      if (stripUnderscores ? !/[*_`]/.test(out) : !/[*`]/.test(out)) return;
      const { stripped, origIdx } = buildMarkdownStrippedShadow(out, stripUnderscores);
      const pendingSpans: Array<{ start: number; end: number; token: string }> = [];
      for (const [re, fallbackToken] of structuredPatterns) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(stripped)) !== null) {
          const core = m[2];
          if (!core || /^\[(?:REDACTED_|SEALED::)/.test(core)) continue;
          const valStart = m.index + m[1].length;
          const valEnd = valStart + core.length;
          if (valStart < 0 || valEnd > origIdx.length) continue;
          const start = origIdx[valStart];
          const end = origIdx[valEnd - 1] + 1;
          const exactSealed = valueMap.get(core) || strippedValueMap.get(core);
          pendingSpans.push({ start, end, token: exactSealed || fallbackToken });
        }
      }
      if (pendingSpans.length > 0) {
        pendingSpans.sort((a, b) => a.start - b.start || b.end - a.end);
        const merged: Array<{ start: number; end: number; token: string }> = [];
        for (const span of pendingSpans) {
          const prev = merged[merged.length - 1];
          if (prev && span.start < prev.end) {
            if (span.end > prev.end) prev.end = span.end;
            continue;
          }
          merged.push({ ...span });
        }
        for (let i = merged.length - 1; i >= 0; i--) {
          const span = merged[i];
          out = `${out.slice(0, span.start)}${span.token}${out.slice(span.end)}`;
          count++;
        }
      }
    };
    runStructuredShadowPass(false);
    runStructuredShadowPass(true);

    // Step 1b: Explicit & bare unstored bank/brokerage account/routing numbers, numeric & alphanumeric 2FA/OTP/PIN/CVV codes,
    // multi-word recovery phrases/passphrases, and explicit/multi-line secret assignments (every separator strictly bounded for O(N) runtime).
    const labeledSecretPatterns: Array<[RegExp, string]> = [
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:account|routing|card)[*_\`"'“”‘’\\]]{0,4}(?:[ \\t_-]{0,3}(?:#|no\\.?|number)[*_\`"'“”‘’\\]]{0,4}${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP})?|${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP})[*_\`"'“”‘’\\]]{0,4}${VAULT_VSEP_OPT}[*_\`"'“”‘’\\]]{0,4})(\\d[\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.*_\`-]{1,56}\\d)`,
          'gi'
        ),
        '[REDACTED_ACCOUNT]',
      ],
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:account|routing)[*_\`"'“”‘’\\]]{0,4}(?:[ \\t_-]{0,3}(?:#|no\\.?|number)[*_\`"'“”‘’\\]]{0,4}${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP})?|${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP})[*_\`"'“”‘’\\]]{0,4}${VAULT_VSEP_OPT}[*_\`"'“”‘’\\]]{0,4})((?=[A-Za-z0-9-]{0,19}\\d)[A-Za-z0-9][A-Za-z0-9-]{4,19})(?=$|[^A-Za-z0-9-])`,
          'gi'
        ),
        '[REDACTED_ACCOUNT]',
      ],
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:account|routing)[*_\`"'“”‘’\\]]{0,4}${VAULT_VSEP_REQ}[*_\`"'“”‘’\\]]{0,4})((?=(?:[A-Za-z-]{0,18}\\d){2})[A-Za-z0-9][A-Za-z0-9-]{4,19})(?=$|[^A-Za-z0-9-])`,
          'gi'
        ),
        '[REDACTED_ACCOUNT]',
      ],
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:account|routing|card)[*_\`"'“”‘’\\]]{0,4}${VAULT_VSEP_REQ}[*_\`"'“”‘’\\]]{0,4})(\\d(?:[ \\t\\u00A0\\u202F\\u2011\\u2212–—.*_\`-]{0,4}\\d){4,18})(?=$|[^A-Za-z0-9])`,
          'gi'
        ),
        '[REDACTED_ACCOUNT]',
      ],
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|(?:verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login|security)[ \\t_-]{1,3}code|otp|cvv|cvc|passcode|pin(?:[ \\t_-]{1,3}code)?)[*_\`"'“”‘’\\]]{0,4}${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP}[*_\`"'“”‘’\\]]{0,4}${VAULT_VSEP_OPT}|[ \\t]{0,3}#${VAULT_VSEP_OPT}|${VAULT_VSEP_REQ})[*_\`"'“”‘’\\]]{0,4})((?:[A-Z]{1,3}-)?\\d[\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.*_\`-]{1,32}\\d)`,
          'gi'
        ),
        '[REDACTED_CODE]',
      ],
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:(?:verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login|security)[ \\t_-]{1,3}code|otp)[*_\`"'“”‘’\\]]{0,4}${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${VAULT_NUM_ASSIGN_OP}[*_\`"'“”‘’\\]]{0,4}${VAULT_VSEP_OPT}|[ \\t]{0,3}#${VAULT_VSEP_OPT}|${VAULT_VSEP_REQ})[*_\`"'“”‘’\\]]{0,4})((?=[A-Za-z0-9-]{0,11}\\d)[A-Za-z0-9][A-Za-z0-9-]{3,11})(?=$|[^A-Za-z0-9-])`,
          'gi'
        ),
        '[REDACTED_CODE]',
      ],
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}phrase)[*_\`"'“”‘’\\]]{0,4}${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${VAULT_SOFT_ASSIGN_OP}(?:[*_\`"'“”‘’\\]]{1,4}${VAULT_VSEP_REQ}|${VAULT_VSEP_OPT}))((?!\\s|\\[(?:REDACTED_|SEALED::)|["'“‘\`*_])[^\\s\\r\\n.,;!?—–)\\]}<>][^\\r\\n.,;!?—–)\\]}<>]{1,119}(?=$|[\\r\\n.,;!?—–)\\]}<>]))`,
          'gi'
        ),
        '[REDACTED_SECRET]',
      ],
      [
        new RegExp(
          `(^|[^A-Za-z0-9])((?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|login)[ \\t_-]{1,3}code|otp|routing[ \\t_-]{0,3}(?:number|#|no\\.?)|account[ \\t_-]{0,3}(?:number|#|no\\.?)|api[ \\t_-]{0,3}key|secret(?:[ \\t_-]{0,3}key)?|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|bearer)[*_\`"'“”‘’\\]]{0,4}${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${VAULT_SOFT_ASSIGN_OP}(?:[*_\`"'“”‘’\\]]{1,4}${VAULT_VSEP_REQ}|[*_\\]]{1,3}(?=["'“‘\`_])|\`{1,2}(?=["'“‘*_])|["'”’](?=["'“‘\`*_])|${VAULT_VSEP_OPT}))((?!\\[(?:REDACTED_|SEALED::))(?:(?:"[^"\\n]{1,120}"|'(?:[^'\\n]|(?<=[A-Za-z])'(?=[A-Za-z])){1,120}'|“[^”\\n]{1,120}”|‘[^’\\n]{1,120}’|\`[^\`\\n]{1,120}\`|\\*\\*\\*(?:(?!\\*\\*\\*)[^\\n]){1,120}\\*\\*\\*|\\*(?:\\*\\*(?:(?!\\*\\*)[^\\n]){1,60}\\*\\*|[^*\\n]){1,120}(?<!\\*)\\*(?!\\*)|\\*\\*(?:(?!\\*\\*)[^\\n]){1,120}\\*\\*|_(?:__(?:(?!__)[^\\n]){1,60}__|[^_\\n]){1,120}(?<!_)_(?!_)|__(?:(?!__)[^\\n]){1,120}__)(?:[^\\s]{0,32}[^\\s.,;!?—–:/\\)\\]}<>])?(?=$|[\\s.,;!?—–:/\\)\\]}<>]|[*_]{1,3}(?=$|[\\s.,;!?—–:/\\)\\]}<>]))|(?![*_\`#>]{1,12}(?:\\s|$))[^\\s]{0,255}[^\\s.,;!?—–}]))`,
          'gi'
        ),
        '[REDACTED_SECRET]',
      ],
      [
        new RegExp(
          `(^|\\r?\\n)([ \\t]{0,32}(?:[-*•][ \\t]{1,3})?[*_\`"'“”‘’\\[]{0,4}(?:(?!(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\\b)[A-Za-z0-9'-]{1,20}[ \\t]{1,3}){0,2}(?:passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}phrase)${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,4}(?:\\r?\\n[ \\t]{0,32}){1,2})((?!(?:show|hide|forgot|reset|change|update|enter|type|confirm|verify|sign|log|continue|submit|required|optional|next|back|cancel|remember|use|keep|create|choose|new|current|old|saved|stored|safe|kept|locked|missing|forgotten|written)\\b|\\[(?:REDACTED_|SEALED::))[^\\r\\n.,;!?—–)\\]}<>]{2,120}(?=$|[\\r\\n.,;!?—–)\\]}<>]))`,
          'gi'
        ),
        '[REDACTED_SECRET]',
      ],
      [
        new RegExp(
          `(^|\\r?\\n)([ \\t]{0,32}(?:[-*•][ \\t]{1,3})?[*_\`"'“”‘’\\[]{0,4}(?:(?!(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\\b)[A-Za-z0-9'-]{1,20}[ \\t]{1,3}){0,2}(?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|api[ \\t_-]{0,3}key|secret[ \\t_-]{0,3}key|(?:access|refresh|auth|id)[ \\t_-]{0,3}token)${VAULT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,4}(?:\\r?\\n[ \\t]{0,32}){1,2})((?!(?:show|hide|forgot|reset|change|update|enter|type|confirm|verify|sign|log|continue|submit|required|optional|next|back|cancel|remember|use|keep|create|choose|new|current|old|your|my|the|a|an|is|was|will|must|should|cannot|can't)\\b|\\[(?:REDACTED_|SEALED::))(?:(?:"[^"\\n]{1,120}"|'(?:[^'\\n]|(?<=[A-Za-z])'(?=[A-Za-z])){1,120}'|“[^”\\n]{1,120}”|‘[^’\\n]{1,120}’|\`[^\`\\n]{1,120}\`|\\*\\*\\*(?:(?!\\*\\*\\*)[^\\n]){1,120}\\*\\*\\*|\\*(?:\\*\\*(?:(?!\\*\\*)[^\\n]){1,60}\\*\\*|[^*\\n]){1,120}(?<!\\*)\\*(?!\\*)|\\*\\*(?:(?!\\*\\*)[^\\n]){1,120}\\*\\*|_(?:__(?:(?!__)[^\\n]){1,60}__|[^_\\n]){1,120}(?<!_)_(?!_)|__(?:(?!__)[^\\n]){1,120}__)(?:[^\\s]{0,32}[^\\s.,;!?—–:/\\)\\]}<>])?(?=$|[\\s.,;!?—–:/\\)\\]}<>]|[*_]{1,3}(?=$|[\\s.,;!?—–:/\\)\\]}<>]))|(?![*_\`#>]{1,12}(?:\\s|$))[^\\s]{0,255}[^\\s.,;!?—–}]))`,
          'gi'
        ),
        '[REDACTED_SECRET]',
      ],
    ];
    for (const [re, labelToken] of labeledSecretPatterns) {
      out = out.replace(re, (full, lead: string, prefix: string, val: string) => {
        if (/^\[(?:REDACTED_|SEALED::)/.test(val)) return full;
        count++;
        const unquoted = val.replace(/^["'“‘`*_]+|["'”’`*_]+$/g, '');
        const exactSealed =
          valueMap.get(val) ||
          valueMap.get(unquoted) ||
          strippedValueMap.get(val.replace(/[*_`]+/g, '')) ||
          strippedValueMap.get(unquoted.replace(/[*_`]+/g, ''));
        return `${lead}${prefix}${exactSealed || labelToken}`;
      });
    }

    // Step 1c: Two-stage shadow pass on Markdown-stripped text:
    //   Stage A strips ONLY `*` and `` ` `` (preserving `_` so `**gsk_**...`, `**sk_live_**...`, `**ghp_**...`, `snake_case` keys match!),
    //   Stage B strips `*`, `_`, and `` ` `` (catching `_`-split keywords like `**acc_ount**`, `pa_ss_word`, `_123_-45-6789`).
    const runShadowPass = (stripUnderscores: boolean) => {
      if (stripUnderscores ? !/[*_`]/.test(out) : !/[*`]/.test(out)) return;
      const { stripped, origIdx } = buildMarkdownStrippedShadow(out, stripUnderscores);
      const pendingSpans: Array<{ start: number; end: number; token: string }> = [];
      for (const [re, fallbackToken] of structuredPatterns) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(stripped)) !== null) {
          const core = m[2];
          if (!core || /^\[(?:REDACTED_|SEALED::)/.test(core)) continue;
          const valStart = m.index + m[1].length;
          const valEnd = valStart + core.length;
          if (valStart < 0 || valEnd > origIdx.length) continue;
          const start = origIdx[valStart];
          const end = origIdx[valEnd - 1] + 1;
          const exactSealed = valueMap.get(core) || strippedValueMap.get(core);
          pendingSpans.push({ start, end, token: exactSealed || fallbackToken });
        }
      }
      for (const [re, labelToken] of labeledSecretPatterns) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(stripped)) !== null) {
          const val = m[3];
          if (!val || /^\[(?:REDACTED_|SEALED::)/.test(val)) continue;
          const valStart = m.index + m[1].length + m[2].length;
          const valEnd = valStart + val.length;
          if (valStart < 0 || valEnd > origIdx.length) continue;
          const rawStart = origIdx[valStart];
          const rawEnd = origIdx[valEnd - 1] + 1;
          const extended = extendSpanIfMarkdownWrapped(out, rawStart, rawEnd);
          const unquoted = val.replace(/^["'“‘`*_]+|["'”’`*_]+$/g, '');
          const exactSealed =
            valueMap.get(val) || valueMap.get(unquoted) || strippedValueMap.get(val) || strippedValueMap.get(unquoted);
          pendingSpans.push({ start: extended.start, end: extended.end, token: exactSealed || labelToken });
        }
      }
      if (pendingSpans.length > 0) {
        pendingSpans.sort((a, b) => a.start - b.start || b.end - a.end);
        const merged: Array<{ start: number; end: number; token: string }> = [];
        for (const span of pendingSpans) {
          const prev = merged[merged.length - 1];
          if (prev && span.start < prev.end) {
            if (span.end > prev.end) {
              prev.end = span.end;
              if (span.token !== '[REDACTED_SECRET]') {
                prev.token = span.token;
              }
            }
            continue;
          }
          merged.push({ ...span });
        }
        for (let i = merged.length - 1; i >= 0; i--) {
          const span = merged[i];
          out = `${out.slice(0, span.start)}${span.token}${out.slice(span.end)}`;
          count++;
        }
      }
    };
    runShadowPass(false);
    runShadowPass(true);

    // Step 2: Single-pass longest-first vault sealing (covering BOTH literal AND Markdown-split secrets like **Tulsa**#2026!
    // and *My_Pass*_99) with bounded pass-through skip for already-emitted [SEALED::...] / [REDACTED_...] tokens!
    const sortedValues = Array.from(valueMap.keys()).sort((a, b) => b.length - a.length);
    if (sortedValues.length > 0) {
      const secretPatterns = sortedValues.map(buildMarkdownSplitSecretPattern);
      const secretRe = new RegExp(
        `\\[(?:SEALED::[^\\[\\]\\n]{1,120}|REDACTED_[A-Z_]{1,40})\\]|${secretPatterns.join('|')}`,
        'g'
      );
      out = out.replace(secretRe, (match) => {
        if (match.startsWith('[SEALED::') || match.startsWith('[REDACTED_')) return match;
        count++;
        return valueMap.get(match) || strippedValueMap.get(match.replace(/[*_`]+/g, '')) || '[SEALED]';
      });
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
   * Side-effect-free scrubber for encrypted local persistence (e.g. .haven-activity.enc):
   * masks any stored vault secret values (>= 4 chars) AND their Markdown-split variants
   * in a single longest-first pass so a shorter username prefix can NEVER fragment a Markdown-split password!
   */
  scrubVaultSecretsOnly(text: string): string {
    if (!text) return '';
    const normalized = text.replace(VAULT_UNICODE_HSPACE_RE, ' ');
    const uniqueSecrets = new Set<string>();
    for (const entry of this.entries) {
      for (const [field, value] of Object.entries(entry.fields)) {
        if (typeof value === 'string' && value.length >= 4 && !isNonSecretSignInStatus(field, value)) {
          const normVal = value.replace(VAULT_UNICODE_HSPACE_RE, ' ');
          uniqueSecrets.add(normVal);
          const mdStripped = normVal.replace(/[*_`]+/g, '');
          if (mdStripped.length >= 4) {
            uniqueSecrets.add(mdStripped);
          }
        }
      }
    }
    const sorted = Array.from(uniqueSecrets).sort((a, b) => b.length - a.length);
    if (sorted.length === 0) return text;
    const secretRe = new RegExp(sorted.map(buildMarkdownSplitSecretPattern).join('|'), 'g');
    return normalized.replace(secretRe, '••••');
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
