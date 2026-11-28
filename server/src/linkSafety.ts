import dns from 'node:dns/promises';
import net from 'node:net';
import { normalizeBaseDomain } from './vault.js';

export type LinkSafetyVerdict =
  | 'not_safety_question'
  | 'high_risk_scam'
  | 'caution_shortener'
  | 'caution_risky_tld'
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
  { name: 'Citi', keywords: /\bcitibank\b|\bciti\b/i, hostTokens: ['citi', 'citibank'], officialDomains: ['citi.com', 'citibank.com', 'citigroup.com'] },
  { name: 'American Express', keywords: /\bamerican\s*express\b|\bamex\b/i, hostTokens: ['americanexpress', 'amex'], officialDomains: ['americanexpress.com', 'amex.com'] },
  { name: 'PayPal', keywords: /\bpaypal\b/i, hostTokens: ['paypal'], officialDomains: ['paypal.com', 'paypal.me'] },
  { name: 'Venmo', keywords: /\bvenmo\b/i, hostTokens: ['venmo'], officialDomains: ['venmo.com'] },
  {
    name: 'Amazon',
    keywords: /\bamazon\b/i,
    hostTokens: ['amazon', 'amzn'],
    officialDomains: [
      'amazon.com',
      'amazon.ca',
      'amazon.co.uk',
      'amazon.de',
      'amazon.fr',
      'amazon.es',
      'amazon.it',
      'amazon.co.jp',
      'amazon.com.au',
      'amzn.to',
    ],
  },
  { name: 'Apple', keywords: /\b(apple id|icloud|apple support|apple pay)\b/i, hostTokens: ['apple', 'icloud'], officialDomains: ['apple.com', 'icloud.com', 'apple.co'] },
  {
    name: 'Google',
    keywords: /\b(google account|gmail security|google pay)\b/i,
    hostTokens: ['google', 'gmail'],
    officialDomains: ['google.com', 'gmail.com', 'accounts.google.com', 'google.co.uk', 'google.ca'],
  },
  { name: 'Microsoft', keywords: /\bmicrosoft\b|\boutlook\b/i, hostTokens: ['microsoft', 'outlook', 'onedrive'], officialDomains: ['microsoft.com', 'live.com', 'outlook.com'] },
  { name: 'Netflix', keywords: /\bnetflix\b/i, hostTokens: ['netflix'], officialDomains: ['netflix.com'] },
  { name: 'Geek Squad', keywords: /\bgeek\s*squad\b/i, hostTokens: ['geeksquad'], officialDomains: ['bestbuy.com', 'geeksquad.com'] },
  { name: 'EZ-Pass / Road Tolls', keywords: /\b(e-?z\s*pass|fastrak|sunpass|txtag|ipass|unpaid toll)\b/i, hostTokens: ['ezpass', 'fastrak', 'sunpass', 'toll'], officialDomains: ['e-zpassiag.com', 'ezpassny.com', 'ezpassnj.com', 'bayareafastrak.org', 'sunpass.com', 'txtag.org', 'illinoistollway.com'] },
];

// Common real English dictionary words that happen to be Levenshtein distance 1 from short brands (chase/apple/google)
const COMMON_NON_BRAND_WORDS = new Set([
  'apply',
  'ample',
  'phase',
  'chasm',
  'chose',
  'chart',
  'charm',
  'chair',
  'chain',
  'cheap',
  'chafe',
  'share',
  'shade',
  'shape',
  'shale',
  'shake',
  'shame',
  'whale',
  'maple',
  'googol',
  'goggle',
  'goggles',
  'noodle',
  'poodle',
  'doodle',
  'boodle',
  'purchase',
  'pineapple',
  'citizen',
  'citizens',
  'citizensbank',
  'applebee',
  'applebees',
]);

