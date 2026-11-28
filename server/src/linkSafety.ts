import dns from 'node:dns/promises';
import { normalizeBaseDomain } from './vault.js';

export type LinkSafetyVerdict =
  | 'not_safety_question'
  | 'high_risk_scam'
  | 'caution_shortener'
  | 'official_verified'
  | 'needs_review';

export interface LinkSafetyAnalysis {
  verdict: LinkSafetyVerdict;
  urls: string[];
  domains: string[];
  reasons: string[];
  matchedBrand?: { name: string; officialDomains: string[] };
  reply?: string;
}

interface ProtectedBrand {
  name: string;
  keywords: RegExp;
  hostTokens: string[];
  officialDomains: string[];
}

const PROTECTED_BRANDS: ProtectedBrand[] = [
  { name: 'USPS', keywords: /\b(usps|postal service|post office)\b/i, hostTokens: ['usps', 'postal'], officialDomains: ['usps.com', 'usps.gov'] },
  { name: 'FedEx', keywords: /\bfedex\b/i, hostTokens: ['fedex'], officialDomains: ['fedex.com'] },
  { name: 'UPS', keywords: /\bups\b/i, hostTokens: ['ups'], officialDomains: ['ups.com'] },
  { name: 'DHL', keywords: /\bdhl\b/i, hostTokens: ['dhl'], officialDomains: ['dhl.com'] },
  { name: 'IRS', keywords: /\b(irs|internal revenue)\b/i, hostTokens: ['irs'], officialDomains: ['irs.gov'] },
  { name: 'Medicare', keywords: /\bmedicare\b/i, hostTokens: ['medicare'], officialDomains: ['medicare.gov'] },
  { name: 'Social Security (SSA)', keywords: /\b(social security|ssa)\b/i, hostTokens: ['ssa', 'socialsecurity'], officialDomains: ['ssa.gov'] },
  { name: 'Chase', keywords: /\bchase\b/i, hostTokens: ['chase'], officialDomains: ['chase.com', 'jpmorganchase.com'] },
  { name: 'Capital One', keywords: /\bcapital\s*one\b/i, hostTokens: ['capitalone'], officialDomains: ['capitalone.com'] },
  { name: 'Vanguard', keywords: /\bvanguard\b/i, hostTokens: ['vanguard'], officialDomains: ['vanguard.com'] },
  { name: 'Bank of America', keywords: /\bbank of america\b|\bbofa\b/i, hostTokens: ['bankofamerica', 'bofa'], officialDomains: ['bankofamerica.com', 'bofa.com'] },
  { name: 'Wells Fargo', keywords: /\bwells\s*fargo\b/i, hostTokens: ['wellsfargo'], officialDomains: ['wellsfargo.com'] },
  { name: 'Fidelity', keywords: /\bfidelity\b/i, hostTokens: ['fidelity'], officialDomains: ['fidelity.com'] },
  { name: 'Charles Schwab', keywords: /\bschwab\b/i, hostTokens: ['schwab'], officialDomains: ['schwab.com'] },
  { name: 'Citi', keywords: /\bcitibank\b|\bciti\b/i, hostTokens: ['citi', 'citibank'], officialDomains: ['citi.com', 'citibank.com'] },
  { name: 'American Express', keywords: /\bamerican\s*express\b|\bamex\b/i, hostTokens: ['americanexpress', 'amex'], officialDomains: ['americanexpress.com', 'amex.com'] },
  { name: 'PayPal', keywords: /\bpaypal\b/i, hostTokens: ['paypal'], officialDomains: ['paypal.com'] },
  { name: 'Venmo', keywords: /\bvenmo\b/i, hostTokens: ['venmo'], officialDomains: ['venmo.com'] },
  { name: 'Amazon', keywords: /\bamazon\b/i, hostTokens: ['amazon', 'amzn'], officialDomains: ['amazon.com', 'amzn.to', 'amazon.co.uk'] },
  { name: 'Apple', keywords: /\b(apple id|icloud|apple support|apple pay)\b/i, hostTokens: ['apple', 'icloud'], officialDomains: ['apple.com', 'icloud.com'] },
  { name: 'Google', keywords: /\b(google account|gmail security|google pay)\b/i, hostTokens: ['google', 'gmail'], officialDomains: ['google.com', 'gmail.com', 'accounts.google.com'] },
  { name: 'Microsoft', keywords: /\bmicrosoft\b|\boutlook\b/i, hostTokens: ['microsoft', 'outlook', 'onedrive'], officialDomains: ['microsoft.com', 'live.com', 'outlook.com'] },
  { name: 'Netflix', keywords: /\bnetflix\b/i, hostTokens: ['netflix'], officialDomains: ['netflix.com'] },
  { name: 'Geek Squad', keywords: /\bgeek\s*squad\b/i, hostTokens: ['geeksquad'], officialDomains: ['bestbuy.com', 'geeksquad.com'] },
  { name: 'EZ-Pass / Road Tolls', keywords: /\b(e-?z\s*pass|fastrak|sunpass|txtag|ipass|unpaid toll)\b/i, hostTokens: ['ezpass', 'fastrak', 'sunpass', 'toll'], officialDomains: ['e-zpassiag.com', 'ezpassny.com', 'ezpassnj.com', 'bayareafastrak.org', 'sunpass.com', 'txtag.org', 'illinoistollway.com'] },
];