// Well-known everyday publishers, retailers, & reference websites so Haven gives a clear, accurate answer
// without blindly web-scraping unrelated disambiguation snippets!
const WELL_KNOWN_EVERYDAY_SITES: Record<string, string> = {
  'nytimes.com': 'The New York Times',
  'wsj.com': 'The Wall Street Journal',
  'washingtonpost.com': 'The Washington Post',
  'npr.org': 'NPR (National Public Radio)',
  'bbc.com': 'BBC News',
  'bbc.co.uk': 'BBC',
  'apnews.com': 'The Associated Press',
  'reuters.com': 'Reuters',
  'cnn.com': 'CNN',
  'wikipedia.org': 'Wikipedia',
  'target.com': 'Target',
  'walmart.com': 'Walmart',
  'costco.com': 'Costco',
  'bestbuy.com': 'Best Buy',
  'homedepot.com': 'The Home Depot',
  'lowes.com': 'Lowe’s',
  'cvs.com': 'CVS Pharmacy',
  'walgreens.com': 'Walgreens',
  'mayoclinic.org': 'Mayo Clinic',
  'webmd.com': 'WebMD',
  'github.com': 'GitHub',
  'github.io': 'GitHub Pages (static website hosting by GitHub)',
  'youtube.com': 'YouTube',
  'linkedin.com': 'LinkedIn',
  'ebay.com': 'eBay',
  'etsy.com': 'Etsy',
  'airbnb.com': 'Airbnb',
  'expedia.com': 'Expedia',
  'united.com': 'United Airlines',
  'delta.com': 'Delta Air Lines',
  'aa.com': 'American Airlines',
  'southwest.com': 'Southwest Airlines',
  'citizensbank.com': 'Citizens Bank',
  'allbirds.com': 'Allbirds',
};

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
  /\b(is (?:this|that|it)[^?!]{0,70}\b(real|legit|legitimate|a scam|scam|fake|phishing|safe|trustworthy)|is\s+(?:https?:\/\/[^\s?!]+|[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:@[a-z0-9-]+(?:\.[a-z0-9-]+)+)?(?:\/[^\s?!]*)?)\s+(?:real|legit|legitimate|a scam|scam|fake|phishing|safe|trustworthy)|check if (?:this|that|it)[^?!]{0,70}\b(real|legit|legitimate|a scam|scam|fake|safe)|should i (?:click|tap|open|pay|reply|trust)|scam\?|real or (?:fake|scam)|phishing|smishing|got a (?:text|email|message|call|voicemail) saying|received a (?:text|email|message) saying|suspicious (?:text|email|link|message))\b/i;

const EXPLICIT_SCAM_PRESSURE_RE =
  /\b(gift\s*cards?|bitcoin\s*atm|crypto\s*atm|wire\s*(?:money|transfer)|zelle\s+(?:a stranger|to unlock)|anydesk|teamviewer|ultraviewer|held at customs|customs fee|redelivery fee|delivery fee|unpaid toll|toll violation|pay a (?:\$\d+|\d+\s*dollar|small) fee|verify (?:your|my) account (?:immediately|now|within \d+)|account (?:will be |has been )?(?:suspended|locked|closed|frozen)|final notice.*(?:click|tap|pay)|won a (?:prize|lottery|iphone|gift card))\b/i;

const PHISH_LURE_HOST_TOKENS =
  /(?:verify|secure|security|login|signin|account|billing|update|confirm|redelivery|delivery|parcel|customs|toll|unpaid|support|helpdesk|wallet|unlock|alert|suspend|claim|fee|refund)/i;

// Matches scheme-less @-obfuscated URLs like "chase.com@evil.xyz" (NOT normal emails like "alice@gmail.com"!)
const SCHEMELESS_AT_TRICK_RE =
  /\b(?:[a-z0-9-]+\.)+(?:com|org|net|gov|edu|co|us|uk|io)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\/[^\s)>"']*)?/gi;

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

export function extractUrlsAndDomains(text: string): {
  urls: string[];
  hosts: string[];
  baseDomains: string[];
  atTricks: Array<{ raw: string; realHost: string }>;
} {
  const atTricks: Array<{ raw: string; realHost: string }> = [];

  // Detect @-obfuscated URLs BOTH with and without https:// (e.g. "chase.com@evil.xyz" or "https://chase.com@evil.xyz")
  const withSchemeAt = text.match(/https?:\/\/[^/\s]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\/[^\s)>"']*)?/gi) || [];
  for (const m of withSchemeAt) {
    try {
      const parsed = new URL(m);
      atTricks.push({ raw: m, realHost: parsed.hostname.toLowerCase().replace(/^www\./, '') });
    } catch {
      // ignore
    }
  }
  for (const m of text.matchAll(SCHEMELESS_AT_TRICK_RE)) {
    const full = m[0];
    const realHost = (m[1] || '').toLowerCase().replace(/^www\./, '');
    if (realHost && !atTricks.some((t) => t.raw.includes(full))) {
      atTricks.push({ raw: full, realHost });
    }
  }

  const rawMatches =
    text.match(
      /https?:\/\/[^\s)>"']+|(?<![@\w/])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|gov|edu|io|co|us|uk|ca|de|fr|es|it|jp|au|ai|app|dev|me|tv|news|shop|store|bank|info|biz|xyz|top|click|ru|cc|tk|ml|ga|cf|gq|work|zip|mov|buzz|loan|rest|icu|cfd|sbs|ly|gy|gl|to|at)(?:\/[^\s)>"']*)?/gi
    ) || [];

  const urls: string[] = [];
  const hosts: string[] = [];
  const baseDomains: string[] = [];
  const seenHosts = new Set<string>();

  for (const raw of rawMatches) {
    const cleaned = raw.replace(/[.,!?;:]+$/, '');
    if (!cleaned) continue;
    // Skip decoy prefix if it was part of a scheme-less @-trick (e.g. "chase.com" in "chase.com@evil.xyz")
    if (atTricks.some((t) => t.raw.toLowerCase().startsWith(`${cleaned.toLowerCase()}@`))) {
      continue;
    }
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

  for (const trick of atTricks) {
    if (!seenHosts.has(trick.realHost)) {
      seenHosts.add(trick.realHost);
      hosts.push(trick.realHost);
      baseDomains.push(normalizeBaseDomain(trick.realHost));
      urls.push(trick.raw);
    }
  }

  return { urls, hosts, baseDomains, atTricks };
}

function isOfficialForBrand(host: string, base: string, brand: ProtectedBrand): boolean {
  return brand.officialDomains.some(
    (official) => host === official || host.endsWith(`.${official}`) || base === official
  );
}

/**
 * Multi-signal link & message safety analyzer.
 * NEVER flags normal/legitimate domains (nytimes.com, target.com, apply.com, phase.com, amazon.ca, paypal.me, etc.) as scams!
 * Only triggers `high_risk_scam` when concrete phishing, impersonation, homoglyph/typosquatting, or scam-pressure signals exist.
 */
export function analyzeLinkSafety(text: string): LinkSafetyAnalysis {
  const asksSafety = SAFETY_QUESTION_RE.test(text);
  const { urls, hosts, baseDomains, atTricks } = extractUrlsAndDomains(text);

  if (!asksSafety) {
    return { verdict: 'not_safety_question', urls, domains: baseDomains, reasons: [] };
  }

  const reasons: string[] = [];
  let matchedBrand: { name: string; officialDomains: string[] } | undefined;
  let hasShortener = false;
  let hasRiskyTldAlone = false;
  let allOfficialGovOrBrand = hosts.length > 0;
  const hasScamPressure = EXPLICIT_SCAM_PRESSURE_RE.test(text);

  // 0. Flag any @-obfuscated URL trick immediately (with or without https://!)
  for (const trick of atTricks) {
    reasons.push(
      `The link uses an **@** symbol trick to disguise the real website it opens (**${trick.realHost}**).`
    );
    allOfficialGovOrBrand = false;
  }

  // 1. Inspect every URL & host for concrete technical or impersonation red flags
  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i] || '';
    const base = baseDomains[i] || '';
    const tld = host.split('.').pop() || '';
    const sld = base.split('.')[0] || '';

    // Raw IP address URL
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || (/^\[?[0-9a-f:]+\]?$/i.test(host) && host.includes(':'))) {
      reasons.push(`It links directly to a raw IP address (**${host}**) instead of a real company website.`);
      allOfficialGovOrBrand = false;
    }

    // Punycode / IDN homograph attack
    if (host.includes('xn--')) {
      reasons.push(`The web address (**${host}**) uses hidden international characters (punycode), a common lookalike trick.`);
      allOfficialGovOrBrand = false;
    }

    // URL shortener
    if (URL_SHORTENERS.has(base) || URL_SHORTENERS.has(host)) {
      hasShortener = true;
      allOfficialGovOrBrand = false;
    }

    // Check brand impersonation / subdomain spoofing / typosquatting
    let matchedOfficialBrand = false;
    const isCommonWord = COMMON_NON_BRAND_WORDS.has(sld);
    const claimContext =
      hasScamPressure ||
      /\b(got a (?:text|email|message|call|voicemail)|received a (?:text|email|message)|from|sent me|claims? to be|pretending|verify|suspended|locked|package|delivery|redelivery|customs|refund|toll|alert|notice|billing|login|sign in)\b/i.test(
        text
      );

    for (const brand of PROTECTED_BRANDS) {
      if (isOfficialForBrand(host, base, brand)) {
        matchedOfficialBrand = true;
        matchedBrand = { name: brand.name, officialDomains: brand.officialDomains };
        continue;
      }

      const textMentionsBrand = brand.keywords.test(text);
      const hostSegments = host
        .split(/[.-]+/)
        .map((seg) => seg.replace(/\d+$/g, '').replace(/^\d+/g, ''))
        .filter(Boolean);
      const normSegments = hostSegments.map((s) => normalizeHomoglyphs(s));
      const hostContainsBrandToken = brand.hostTokens.some((tok) => {
        if (hostSegments.includes(tok) || normSegments.includes(tok)) return true;
        return (
          tok.length >= 4 &&
          PHISH_LURE_HOST_TOKENS.test(host) &&
          (host.includes(tok) || normalizeHomoglyphs(host).includes(tok)) &&
          !isCommonWord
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
      // Avoid flagging real everyday words like "apply.com" or "phase.com" as typosquats unless lure/homoglyph exists!
      const typosquat =
        homoglyphSpoof ||
        (!isCommonWord &&
          brand.officialDomains.some((official) => {
            const officialSld = official.split('.')[0];
            if (officialSld.length < 6) {
              // For short 5-letter brands (apple/chase), only match length-changing typos (appple/chasse) or lure context
              if (officialSld.length < 5) return false;
              const dist = levenshtein(normSld, officialSld);
              return dist === 1 && (sld.length !== officialSld.length || claimContext || PHISH_LURE_HOST_TOKENS.test(host));
            }
            const dist = levenshtein(normSld, officialSld);
            return dist >= 1 && dist <= (officialSld.length >= 8 ? 2 : 1);
          }));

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
        matchedBrand = { name: brand.name, officialDomains: brand.officialDomains };
        reasons.push(
          `The message mentions **${brand.name}**, but the link goes to **${base}** instead of **${brand.officialDomains[0]}**.`
        );
        allOfficialGovOrBrand = false;
      }
    }

    // High-abuse disposable TLD
    if (HIGH_ABUSE_TLDS.has(tld)) {
      allOfficialGovOrBrand = false;
      if (PHISH_LURE_HOST_TOKENS.test(host) || hasScamPressure || claimContext) {
        reasons.push(
          `The domain **${host}** uses a high-risk **.${tld}** ending commonly abused by scam texts and phishing pages.`
        );
      } else {
        hasRiskyTldAlone = true;
      }
    }

    // Hyphenated multi-word lure domain (e.g. secure-account-verify-alert.com)
    if ((host.match(/-/g) || []).length >= 2 && PHISH_LURE_HOST_TOKENS.test(host)) {
      allOfficialGovOrBrand = false;
      reasons.push(
        `The domain **${host}** chains urgent security/delivery words with hyphens, a classic phishing pattern.`
      );
    }

    // Official .gov / .edu / well-known everyday website with zero flags
    const isGovOrEdu = tld === 'gov' || tld === 'edu' || tld === 'mil';
    const wellKnownName = WELL_KNOWN_EVERYDAY_SITES[host] || WELL_KNOWN_EVERYDAY_SITES[base];
    if (!matchedOfficialBrand && !isGovOrEdu && !wellKnownName) {
      allOfficialGovOrBrand = false;
    }
  }

  // 2. Classic scam pressure even without a URL
  if (hasScamPressure) {
    reasons.push(
      'It uses classic scam tactics (urgent fee, customs/redelivery charge, unpaid toll, suspended account threat, gift card/wire/crypto request, or remote access).'
    );
  }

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

  if (hasRiskyTldAlone && hosts.length > 0) {
    const host = hosts[0];
    const tld = host.split('.').pop() || '';
    return {
      verdict: 'caution_risky_tld',
      urls,
      domains: baseDomains,
      reasons: [`Uses an uncommon .${tld} ending frequently abused by disposable scam sites.`],
      reply: [
        `**Be cautious with \`${host}\`.** It uses an uncommon **.${tld}** ending that is frequently used for short-lived scam pages (though some legitimate small sites use it too).`,
        '',
        '- Don’t enter passwords, credit cards, or personal details unless you personally know and trust who runs this site.',
        '- If this link came in an unexpected text or email, ignore it and go directly to the company’s official site instead.',
      ].join('\n'),
    };
  }

  if (allOfficialGovOrBrand && hosts.length > 0) {
    const primaryHost = hosts[0];
    const primaryBase = baseDomains[0] || primaryHost;
    const wellKnownName = WELL_KNOWN_EVERYDAY_SITES[primaryHost] || WELL_KNOWN_EVERYDAY_SITES[primaryBase];
    const orgNote = matchedBrand
      ? `**${primaryHost}** is an official **${matchedBrand.name}** domain.`
      : wellKnownName
        ? `**${primaryHost}** is the official website for **${wellKnownName}**.`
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
        '- If it arrived in an unexpected text or email, it’s still a good habit to type the site directly into your browser rather than tapping links in messages.',
      ].join('\n'),
    };
  }

  return {
    verdict: 'needs_review',
    urls,
    domains: baseDomains,
    reasons: [],
  };
}