const URL_SHORTENERS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'rb.gy',
  'ow.ly',
  'is.gd',
  'cutt.ly',
  'shorturl.at',
  'tiny.cc',
  'rebrand.ly',
  's.id',
]);

const HIGH_ABUSE_TLDS = new Set([
  'xyz',
  'top',
  'click',
  'tk',
  'ml',
  'ga',
  'cf',
  'gq',
  'zip',
  'mov',
  'work',
  'buzz',
  'loan',
  'rest',
  'icu',
  'cfd',
  'sbs',
  'xin',
  'vip',
]);

const SAFETY_QUESTION_RE =
  /\b(is (?:this|that|it)[^?!]{0,70}\b(real|legit|legitimate|a scam|scam|fake|phishing|safe|trustworthy)|is\s+(?:https?:\/\/[^\s?!]+|[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s?!]*)?)\s+(?:real|legit|legitimate|a scam|scam|fake|safe|trustworthy)|check if (?:this|that|it)[^?!]{0,70}\b(real|legit|legitimate|a scam|scam|fake|safe)|should i (?:click|tap|open|pay|reply|trust)|scam\?|real or (?:fake|scam)|phishing|smishing|got a (?:text|email|message|call|voicemail) saying|received a (?:text|email|message) saying|suspicious (?:text|email|link|message))\b/i;

const EXPLICIT_SCAM_PRESSURE_RE =
  /\b(gift\s*cards?|bitcoin\s*atm|crypto\s*atm|wire\s*(?:money|transfer)|zelle\s+(?:a stranger|to unlock)|anydesk|teamviewer|ultraviewer|held at customs|customs fee|redelivery fee|delivery fee|unpaid toll|toll violation|pay a (?:\$\d+|\d+\s*dollar|small) fee|verify (?:your|my) account (?:immediately|now|within \d+)|account (?:will be |has been )?(?:suspended|locked|closed|frozen)|final notice.*(?:click|tap|pay)|won a (?:prize|lottery|iphone|gift card))\b/i;

const PHISH_LURE_HOST_TOKENS =
  /(?:verify|secure|security|login|signin|account|billing|update|confirm|redelivery|delivery|parcel|customs|toll|unpaid|support|helpdesk|wallet|unlock|alert|suspend|claim)/i;

function normalizeHomoglyphs(input: string): string {
  return input
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'l')
    .replace(/3/g, 'e')
    .replace(/5/g, 's')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w');
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + cost);
      diag = tmp;
    }
  }
  return prev[b.length];
}