/**
 * Strictly rejects private, loopback, link-local, CGNAT, multicast, or reserved IPv4/IPv6 addresses
 * so our server-side metadata check can NEVER be abused for blind SSRF against localhost or LAN!
 */
export function isPublicUnicastIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return false; // Link-local / cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return false; // Private 172.16.0.0/12
    if (a === 192 && b === 168) return false; // Private 192.168.0.0/16
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a >= 224) return false; // Multicast & reserved
    return true;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return false;
    if (clean.startsWith('::ffff:')) {
      return isPublicUnicastIp(clean.slice(7));
    }
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/i.test(clean)) return false; // ULA, link-local, multicast
    return true;
  }
  return false;
}

/**
 * SSRF-safe, non-browser domain metadata probe (DNS public-IP check + manual-redirect HTTPS HEAD only —
 * NEVER touches localhost/LAN IPs and NEVER executes page JS or loads cookies).
 */
export async function probeDomainMetadataSafely(domain: string): Promise<{
  resolves: boolean;
  publicIpSafe: boolean;
  httpsReachable: boolean;
  statusCode?: number;
  finalHost?: string;
}> {
  const cleanHost = domain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  if (!cleanHost || !/^[a-z0-9.-]+$/i.test(cleanHost) || cleanHost === 'localhost' || cleanHost.endsWith('.local')) {
    return { resolves: false, publicIpSafe: false, httpsReachable: false };
  }
  try {
    const records = await dns.lookup(cleanHost, { all: true });
    if (!records.length) {
      return { resolves: false, publicIpSafe: false, httpsReachable: false };
    }
    const allPublic = records.every((r) => isPublicUnicastIp(r.address));
    if (!allPublic) {
      return { resolves: true, publicIpSafe: false, httpsReachable: false };
    }
  } catch {
    return { resolves: false, publicIpSafe: false, httpsReachable: false };
  }

  try {
    // Use redirect: 'manual' so an adversarial server can NEVER 302-redirect our fetch into 127.0.0.1 / LAN!
    const res = await fetch(`https://${cleanHost}/`, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(4500),
      headers: { 'User-Agent': 'HavenSafetyCheck/1.0' },
    });
    let finalHost = cleanHost;
    const loc = res.headers.get('location');
    if (loc && res.status >= 300 && res.status < 400) {
      try {
        const nextUrl = new URL(loc, `https://${cleanHost}/`);
        const nextHost = nextUrl.hostname.toLowerCase().replace(/^www\./, '');
        if (nextUrl.protocol === 'https:' && nextHost) {
          finalHost = nextHost;
        }
      } catch {
        // ignore invalid redirect location
      }
    }
    return {
      resolves: true,
      publicIpSafe: true,
      httpsReachable: res.status < 500,
      statusCode: res.status,
      finalHost,
    };
  } catch {
    return { resolves: true, publicIpSafe: true, httpsReachable: false };
  }
}