export function extractUrlsAndDomains(text: string): { urls: string[]; hosts: string[]; baseDomains: string[] } {
  const rawMatches =
    text.match(
      /https?:\/\/[^\s)>"']+|(?<![@\w/])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|gov|edu|io|co|us|uk|ca|ai|app|dev|me|tv|news|shop|store|bank|info|biz|xyz|top|click|ru|cc|tk|ml|ga|cf|gq|work|zip|mov|buzz|loan|rest|icu|cfd|sbs|ly|gy|gl|to|at)(?:\/[^\s)>"']*)?/gi
    ) || [];

  const urls: string[] = [];
  const hosts: string[] = [];
  const baseDomains: string[] = [];
  const seenHosts = new Set<string>();

  for (const raw of rawMatches) {
    const cleaned = raw.replace(/[.,!?;:]+$/, '');
    if (!cleaned) continue;
    urls.push(cleaned);
    let host = '';
    try {
      const parsed = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
      host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      host = cleaned.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
    }
    if (host && !seenHosts.has(host)) {
      seenHosts.add(host);
      hosts.push(host);
      baseDomains.push(normalizeBaseDomain(host));
    }
  }
  return { urls, hosts, baseDomains };
}

function isOfficialForBrand(host: string, base: string, brand: ProtectedBrand): boolean {
  return brand.officialDomains.some(
    (official) =>
      host === official ||
      host.endsWith(`.${official}`) ||
      base === official
  );
}

/**
 * Multi-signal link & message safety analyzer.
 * NEVER flags normal/legitimate domains (nytimes.com, stanford.edu, target.com, github.io, etc.) as scams!
 * Only triggers `high_risk_scam` when concrete phishing, brand impersonation, typosquatting, or scam-pressure signals exist.
 */
export function analyzeLinkSafety(text: string): LinkSafetyAnalysis {
  const asksSafety = SAFETY_QUESTION_RE.test(text);
  const { urls, hosts, baseDomains } = extractUrlsAndDomains(text);

  if (!asksSafety) {
    return { verdict: 'not_safety_question', urls, domains: baseDomains, reasons: [] };
  }

  const reasons: string[] = [];
  let matchedBrand: { name: string; officialDomains: string[] } | undefined;
  let hasShortener = false;
  let allOfficialGovOrBrand = hosts.length > 0;
  const hasScamPressure = EXPLICIT_SCAM_PRESSURE_RE.test(text);

  // 1. Inspect every URL & host for concrete technical or impersonation red flags
  for (let i = 0; i < urls.length; i++) {
    const rawUrl = urls[i];
    const host = hosts[i] || hosts[0] || '';
    const base = baseDomains[i] || baseDomains[0] || '';
    const tld = host.split('.').pop() || '';
    const sld = base.split('.')[0] || '';

    // Raw IP address URL
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || /^\[?[0-9a-f:]+\]?$/i.test(host) && host.includes(':')) {
      reasons.push(`It links directly to a raw IP address (**${host}**) instead of a real company website.`);
      allOfficialGovOrBrand = false;
    }

    // Punycode / IDN homograph attack
    if (host.includes('xn--')) {
      reasons.push(`The web address (**${host}**) uses hidden international characters (punycode), a common lookalike trick.`);
      allOfficialGovOrBrand = false;
    }

    // @-sign credential obfuscation (e.g., https://chase.com@evil.xyz)
    if (/^https?:\/\/[^/\s]+@[^/\s]+/i.test(rawUrl)) {
      reasons.push(`The link uses an **@** symbol trick to disguise the real website it opens (**${host}**).`);
      allOfficialGovOrBrand = false;
    }

    // URL shortener
    if (URL_SHORTENERS.has(base) || URL_SHORTENERS.has(host)) {
      hasShortener = true;
      allOfficialGovOrBrand = false;
    }

    // Check brand impersonation / subdomain spoofing / typosquatting
    let matchedOfficialBrand = false;
    for (const brand of PROTECTED_BRANDS) {
      if (isOfficialForBrand(host, base, brand)) {
        matchedOfficialBrand = true;
        matchedBrand = { name: brand.name, officialDomains: brand.officialDomains };
        continue;
      }

      const textMentionsBrand = brand.keywords.test(text);
      const claimContext =
        hasScamPressure ||
        /\b(got a (?:text|email|message|call|voicemail)|received a (?:text|email|message)|from|sent me|claims? to be|pretending|verify|suspended|locked|package|delivery|redelivery|customs|refund|toll|alert|notice|billing|login|sign in)\b/i.test(
          text
        );
      // Match brand tokens strictly on dot/hyphen/digit boundaries (so "purchase.com" NEVER matches "chase",
      // "citizensbank.com" NEVER matches "citi", and "pineapple.com" NEVER matches "apple"!)
      const hostSegments = host
        .split(/[.-]+/)
        .map((seg) => seg.replace(/\d+$/g, '').replace(/^\d+/g, ''))
        .filter(Boolean);
      const normSegments = hostSegments.map((s) => normalizeHomoglyphs(s));
      const hostContainsBrandToken = brand.hostTokens.some((tok) => {
        if (hostSegments.includes(tok) || normSegments.includes(tok)) return true;
        // Compound spoofed label like "paypalverify.com" or "uspsdelivery.xyz" or "wellsfargologin.top"
        return (
          tok.length >= 4 &&
          PHISH_LURE_HOST_TOKENS.test(host) &&
          (host.includes(tok) || normalizeHomoglyphs(host).includes(tok)) &&
          !/^(purchase|pineapple|citizen|citizens|citizensbank|citigroup|applebee|applebees|chasing)$/i.test(sld)
        );
      });
      const subdomainSpoof = brand.officialDomains.some(
        (official) =>
          (host.startsWith(`${official}.`) ||
            host.includes(`.${official}.`) ||
            host.startsWith(`${official}-`) ||
            host.includes(`.${official}-`)) &&
          !host.endsWith(`.${official}`) &&
          host !== official
      );
      const normSld = normalizeHomoglyphs(sld);
      const homoglyphSpoof = brand.officialDomains.some((official) => {
        const officialSld = official.split('.')[0];
        return officialSld.length >= 4 && normSld === officialSld && sld !== officialSld;
      });
      const typosquat =
        homoglyphSpoof ||
        brand.officialDomains.some((official) => {
          const officialSld = official.split('.')[0];
          if (officialSld.length < 5) return false;
          const dist = levenshtein(normSld, officialSld);
          return dist >= 1 && dist <= (officialSld.length >= 8 ? 2 : 1);
        });

      if (subdomainSpoof) {
        matchedBrand = { name: brand.name, officialDomains: brand.officialDomains };
        reasons.push(
          `The link tries to imitate **${brand.name}** in the address, but actually sends you to **${base}** instead of **${brand.officialDomains[0]}**.`
        );
        allOfficialGovOrBrand = false;
      } else if (hostContainsBrandToken || typosquat) {
        matchedBrand = { name: brand.name, officialDomains: brand.officialDomains };
        reasons.push(
          `**${host}** looks like a lookalike for **${brand.name}** — their real official website is **${brand.officialDomains[0]}**.`
        );
        allOfficialGovOrBrand = false;
      } else if (textMentionsBrand && claimContext && !hasShortener && base) {
        // Message claims to be from Brand X, yet links to an unrelated domain!
        matchedBrand = { name: brand.name, officialDomains: brand.officialDomains };
        reasons.push(
          `The message mentions **${brand.name}**, but the link goes to **${base}** instead of **${brand.officialDomains[0]}**.`
        );
        allOfficialGovOrBrand = false;
      }
    }

    // High-abuse disposable TLD combined with lure keywords or scam pressure
    if (HIGH_ABUSE_TLDS.has(tld)) {
      allOfficialGovOrBrand = false;
      if (PHISH_LURE_HOST_TOKENS.test(host) || hasScamPressure || /got a (?:text|email|message)|received a (?:text|email|message)|suspicious/i.test(text)) {
        reasons.push(
          `The domain **${host}** uses a high-risk **.${tld}** ending commonly abused by scam texts and phishing pages.`
        );
      }
    }

    // Hyphenated multi-word lure domain (e.g. secure-account-verify-alert.com)
    if ((host.match(/-/g) || []).length >= 2 && PHISH_LURE_HOST_TOKENS.test(host)) {
      allOfficialGovOrBrand = false;
      reasons.push(
        `The domain **${host}** chains urgent security/delivery words with hyphens, a classic phishing pattern.`
      );
    }

    // Official .gov / .edu domains with zero flags are verified official
    const isGovOrEdu = tld === 'gov' || tld === 'edu' || tld === 'mil';
    if (!matchedOfficialBrand && !isGovOrEdu) {
      allOfficialGovOrBrand = false;
    }
  }

  // 2. Classic scam pressure even without a URL (or with a shortener)
  if (hasScamPressure) {
    reasons.push(
      'It uses classic scam tactics (urgent fee, customs/redelivery charge, unpaid toll, suspended account threat, gift card/wire/crypto request, or remote access).'
    );
  }

  // Deduplicate reasons
  const uniqueReasons = Array.from(new Set(reasons));

  // 3. Verdict decision
  if (uniqueReasons.length > 0) {
    const officialHint = matchedBrand
      ? `Check directly on **${matchedBrand.name}’s** real website (**${matchedBrand.officialDomains[0]}**) or call the official number on your card/statement.`
      : 'Check directly by typing the company’s official website yourself or calling the number on the back of your card/statement.';
    return {
      verdict: 'high_risk_scam',
      urls,
      domains: baseDomains,
      reasons: uniqueReasons,
      matchedBrand,
      reply: [
        '**No — this shows clear signs of a scam.**',
        '',
        ...uniqueReasons.map((r) => `- ${r}`),
        '',
        '**What to do:**',
        '- **Do not tap the link** or enter any password, card, or personal info.',
        '- **Delete the message** right away.',
        `- ${officialHint}`,
      ].join('\n'),
    };
  }

  if (hasShortener) {
    return {
      verdict: 'caution_shortener',
      urls,
      domains: baseDomains,
      reasons: ['Uses a shortened link that hides the real destination website.'],
      reply: [
        `**Be careful — \`${baseDomains[0] || 'that link'}\` is a shortened link**, which hides the real website it leads to.`,
        '',
        '- If you weren’t expecting it from someone you know personally, **don’t tap it**.',
        '- If it claims to be from a bank, delivery carrier, or service you use, go straight to their official website or app instead.',
      ].join('\n'),
    };
  }

  if (allOfficialGovOrBrand && hosts.length > 0) {
    const primaryHost = hosts[0];
    const orgNote = matchedBrand
      ? `**${primaryHost}** is an official **${matchedBrand.name}** domain.`
      : primaryHost.endsWith('.gov')
        ? `**${primaryHost}** is an official U.S. government (\`.gov\`) website.`
        : primaryHost.endsWith('.edu')
          ? `**${primaryHost}** is an accredited educational (\`.edu\`) domain.`
          : `**${primaryHost}** is a verified official domain.`;
    return {
      verdict: 'official_verified',
      urls,
      domains: baseDomains,
      reasons: [],
      matchedBrand,
      reply: [
        `**Yes — the web address itself is legitimate.** ${orgNote}`,
        '',
        '- There are no lookalike, spoofing, or phishing red flags in this link.',
        '- If it came in an unexpected text or email, it’s still a good habit to type the site directly into your browser rather than tapping links in messages.',
      ].join('\n'),
    };
  }

  // Normal, clean, or unfamiliar domain (e.g. nytimes.com, target.com, allbirds.com, mikebrock03.github.io)
  // NEVER blindly scream "scam"! Let Haven safely inspect DNS/HTTPS metadata and answer truthfully.
  return {
    verdict: 'needs_review',
    urls,
    domains: baseDomains,
    reasons: [],
  };
}

/**
 * Lightweight, non-browser safe domain check (DNS + HEAD status only — never executes page JS or loads cookies).
 */
export async function probeDomainMetadataSafely(domain: string): Promise<{
  resolves: boolean;
  httpsReachable: boolean;
  statusCode?: number;
  finalHost?: string;
}> {
  const cleanHost = domain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  if (!cleanHost || !/^[a-z0-9.-]+$/i.test(cleanHost)) {
    return { resolves: false, httpsReachable: false };
  }
  let resolves = false;
  try {
    const addrs = await dns.lookup(cleanHost);
    resolves = Boolean(addrs?.address);
  } catch {
    return { resolves: false, httpsReachable: false };
  }
  try {
    const res = await fetch(`https://${cleanHost}/`, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(4500),
      headers: { 'User-Agent': 'HavenSafetyCheck/1.0' },
    });
    let finalHost = cleanHost;
    try {
      finalHost = new URL(res.url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      // ignore
    }
    return {
      resolves,
      httpsReachable: res.status < 500,
      statusCode: res.status,
      finalHost,
    };
  } catch {
    return { resolves, httpsReachable: false };
  }
}
