import net from 'node:net';
import { isPublicUnicastIp } from './linkSafety.js';
import { isUnsafeSecretMemory } from './memoryStore.js';
import type { InlineCitationMark, MessageCitation } from './types.js';

const MAX_CITATIONS_PER_MESSAGE = 12;
const MAX_MARKS_PER_MESSAGE = 24;
const MAX_IDS_PER_MARK = 4;
const MAX_URL_LENGTH = 2048;
const MAX_PRE_REDACT_CHARS = 120_000;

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
  'goo.gl',
  'amzn.to',
  'lnkd.in',
  'buff.ly',
  'dlvr.it',
  'v.gd',
  'bl.ink',
  'short.io',
  'mcaf.ee',
  'po.st',
]);

const INTERNAL_OR_REBINDING_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.localdomain',
  '.corp',
  '.intranet',
  '.onion',
  '.nip.io',
  '.sslip.io',
  '.xip.io',
  '.localtest.me',
];

/**
 * Authenticated personal app & financial portal hosts that must NEVER be surfaced as public web citations.
 */
const PRIVATE_PORTAL_HOSTS = new Set([
  'mail.google.com',
  'calendar.google.com',
  'drive.google.com',
  'docs.google.com',
  'sheets.google.com',
  'slides.google.com',
  'photos.google.com',
  'contacts.google.com',
  'myaccount.google.com',
  'accounts.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.yahoo.com',
  'icloud.com',
  'secure.chase.com',
  'secure01a.chase.com',
  'secure05c.chase.com',
  'dashboard.web.vanguard.com',
  'logon.vanguard.com',
  'personal.vanguard.com',
  'investor.vanguard.com',
  'myaccounts.capitalone.com',
  'verified.capitalone.com',
  'digital.fidelity.com',
  'nb.fidelity.com',
  'client.schwab.com',
  'onlinebanking.bankofamerica.com',
  'connect.secure.wellsfargo.com',
]);

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref_src',
  'ref_url',
  'igshid',
  'yclid',
  'gbraid',
  'wbraid',
]);

const FRIENDLY_PUBLISHERS: Record<string, string> = {
  // Government, tax, public services & reference
  'irs.gov': 'IRS',
  'ssa.gov': 'Social Security',
  'tsa.gov': 'TSA',
  'cdc.gov': 'CDC',
  'fda.gov': 'FDA',
  'nih.gov': 'NIH',
  'medlineplus.gov': 'MedlinePlus',
  'ncbi.nlm.nih.gov': 'PubMed / NIH',
  'pubmed.ncbi.nlm.nih.gov': 'PubMed',
  'medicare.gov': 'Medicare',
  'healthcare.gov': 'HealthCare.gov',
  'federalreserve.gov': 'Federal Reserve',
  'sec.gov': 'SEC',
  'consumerfinance.gov': 'CFPB',
  'bls.gov': 'BLS',
  'census.gov': 'U.S. Census',
  'travel.state.gov': 'U.S. State Dept.',
  'state.gov': 'U.S. State Dept.',
  'faa.gov': 'FAA',
  'fcc.gov': 'FCC',
  'ftc.gov': 'FTC',
  'epa.gov': 'EPA',
  'usda.gov': 'USDA',
  'va.gov': 'VA',
  'nhtsa.gov': 'NHTSA',
  'fueleconomy.gov': 'FuelEconomy.gov',
  'nps.gov': 'National Park Service',
  'recreation.gov': 'Recreation.gov',
  'weather.gov': 'National Weather Service',
  'noaa.gov': 'NOAA',
  'nasa.gov': 'NASA',
  'dmv.ca.gov': 'California DMV',
  'nyc.gov': 'NYC.gov',
  'gov.uk': 'GOV.UK',
  'service.gov.uk': 'GOV.UK',
  'usps.com': 'USPS',
  'ups.com': 'UPS',
  'fedex.com': 'FedEx',
  'dhl.com': 'DHL',
  'who.int': 'WHO',

  // Health & medical
  'mayoclinic.org': 'Mayo Clinic',
  'clevelandclinic.org': 'Cleveland Clinic',
  'hopkinsmedicine.org': 'Johns Hopkins',
  'health.harvard.edu': 'Harvard Health',
  'webmd.com': 'WebMD',
  'healthline.com': 'Healthline',
  'verywellhealth.com': 'Verywell Health',
  'verywellmind.com': 'Verywell Mind',
  'medicalnewstoday.com': 'Medical News Today',
  'drugs.com': 'Drugs.com',
  'goodrx.com': 'GoodRx',

  // Community, forums & developer sites
  'reddit.com': 'Reddit',
  'quora.com': 'Quora',
  'stackoverflow.com': 'Stack Overflow',
  'stackexchange.com': 'Stack Exchange',
  'superuser.com': 'Super User',
  'serverfault.com': 'Server Fault',
  'github.com': 'GitHub',
  'github.io': 'GitHub',
  'gitlab.com': 'GitLab',
  'news.ycombinator.com': 'Hacker News',
  'medium.com': 'Medium',
  'substack.com': 'Substack',
  'youtube.com': 'YouTube',
  'x.com': 'X',
  'twitter.com': 'X',
  'linkedin.com': 'LinkedIn',
  'instagram.com': 'Instagram',
  'facebook.com': 'Facebook',
  'tiktok.com': 'TikTok',
  'pinterest.com': 'Pinterest',
  'nextdoor.com': 'Nextdoor',
  'discord.com': 'Discord',
  'goodreads.com': 'Goodreads',

  // Cars & automotive
  'cargurus.com': 'CarGurus',
  'autotrader.com': 'AutoTrader',
  'autotrader.co.uk': 'AutoTrader',
  'cars.com': 'Cars.com',
  'kbb.com': 'Kelley Blue Book',
  'edmunds.com': 'Edmunds',
  'carfax.com': 'CARFAX',
  'carmax.com': 'CarMax',
  'carvana.com': 'Carvana',
  'truecar.com': 'TrueCar',
  'caranddriver.com': 'Car and Driver',
  'motortrend.com': 'MotorTrend',
  'motor1.com': 'Motor1',
  'thedrive.com': 'The Drive',
  'jalopnik.com': 'Jalopnik',
  'roadandtrack.com': 'Road & Track',
  'autoblog.com': 'Autoblog',
  'jdpower.com': 'J.D. Power',
  'iihs.org': 'IIHS',
  'aaa.com': 'AAA',
  'repairpal.com': 'RepairPal',
  'bringatrailer.com': 'Bring a Trailer',
  'carsandbids.com': 'Cars & Bids',

  // Real estate & home
  'zillow.com': 'Zillow',
  'redfin.com': 'Redfin',
  'realtor.com': 'Realtor.com',
  'trulia.com': 'Trulia',
  'apartments.com': 'Apartments.com',
  'homedepot.com': 'Home Depot',
  'lowes.com': "Lowe's",
  'ikea.com': 'IKEA',
  'wayfair.com': 'Wayfair',
  'thisoldhouse.com': 'This Old House',
  'bobvila.com': 'Bob Vila',

  // Shopping, reviews & local
  'amazon.com': 'Amazon',
  'amazon.co.uk': 'Amazon',
  'amazon.ca': 'Amazon',
  'walmart.com': 'Walmart',
  'target.com': 'Target',
  'costco.com': 'Costco',
  'bestbuy.com': 'Best Buy',
  'ebay.com': 'eBay',
  'ebay.co.uk': 'eBay',
  'etsy.com': 'Etsy',
  'rei.com': 'REI',
  'nordstrom.com': 'Nordstrom',
  'macys.com': "Macy's",
  'sephora.com': 'Sephora',
  'cvs.com': 'CVS',
  'walgreens.com': 'Walgreens',
  'consumerreports.org': 'Consumer Reports',
  'rtings.com': 'RTINGS',
  'trustpilot.com': 'Trustpilot',
  'bbb.org': 'BBB',
  'yelp.com': 'Yelp',

  // Travel, airlines & weather
  'tripadvisor.com': 'TripAdvisor',
  'expedia.com': 'Expedia',
  'booking.com': 'Booking.com',
  'airbnb.com': 'Airbnb',
  'vrbo.com': 'Vrbo',
  'kayak.com': 'KAYAK',
  'skyscanner.com': 'Skyscanner',
  'hotels.com': 'Hotels.com',
  'lonelyplanet.com': 'Lonely Planet',
  'thepointsguy.com': 'The Points Guy',
  'delta.com': 'Delta',
  'united.com': 'United',
  'aa.com': 'American Airlines',
  'southwest.com': 'Southwest',
  'alaskaair.com': 'Alaska Airlines',
  'jetblue.com': 'JetBlue',
  'amtrak.com': 'Amtrak',
  'accuweather.com': 'AccuWeather',
  'weather.com': 'The Weather Channel',
  'wunderground.com': 'Weather Underground',
  'flysfo.com': 'SFO Airport',

  // News, business & finance
  'npr.org': 'NPR',
  'bbc.com': 'BBC',
  'bbc.co.uk': 'BBC',
  'nytimes.com': 'New York Times',
  'wsj.com': 'WSJ',
  'washingtonpost.com': 'Washington Post',
  'apnews.com': 'AP News',
  'reuters.com': 'Reuters',
  'theguardian.com': 'The Guardian',
  'cbsnews.com': 'CBS News',
  'abcnews.go.com': 'ABC News',
  'nbcnews.com': 'NBC News',
  'foxnews.com': 'Fox News',
  'pbs.org': 'PBS',
  'cnn.com': 'CNN',
  'usatoday.com': 'USA Today',
  'latimes.com': 'LA Times',
  'sfchronicle.com': 'SF Chronicle',
  'theatlantic.com': 'The Atlantic',
  'economist.com': 'The Economist',
  'forbes.com': 'Forbes',
  'bloomberg.com': 'Bloomberg',
  'cnbc.com': 'CNBC',
  'ft.com': 'Financial Times',
  'businessinsider.com': 'Business Insider',
  'marketwatch.com': 'MarketWatch',
  'barrons.com': "Barron's",
  'morningstar.com': 'Morningstar',
  'finance.yahoo.com': 'Yahoo Finance',
  'yahoo.com': 'Yahoo',
  'nerdwallet.com': 'NerdWallet',
  'investopedia.com': 'Investopedia',
  'bankrate.com': 'Bankrate',
  'creditkarma.com': 'Credit Karma',
  'smartasset.com': 'SmartAsset',
  'fidelity.com': 'Fidelity',
  'vanguard.com': 'Vanguard',
  'schwab.com': 'Charles Schwab',

  // Tech, science, sports, food & entertainment
  'theverge.com': 'The Verge',
  'techcrunch.com': 'TechCrunch',
  'wired.com': 'WIRED',
  'arstechnica.com': 'Ars Technica',
  'cnet.com': 'CNET',
  'pcmag.com': 'PCMag',
  'tomsguide.com': "Tom's Guide",
  'tomshardware.com': "Tom's Hardware",
  'engadget.com': 'Engadget',
  'macrumors.com': 'MacRumors',
  '9to5mac.com': '9to5Mac',
  '9to5google.com': '9to5Google',
  'apple.com': 'Apple',
  'microsoft.com': 'Microsoft',
  'google.com': 'Google',
  'openai.com': 'OpenAI',
  'anthropic.com': 'Anthropic',
  'espn.com': 'ESPN',
  'espn.go.com': 'ESPN',
  'nfl.com': 'NFL',
  'nba.com': 'NBA',
  'mlb.com': 'MLB',
  'nhl.com': 'NHL',
  'ncaa.com': 'NCAA',
  'cbssports.com': 'CBS Sports',
  'foxsports.com': 'Fox Sports',
  'theathletic.com': 'The Athletic',
  'bleacherreport.com': 'Bleacher Report',
  'wikipedia.org': 'Wikipedia',
  'en.wikipedia.org': 'Wikipedia',
  'britannica.com': 'Britannica',
  'merriam-webster.com': 'Merriam-Webster',
  'imdb.com': 'IMDb',
  'rottentomatoes.com': 'Rotten Tomatoes',
  'metacritic.com': 'Metacritic',
  'spotify.com': 'Spotify',
  'allrecipes.com': 'Allrecipes',
  'seriouseats.com': 'Serious Eats',
  'bonappetit.com': 'Bon Appétit',
  'foodnetwork.com': 'Food Network',
  'epicurious.com': 'Epicurious',
  'simplyrecipes.com': 'Simply Recipes',
};

const GENERIC_CC_SLDS = new Set([
  'com',
  'co',
  'org',
  'or',
  'net',
  'ne',
  'gov',
  'govt',
  'go',
  'gob',
  'gouv',
  'edu',
  'ac',
  'sch',
  'mil',
  'nic',
  'gc',
]);

const US_STATE_CODES = new Set([
  'al', 'ak', 'az', 'ar', 'ca', 'co', 'ct', 'de', 'fl', 'ga',
  'hi', 'id', 'il', 'in', 'ia', 'ks', 'ky', 'la', 'me', 'md',
  'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv', 'nh', 'nj',
  'nm', 'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'ri', 'sc',
  'sd', 'tn', 'tx', 'ut', 'vt', 'va', 'wa', 'wv', 'wi', 'wy', 'dc',
]);

const MINOR_TITLE_WORDS = new Set(['and', 'of', 'the', 'for', 'in', 'on', 'to', 'by', 'at', 'a', 'or']);

const UPPERCASE_BRAND_WORDS = new Set([
  'hp', 'lg', 'ge', 'bp', 'va', 'ap', 'gq', 'ft', 'uk', 'us', 'eu', 'un', 'ny', 'la', 'sf', 'dc', 'vw',
  'nyc', 'bmw', 'dmv', 'gmc', 'hhs', 'hud', 'kfc', 'ups', 'dhl', 'ibm', 'amd', 'sap', 'mit', 'uci', 'nyu',
  'ucla', 'espn', 'cnet', 'noaa', 'nasa', 'usps', 'nhtsa', 'iihs', 'cfpb', 'rtings', 'bbb', 'aaa', 'rei',
  'cvs', 'irs', 'cdc', 'fda', 'nih', 'tsa', 'faa', 'fcc', 'ftc', 'epa', 'sec', 'bls', 'npr', 'bbc', 'cnn',
  'cbs', 'nbc', 'abc', 'pbs', 'wsj', 'nfl', 'nba', 'mlb', 'nhl', 'ncaa', 'who', 'usa',
]);

function isMultiPartPublicSuffix(parts: string[]): boolean {
  if (parts.length < 3) return false;
  const tld = parts[parts.length - 1];
  const secondLevel = parts[parts.length - 2];
  return tld.length === 2 && GENERIC_CC_SLDS.has(secondLevel);
}

function formatDomainBrandLabel(rawLabel: string): string {
  const words = rawLabel
    .split(/[-_]+/)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  if (words.length === 0) return '';
  return words
    .map((word, idx) => {
      if (idx > 0 && MINOR_TITLE_WORDS.has(word)) return word;
      if (UPPERCASE_BRAND_WORDS.has(word) || /^[bcdfghjklmnpqrstvwxz]{3,4}$/.test(word)) {
        return word.toUpperCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

const STOP_WORDS = new Set([
  'about', 'after', 'again', 'against', 'almost', 'alone', 'along', 'already', 'also', 'although',
  'always', 'among', 'another', 'around', 'because', 'before', 'being', 'below', 'between', 'both',
  'could', 'during', 'each', 'either', 'every', 'first', 'found', 'from', 'great', 'have', 'having',
  'here', 'however', 'into', 'just', 'know', 'large', 'last', 'later', 'least', 'less', 'like',
  'likely', 'little', 'made', 'make', 'many', 'maybe', 'might', 'more', 'most', 'much', 'must',
  'near', 'need', 'never', 'next', 'none', 'note', 'only', 'other', 'others', 'over', 'part',
  'people', 'right', 'said', 'same', 'several', 'should', 'show', 'since', 'small', 'some',
  'still', 'such', 'take', 'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they',
  'this', 'those', 'though', 'three', 'through', 'today', 'together', 'tonight', 'under', 'until',
  'very', 'want', 'well', 'were', 'what', 'when', 'where', 'which', 'while', 'will', 'with',
  'within', 'without', 'would', 'year', 'years', 'your', 'yours',
]);

const REDACTION_TOKEN_RE = /\[SEALED::[^\]]*\]|\[REDACTED_[A-Z0-9_]+\]/i;
const REDACTION_TOKEN_GLOBAL_RE = /\[SEALED::[^\]]*\]|\[REDACTED_[A-Z0-9_]+\]/gi;
const UNTRUSTED_FENCE_RE = /<\s*\/?\s*untrusted_external_context\b[^>]*>/gi;

const UNSURE_OR_ERROR_REPLY_RE =
  /^(?:i checked online, though|the websites i tried didn['’]t load|i couldn['’]t (?:find|confirm|verify)|couldn['’]t find|sorry,\s+i\s+(?:couldn['’]t|can['’]t)|i hit a brief connection hiccup)/i;

// Matches http(s) URLs allowing one level of balanced parentheses (e.g. Wikipedia `401(k)`, `Mercury_(planet)`).
const URL_BALANCED_PAREN_SRC = 'https?:\\/\\/(?:[^\\s()<>"\'\\]]|\\([^\\s()]*\\))+';

export interface ExtractedWebSource {
  url: string;
  canonicalUrl: string;
  title: string;
  domain: string;
  publisher: string;
  snippet?: string;
  /** Internal text used strictly for lexical fallback grounding — never persisted to client. */
  searchBlob: string;
  /** Harmony / tool result keys (e.g. "0", "1", "2") that directly map to this source. */
  cursorKeys: string[];
}

export interface GroqExtractedSources {
  sources: ExtractedWebSource[];
  cursorMap: Map<string, ExtractedWebSource>;
  urlMap: Map<string, ExtractedWebSource>;
}

export interface CitedTextResult {
  text: string;
  citations?: MessageCitation[];
  citationMarks?: InlineCitationMark[];
}

function trimOuterUrlPunctuation(rawUrl: string): string {
  let s = String(rawUrl || '')
    .trim()
    .replace(/^[<("']+/, '')
    .replace(/[>"'.,;:]+$/, '');
  // Strip trailing ')' ONLY when unbalanced so Wikipedia URLs like `.../401(k)` or `.../Mercury_(planet)` stay intact!
  while (s.endsWith(')')) {
    const opens = (s.match(/\(/g) || []).length;
    const closes = (s.match(/\)/g) || []).length;
    if (closes > opens) {
      s = s.slice(0, -1).replace(/[>"'.,;:]+$/, '');
    } else {
      break;
    }
  }
  return s;
}

function isSearchEngineSerpUrl(u: URL): boolean {
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const p = u.pathname.toLowerCase();
  if (
    /(?:^|\.)google\.[a-z.]{2,8}$/.test(host) &&
    (p === '/search' || p.startsWith('/search/') || p === '/url' || p.startsWith('/url/') || p === '/')
  ) {
    return true;
  }
  if (host === 'search.brave.com' || host === 'api.search.brave.com') return true;
  if (
    host === 'duckduckgo.com' ||
    host === 'html.duckduckgo.com' ||
    host === 'lite.duckduckgo.com' ||
    host === 'api.duckduckgo.com'
  ) {
    return true;
  }
  if (
    (host === 'bing.com' || host.endsWith('.bing.com')) &&
    (p === '/search' || p.startsWith('/search/') || p.startsWith('/ck/') || p === '/')
  ) {
    return true;
  }
  if (
    host === 'search.yahoo.com' ||
    host === 'r.search.yahoo.com' ||
    host.endsWith('.search.yahoo.com') ||
    host === 'mojeek.com' ||
    host === 'startpage.com' ||
    ((host === 'exa.ai' || host.endsWith('.exa.ai')) && (p === '/search' || p.startsWith('/search/') || p === '/'))
  ) {
    return true;
  }
  return false;
}

function isBlockedShortenerHost(bareHost: string): boolean {
  if (URL_SHORTENERS.has(bareHost)) return true;
  for (const shortener of URL_SHORTENERS) {
    if (bareHost.endsWith(`.${shortener}`)) return true;
  }
  return false;
}

function isPrivatePortalHost(bareHost: string): boolean {
  if (PRIVATE_PORTAL_HOSTS.has(bareHost)) return true;
  for (const portal of PRIVATE_PORTAL_HOSTS) {
    if (bareHost.endsWith(`.${portal}`)) return true;
  }
  if (/^mychart\./i.test(bareHost) || /\.mychart\./i.test(bareHost)) return true;
  if (
    /(?:^|\.)(?:onlinebanking|secure|logon|signin|login|myaccounts)\./i.test(bareHost) &&
    /(?:bank|chase|vanguard|fidelity|schwab|capitalone|wellsfargo|citi|amex|paypal)/i.test(bareHost)
  ) {
    return true;
  }
  return false;
}

const SENSITIVE_URL_PARAM_KEY_RE =
  /^(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|id[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|passcode|pwd|ssn|social[_-]?security|cvv|cvc|card[_-]?number|routing[_-]?number|account[_-]?number|session[_-]?token|authorization|bearer)$/i;

const SENSITIVE_URL_SECRET_TOKEN_RE =
  /(?:^|[^A-Za-z0-9_-])(?:sk-(?:live-|test-|proj-)?[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{16,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/;

const DASHED_SSN_RE = /(?:^|[^0-9])\d{3}-\d{2}-\d{4}(?=$|[^0-9])/;
const EMAIL_IN_URL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

function safeDecodeUriPart(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * URL-aware secret/PII check that blocks API keys, OAuth/JWT tokens, passwords, dashed SSNs,
 * and email addresses in query/fragment WITHOUT false-positiving on legitimate numeric public IDs
 * (such as 9-digit ESPN boxscore gameIds, NPR story IDs, or 13–19 digit SEC EDGAR accession numbers)
 * or unrelated short vault usernames.
 */
function hasSensitiveUrlContent(parsed: URL): boolean {
  for (const [k, v] of parsed.searchParams.entries()) {
    const decK = safeDecodeUriPart(k);
    const decV = safeDecodeUriPart(v);
    if (SENSITIVE_URL_PARAM_KEY_RE.test(decK)) return true;
    if (REDACTION_TOKEN_RE.test(decV) || SENSITIVE_URL_SECRET_TOKEN_RE.test(decV)) return true;
    if (DASHED_SSN_RE.test(decV) || EMAIL_IN_URL_RE.test(decV)) return true;
  }
  const decodedPath = safeDecodeUriPart(parsed.pathname);
  const decodedHash = safeDecodeUriPart(parsed.hash);
  if (
    REDACTION_TOKEN_RE.test(decodedPath) ||
    REDACTION_TOKEN_RE.test(decodedHash) ||
    SENSITIVE_URL_SECRET_TOKEN_RE.test(decodedPath) ||
    SENSITIVE_URL_SECRET_TOKEN_RE.test(decodedHash) ||
    DASHED_SSN_RE.test(decodedPath) ||
    DASHED_SSN_RE.test(decodedHash) ||
    EMAIL_IN_URL_RE.test(decodedHash)
  ) {
    return true;
  }
  // Check hash key=value params (e.g. `#access_token=...` or `#password=...`)
  if (decodedHash.length > 1) {
    const hashParams = new URLSearchParams(decodedHash.replace(/^#/, ''));
    for (const [hk, hv] of hashParams.entries()) {
      if (SENSITIVE_URL_PARAM_KEY_RE.test(hk)) return true;
      if (SENSITIVE_URL_SECRET_TOKEN_RE.test(hv) || DASHED_SSN_RE.test(hv) || EMAIL_IN_URL_RE.test(hv)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Strictly validates and normalizes a public web citation URL.
 * Rejects javascript:/data:/file: schemes, private/loopback/LAN/rebinding hosts, non-standard ports,
 * raw IP literals, numeric TLDs, embedded credentials, punycode lookalikes, URL shorteners (including
 * subdomains), high-abuse scam TLDs, search engine SERPs/redirectors, private authenticated portal
 * hosts, and URLs carrying sensitive credentials/tokens/PII — while preserving legitimate public
 * numeric IDs (ESPN boxscore IDs, NPR story IDs, SEC EDGAR filing paths, Wikipedia balanced parens).
 */
export function sanitizeCitationUrl(rawUrl: string): string | null {
  const trimmed = trimOuterUrlPunctuation(rawUrl);
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (REDACTION_TOKEN_RE.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return null;

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || !host.includes('.')) return null;
  if (host === 'localhost' || INTERNAL_OR_REBINDING_SUFFIXES.some((sfx) => host.endsWith(sfx))) {
    return null;
  }
  if (host.includes('xn--')) return null;
  if (host.startsWith('[') || net.isIP(host) !== 0 || !isValidPublicDomainHostname(host)) {
    return null;
  }

  const bareHost = host.replace(/^(?:www\.)+/, '');
  const tld = bareHost.split('.').pop() || '';
  if (!/^[a-z]{2,24}$/.test(tld) || HIGH_ABUSE_TLDS.has(tld)) return null;
  if (isBlockedShortenerHost(bareHost)) return null;
  if (isPrivatePortalHost(bareHost)) return null;
  if (isSearchEngineSerpUrl(parsed)) return null;
  if (hasSensitiveUrlContent(parsed)) return null;

  // Strip noisy ad/analytics tracking params while keeping meaningful query params
  const keysToDelete: string[] = [];
  parsed.searchParams.forEach((_val, key) => {
    const lk = key.toLowerCase();
    if (lk.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lk)) {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) {
    parsed.searchParams.delete(key);
  }

  const pctEncodeChar = (ch: string) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;

  // Percent-encode Markdown-breaking characters across pathname, search, AND hash so crafted untrusted URLs
  // (e.g. `/vehicledetail/123)[Phish](https://evil.com`, `?listingId=1234)[Phish](https://evil.com`, or
  // `#id=aaaa)[Phish](https://evil.com`) can NEVER break out of `[Label](url)` Markdown links!
  // In pathname, preserve clean single-level balanced parens like `/wiki/Apple_(disambiguation)` while
  // encoding unbalanced/nested parens or parens containing URL-like chars (`/`, `:`, `\`).
  if (/[()[\]<>'"]/.test(parsed.pathname)) {
    const rawPath = parsed.pathname.replace(/[[\]<>'"]/g, pctEncodeChar);
    const keepParen = new Set<number>();
    let openIdx = -1;
    let depth = 0;
    for (let i = 0; i < rawPath.length; i++) {
      const c = rawPath[i];
      if (c === '(') {
        depth += 1;
        if (depth === 1) openIdx = i;
        else openIdx = -1;
      } else if (c === ')') {
        if (depth === 1 && openIdx >= 0) {
          const inner = rawPath.slice(openIdx + 1, i);
          if (inner.length > 0 && /^[^\s()[\]<>'"/:\\]+$/.test(inner)) {
            keepParen.add(openIdx);
            keepParen.add(i);
          }
        }
        depth = Math.max(0, depth - 1);
        openIdx = -1;
      }
    }
    let safePath = '';
    for (let i = 0; i < rawPath.length; i++) {
      const c = rawPath[i];
      if ((c === '(' || c === ')') && !keepParen.has(i)) {
        safePath += pctEncodeChar(c);
      } else {
        safePath += c;
      }
    }
    parsed.pathname = safePath;
  }
  if (parsed.search && /[()[\]<>'"]/.test(parsed.search)) {
    parsed.search = parsed.search.replace(/[()[\]<>'"]/g, pctEncodeChar);
  }
  if (parsed.hash && /[()[\]<>'"]/.test(parsed.hash)) {
    parsed.hash = parsed.hash.replace(/[()[\]<>'"]/g, pctEncodeChar);
  }

  return parsed.toString();
}

/**
 * Extracts a coarse, privacy-safe city/region label suitable for external web search prompts,
 * stripping multi-word street addresses, house numbers, apartment/suite units, and ZIP codes
 * so a user's exact home street address NEVER leaks into third-party search engines.
 */
export function sanitizeExternalLocationLabel(
  rawLoc: string | null | undefined,
  redactFn?: (val: string) => string
): string | null {
  const raw = String(rawLoc || '').trim();
  if (!raw) return null;
  const redacted = redactFullTextBeforeSlice(raw, redactFn).replace(/\s+/g, ' ').trim();
  if (!redacted || REDACTION_TOKEN_RE.test(redacted) || isUnsafeSecretMemory(redacted, '')) {
    return null;
  }

  const streetSuffixRe =
    /(?:^|\s)(?:street|st|avenue|ave|boulevard|blvd|road|rd|drive|dr|lane|ln|way|court|ct|place|pl|terrace|ter|parkway|pkwy|circle|cir|trail|trl|highway|hwy|loop|plaza|plz|square|sq|alley|aly|run|pike|turnpike|tpke|expressway|expy|freeway|fwy)\.?(?:\s+(?:n|s|e|w|ne|nw|se|sw|north|south|east|west))?$/i;
  const unitOrBoxRe = /\b(?:apt|apartment|suite|ste|unit|floor|fl|bldg|building|rm|room|p\.?\s*o\.?\s*box)\b/i;

  const safeSegments: string[] = [];
  for (const rawSeg of redacted.split(',')) {
    // Strip trailing US ZIP code (e.g. "CA 94110" -> "CA", "94110-1234" -> "") before checking digits
    const seg = rawSeg
      .replace(/\b\d{5}(?:-\d{4})?\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!seg) continue;
    // Drop any segment containing digits (street numbers, unit numbers, coordinates), apartment/PO Box keywords, or street suffixes
    if (/\d/.test(seg) || unitOrBoxRe.test(seg) || streetSuffixRe.test(seg)) {
      continue;
    }
    safeSegments.push(seg);
  }

  const joined = safeSegments.join(', ').trim();
  if (!joined || joined.length < 2 || joined.length > 80) return null;
  if (REDACTION_TOKEN_RE.test(joined) || EMAIL_IN_URL_RE.test(joined)) return null;
  return joined;
}

function isValidPublicDomainHostname(host: string): boolean {
  if (!/^[a-z0-9.-]+$/.test(host)) return false;
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return false;
  }
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) return false;
  if (/^\d+(?:\.\d+)+$/.test(host)) return false;
  if (net.isIP(host) !== 0 && !isPublicUnicastIp(host)) return false;
  return true;
}

const ANCHORED_SPA_ITEM_HASH_RE =
  /^#(?:(?:id|listing|item|vehicle|vdp)=[a-z0-9._~%-]{4,128}|\/(?:car|vehicle|listing|item|detail|product)\/[a-z0-9._~/%-]{2,128})$/i;

export function canonicalizeCitationUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '/';
    const search = u.searchParams.toString();
    // Preserve ONLY strictly anchored SPA item deep-link hashes so individual listings stay distinct
    // while rejecting any crafted hash containing Markdown breakout chars or arbitrary suffixes!
    const hash = u.hash && ANCHORED_SPA_ITEM_HASH_RE.test(u.hash) ? u.hash : '';
    return `${host}${pathname}${search ? `?${search}` : ''}${hash}`;
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/+$/, '');
  }
}

/**
 * General-purpose classifier distinguishing an individual item/listing detail URL
 * (vehicle detail page, classifieds post, apartment/home page, product page, SPA #id= deep link)
 * from a broad search-results, category, or homepage URL so Haven never disguises a general
 * search page as a direct link to one specific item.
 */
export function isDirectItemListingUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const p = u.pathname.toLowerCase().replace(/\/+$/, '') || '/';
    const q = u.search.toLowerCase();
    const h = u.hash;

    // 1. Anchored SPA deep-link item hashes (e.g. #id=1FzYhtjuQlvPCeltD33oMLg%3D%3D, #/vehicle/12345)
    if (h && ANCHORED_SPA_ITEM_HASH_RE.test(h)) {
      return true;
    }

    // 2. Explicit item/listing ID query param (e.g. ?listingId=12345, ?vdp=...)
    if (/[?&](?:listing_?id|vehicle_?id|item_?id|ad_?id|sku|vdp)=[a-z0-9._~%-]{4,}/i.test(q)) {
      return true;
    }

    // 3. Definite direct detail paths across all categories (checked before broad category exclusion
    //    ONLY for unambiguous item-ID / detail routes such as /cars-for-sale/vehicle/723456789)
    //    ISO 3779 17-char VIN requires: valid VIN alphabet (no I/O/Q), at least 1 digit in positions 1-11,
    //    at least 1 letter, and 4 trailing serial digits (rejecting English+year slugs like searchresults2026).
    const isoVinPattern =
      '(?=[a-hj-npr-z0-9]{17}(?:[/?&#]|$))(?=[a-hj-npr-z0-9]{0,10}\\d)(?=[a-hj-npr-z0-9]*[a-hj-npr-z])[a-hj-npr-z0-9]{13}\\d{4}';
    if (
      new RegExp(
        `\\/(?:vehicledetail\\/[^/]+|vehicle\\/details\\/[^/]+|vehicle\\/\\d{5,}|vehicle\\/${isoVinPattern}(?:\\/|$)|[a-z]{3,4}\\/d\\/[^/]+|view\\/d\\/[^/]+|homedetails\\/[^/]+|realestateandhomes-detail\\/[^/]+|home\\/\\d{4,}|dp\\/[a-z0-9]{8,}|ip\\/[^/]+\\/\\d+|itm\\/\\d{6,}|rooms\\/\\d{4,}|(?:inventory|auto)\\/(?:used|new|certified)-(?:19\\d\\d|20\\d\\d)-(?!cars(?:\\/|$)|vehicles(?:\\/|$)|inventory(?:\\/|$))[^/]+|vdp\\/\\d{4,}|cars\\/link|classifieds\\/[^/]+\\/\\d+|details\\/\\d+|jobs\\/view\\/\\d+)`,
        'i'
      ).test(p)
    ) {
      return true;
    }

    // 4. Standalone 17-character ISO 3779 VIN segment or ?vin=/id= param (strictly rejects plain English words & searchresults2026)
    if (new RegExp(`(?:\\/|[?&](?:vin|id)=)${isoVinPattern}(?:[/?&#]|$)`, 'i').test(`${p}${q}`)) {
      return true;
    }

    // 5. Exclude general search / category / browse / homepage URLs BEFORE softer slug heuristics
    if (
      p === '/' ||
      /(?:^|\/)(?:search|shopping\/results|cars-for-sale|used[_-]cars|new[_-]cars|for-sale|browse|category|categories|results|find-a-car|vdp-search)(?:\/|$)/i.test(
        p
      )
    ) {
      return false;
    }

    // 6. Item slug paths requiring concrete item identifiers (excluding generic category slugs like /car/used-cars or /product/search)
    const genericSubSlugRe = /(?:^|\/)(?:search|browse|category|categories|all|index|used|new|used-cars|new-cars|deals|cheap|best|compare|top|near-me)(?:\/|$)/i;
    if (
      !genericSubSlugRe.test(p) &&
      /\/(?:car|product|item|listing|property|hotel|vdp)\/[^/]*\d[^/]*/i.test(p)
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

export function extractDisplayDomain(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^(?:www\.)+/, '').replace(/\.+$/, '');
  } catch {
    return '';
  }
}

export function getFriendlyPublisherName(domain: string): string {
  const clean = domain.toLowerCase().replace(/^(?:www\.)+/, '').replace(/\.+$/, '').trim();
  if (!clean) return 'Web source';
  if (FRIENDLY_PUBLISHERS[clean]) return FRIENDLY_PUBLISHERS[clean];
  const parts = clean.split('.').filter(Boolean);
  for (let i = 1; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join('.');
    if (FRIENDLY_PUBLISHERS[suffix]) return FRIENDLY_PUBLISHERS[suffix];
  }
  if (parts.length < 2) return clean;

  const tld = parts[parts.length - 1];
  const secondLevel = parts[parts.length - 2];

  // US state .gov portals like `parks.wa.gov` -> `WA Parks`, `dmv.tx.gov` -> `TX DMV`
  if ((tld === 'gov' || tld === 'us') && parts.length >= 3 && US_STATE_CODES.has(secondLevel)) {
    const rawAgency = parts[parts.length - 3];
    const agencyLabel = formatDomainBrandLabel(rawAgency);
    if (agencyLabel) {
      return `${secondLevel.toUpperCase()} ${agencyLabel}`;
    }
  }

  const brandSegment = isMultiPartPublicSuffix(parts)
    ? parts[parts.length - 3]
    : secondLevel;

  const formatted = formatDomainBrandLabel(brandSegment);
  return formatted.length >= 2 ? formatted : clean;
}

function redactFullTextBeforeSlice(raw: string, redactFn?: (val: string) => string): string {
  const unclipped = String(raw || '').slice(0, MAX_PRE_REDACT_CHARS).replace(UNTRUSTED_FENCE_RE, ' ');
  return redactFn ? redactFn(unclipped) : unclipped;
}

function stripFragmentMarkup(redacted: string): string {
  return redacted
    .replace(/<[^>]+>/g, ' ')
    .replace(new RegExp(`\\[([^\\]]+)\\]\\(${URL_BALANCED_PAREN_SRC}\\)`, 'g'), '$1')
    .replace(/【[^】]*】/g, ' ')
    .replace(REDACTION_TOKEN_GLOBAL_RE, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeCitationTitle(
  rawTitle: string | undefined,
  domain: string,
  publisher: string,
  redactFn?: (val: string) => string
): string {
  // Always redact FULL string BEFORE any stripping or slicing
  const redacted = redactFullTextBeforeSlice(rawTitle || '', redactFn);
  const cleaned = stripFragmentMarkup(redacted);
  if (!cleaned || cleaned.length < 2 || /^https?:\/\//i.test(cleaned)) {
    return publisher || domain || 'Web source';
  }
  if (isUnsafeSecretMemory(cleaned, '')) {
    return publisher || domain || 'Web source';
  }
  if (cleaned.length <= 110) return cleaned;
  const clipped = cleaned.slice(0, 109).replace(/\s+\S*$/, '').trim();
  return `${clipped || cleaned.slice(0, 108)}…`;
}

export function sanitizeCitationSnippet(
  rawSnippet: string | undefined,
  redactFn?: (val: string) => string
): string | undefined {
  if (!rawSnippet) return undefined;
  // Always redact FULL string BEFORE any stripping or slicing
  const redacted = redactFullTextBeforeSlice(rawSnippet, redactFn);
  const cleaned = stripFragmentMarkup(redacted);
  if (!cleaned || cleaned.length < 12) return undefined;
  if (isUnsafeSecretMemory(cleaned, '')) return undefined;
  if (cleaned.length <= 180) return cleaned;
  const clipped = cleaned.slice(0, 179).replace(/\s+\S*$/, '').trim();
  return `${clipped || cleaned.slice(0, 178)}…`;
}

function firstMeaningfulExcerpt(redactedText: string): string {
  const lines = String(redactedText || '')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-•*]|\d+\.)\s+/, '').trim())
    .filter((l) => l.length >= 24 && !/^(?:menu|search|sign in|log in|subscribe|cookie|privacy policy)/i.test(l));
  return lines.slice(0, 2).join(' ');
}

function preferHttpsUrl(existingUrl: string, candidateUrl: string): string {
  if (existingUrl.startsWith('http://') && candidateUrl.startsWith('https://')) {
    return candidateUrl;
  }
  return existingUrl;
}

/**
 * Converts a list of raw web pages (from Playwright, ESPN, RSS, Wikipedia, Brave, DDG)
 * into clean deduplicated ExtractedWebSource objects.
 * Always redacts full text BEFORE excerpting or slicing!
 */
export function buildSourcesFromPages(
  pages: Array<{ url: string; title?: string; text?: string; snippet?: string }>,
  redactFn?: (val: string) => string,
  maxSources = MAX_CITATIONS_PER_MESSAGE
): ExtractedWebSource[] {
  const cap = Math.max(1, Math.min(24, Number(maxSources) || MAX_CITATIONS_PER_MESSAGE));
  const byCanonical = new Map<string, ExtractedWebSource>();
  const ordered: ExtractedWebSource[] = [];

  for (const page of pages) {
    const safeUrl = sanitizeCitationUrl(page.url);
    if (!safeUrl) continue;
    const canonicalUrl = canonicalizeCitationUrl(safeUrl);
    const domain = extractDisplayDomain(safeUrl);
    const publisher = getFriendlyPublisherName(domain);
    const title = sanitizeCitationTitle(page.title, domain, publisher, redactFn);

    // Redact FULL page text / snippet BEFORE any excerpt selection or slicing!
    const redactedFullText = page.text ? redactFullTextBeforeSlice(page.text, redactFn) : '';
    const snippetSource = page.snippet
      ? redactFullTextBeforeSlice(page.snippet, redactFn)
      : firstMeaningfulExcerpt(redactedFullText);
    const snippet = sanitizeCitationSnippet(snippetSource);
    const safeBlob = stripFragmentMarkup(`${title} ${snippet || ''} ${redactedFullText.slice(0, 1600)}`);

    const existing = byCanonical.get(canonicalUrl);
    if (existing) {
      existing.url = preferHttpsUrl(existing.url, safeUrl);
      if ((existing.title === existing.publisher || existing.title === existing.domain) && title !== publisher && title !== domain) {
        existing.title = title;
      }
      if (!existing.snippet && snippet) {
        existing.snippet = snippet;
      }
      if (safeBlob.length > existing.searchBlob.length) {
        existing.searchBlob = safeBlob;
      }
      continue;
    }

    const src: ExtractedWebSource = {
      url: safeUrl,
      canonicalUrl,
      title,
      domain,
      publisher,
      ...(snippet ? { snippet } : {}),
      searchBlob: safeBlob,
      cursorKeys: [],
    };
    byCanonical.set(canonicalUrl, src);
    ordered.push(src);
    if (ordered.length >= cap) break;
  }

  return ordered;
}

function parseNonNegativeCursor(raw: unknown): string | undefined {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    return String(raw);
  }
  if (typeof raw === 'string' && /^\d{1,3}$/.test(raw.trim())) {
    return raw.trim();
  }
  return undefined;
}

/**
 * Extracts verified public web sources and Harmony cursor mappings from Groq's `executed_tools` array.
 * Handles all known Groq `browser_search` shapes: `search_results.results`, `results`, `arguments`,
 * `{ type: 'function', name: 'browser.search' }`, and Harmony text/JSON `output` strings.
 */
export function extractSourcesFromGroqExecutedTools(
  executedTools: unknown,
  redactFn?: (val: string) => string
): GroqExtractedSources {
  const sources: ExtractedWebSource[] = [];
  const cursorMap = new Map<string, ExtractedWebSource>();
  const urlMap = new Map<string, ExtractedWebSource>();

  if (!Array.isArray(executedTools) || executedTools.length === 0) {
    return { sources, cursorMap, urlMap };
  }

  const registerSource = (
    rawUrl: string,
    rawTitle: string | undefined,
    rawSnippet: string | undefined,
    rawBody: string | undefined,
    cursorKey?: string
  ): ExtractedWebSource | null => {
    const safeUrl = sanitizeCitationUrl(rawUrl);
    if (!safeUrl) return null;
    const canonicalUrl = canonicalizeCitationUrl(safeUrl);
    const domain = extractDisplayDomain(safeUrl);
    const publisher = getFriendlyPublisherName(domain);
    const title = sanitizeCitationTitle(rawTitle, domain, publisher, redactFn);

    // Always redact FULL body/snippet BEFORE slicing or excerpting!
    const redactedBody = rawBody ? redactFullTextBeforeSlice(rawBody, redactFn) : '';
    const redactedSnippet = rawSnippet ? redactFullTextBeforeSlice(rawSnippet, redactFn) : '';
    const snippet = sanitizeCitationSnippet(redactedSnippet || firstMeaningfulExcerpt(redactedBody));
    const blob = stripFragmentMarkup(`${title} ${snippet || ''} ${redactedBody.slice(0, 1600)}`);

    let entry = urlMap.get(canonicalUrl);
    if (entry) {
      entry.url = preferHttpsUrl(entry.url, safeUrl);
      if ((entry.title === entry.publisher || entry.title === entry.domain) && title !== publisher && title !== domain) {
        entry.title = title;
      }
      if (!entry.snippet && snippet) entry.snippet = snippet;
      if (blob.length > entry.searchBlob.length) entry.searchBlob = blob;
    } else {
      if (sources.length >= MAX_CITATIONS_PER_MESSAGE) {
        return null;
      }
      entry = {
        url: safeUrl,
        canonicalUrl,
        title,
        domain,
        publisher,
        ...(snippet ? { snippet } : {}),
        searchBlob: blob,
        cursorKeys: [],
      };
      sources.push(entry);
      urlMap.set(canonicalUrl, entry);
    }

    const safeCursor = parseNonNegativeCursor(cursorKey);
    if (safeCursor !== undefined) {
      if (!entry.cursorKeys.includes(safeCursor)) {
        entry.cursorKeys.push(safeCursor);
      }
      if (!cursorMap.has(safeCursor)) {
        cursorMap.set(safeCursor, entry);
      }
    }
    return entry;
  };

  const ingestResultArray = (arr: unknown): number => {
    if (!Array.isArray(arr)) return 0;
    let added = 0;
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const url = typeof rec.url === 'string' ? rec.url : typeof rec.link === 'string' ? rec.link : '';
      if (!url) continue;
      const title = typeof rec.title === 'string' ? rec.title : typeof rec.name === 'string' ? rec.name : undefined;
      const snippet =
        typeof rec.snippet === 'string'
          ? rec.snippet
          : typeof rec.description === 'string'
            ? rec.description
            : typeof rec.content === 'string'
              ? rec.content
              : undefined;
      const body = typeof rec.content === 'string' ? rec.content : snippet;
      const explicitIdx = parseNonNegativeCursor(rec.index) ?? parseNonNegativeCursor(rec.id);
      if (registerSource(url, title, snippet, body, explicitIdx)) {
        added += 1;
      }
    }
    return added;
  };

  const headerPageRe = new RegExp(`^\\[(\\d{1,3})\\]\\s+([^\\n]{2,140}?)\\s*\\((${URL_BALANCED_PAREN_SRC})\\)`);
  const idxParenLineRe = new RegExp(`^\\[(\\d{1,3})\\]\\s+(.+?)\\s*\\((${URL_BALANCED_PAREN_SRC})\\)(?:\\s*[-—:]\\s*(.*))?$`);
  const harmonyBracketLineRe = new RegExp(
    `^【(\\d{1,3})†([^†】]{2,140}?)(?:†[^】]*)?】(?:[ \\t]*[-—:]?[ \\t]*\\(?(${URL_BALANCED_PAREN_SRC})\\)?)?(?:\\s*[-—:]\\s*(.*))?$`
  );
  const mdLinkLineRe = new RegExp(
    `(?:^|\\s)(?:(\\d{1,3})[.)]\\s+|\\[(\\d{1,3})\\]\\s+)?\\[([^\\]]{2,140})\\]\\((${URL_BALANCED_PAREN_SRC})\\)`,
    'g'
  );
  const urlFieldLineRe = new RegExp(`^(?:url|link|source)\\s*:\\s*(${URL_BALANCED_PAREN_SRC})`, 'i');
  const bareUrlRe = new RegExp(URL_BALANCED_PAREN_SRC, 'g');

  const ingestHarmonyTextOutput = (outputText: string, fallbackCursor?: string) => {
    const trimmed = outputText.trim();
    if (!trimmed) return;

    // 1. Try JSON output first if Groq serialized structured results into `output`
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        let addedFromJson = 0;
        if (Array.isArray(parsed)) {
          addedFromJson += ingestResultArray(parsed);
          if (addedFromJson > 0) return;
        } else if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>;
          if (Array.isArray(obj.results)) addedFromJson += ingestResultArray(obj.results);
          if (obj.search_results && typeof obj.search_results === 'object') {
            addedFromJson += ingestResultArray((obj.search_results as Record<string, unknown>).results);
          }
          if (typeof obj.url === 'string') {
            const addedOne = registerSource(
              obj.url,
              typeof obj.title === 'string' ? obj.title : undefined,
              typeof obj.snippet === 'string' ? obj.snippet : undefined,
              typeof obj.content === 'string' ? obj.content : typeof obj.text === 'string' ? obj.text : undefined,
              fallbackCursor
            );
            if (addedOne) addedFromJson += 1;
          }
          if (addedFromJson > 0) return;
        }
      } catch {
        // Not JSON — parse as Harmony plain/markdown text
      }
    }

    // 2. Harmony cursor header at top of opened page: `[N] Page Title (https://example.com/path)\nL0: ...`
    //    Return immediately after registering the opened page so arbitrary body/footer links inside
    //    the page NEVER evict subsequent opened pages from MAX_CITATIONS_PER_MESSAGE!
    const headerMatch = trimmed.match(headerPageRe);
    if (headerMatch) {
      const bodyAfterHeader = trimmed.slice(headerMatch[0].length).trim();
      const looksLikeOpenedPage = !bodyAfterHeader || /^L\d+:/m.test(bodyAfterHeader) || !/^\[\d+\]\s+/m.test(bodyAfterHeader);
      if (looksLikeOpenedPage) {
        const cleanedBody = bodyAfterHeader.replace(/^L\d+:\s*/gm, '').trim();
        registerSource(headerMatch[3], headerMatch[2], undefined, cleanedBody, headerMatch[1]);
        return;
      }
    }

    // 3. Indexed search result entries inside search output text:
    const lines = trimmed.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      // Pattern A: `[N] Title (https://...) — snippet`
      const idxParen = line.match(idxParenLineRe);
      if (idxParen) {
        const nextLine = (lines[i + 1] || '').trim();
        const extraSnippet =
          idxParen[4] || (nextLine && !/^(?:\[\d+\]|【\d+†|L\d+:|https?:\/\/)/.test(nextLine) ? nextLine : '');
        registerSource(idxParen[3], idxParen[2], extraSnippet, extraSnippet, idxParen[1]);
        continue;
      }

      // Pattern A2: `【N†Title†domain】 (https://...) — snippet`
      const harmonyBracket = line.match(harmonyBracketLineRe);
      if (harmonyBracket) {
        const nextLine = (lines[i + 1] || '').trim();
        const nextUrlMatch = !harmonyBracket[3] ? nextLine.match(bareUrlRe)?.[0] : undefined;
        const foundUrl = harmonyBracket[3] || nextUrlMatch;
        if (foundUrl) {
          const extraSnippet = harmonyBracket[4] || (!nextUrlMatch && nextLine.length >= 16 ? nextLine : '');
          registerSource(foundUrl, harmonyBracket[2], extraSnippet, extraSnippet, harmonyBracket[1]);
          continue;
        }
      }

      // Pattern B: Markdown link `[Title](https://...)` with optional leading index
      mdLinkLineRe.lastIndex = 0;
      let mdMatch: RegExpExecArray | null;
      let foundMd = false;
      while ((mdMatch = mdLinkLineRe.exec(line)) !== null) {
        foundMd = true;
        const cKey = mdMatch[1] || mdMatch[2] || fallbackCursor;
        const tail = line.slice(mdMatch.index + mdMatch[0].length).replace(/^\s*[-—:]\s*/, '').trim();
        registerSource(mdMatch[4], mdMatch[3], tail || undefined, tail || undefined, cKey);
      }
      if (foundMd) continue;

      // Pattern C: `URL: https://...` (with title on previous line or `Title: ...`)
      const urlField = line.match(urlFieldLineRe);
      if (urlField) {
        const prev = (lines[i - 1] || '').trim();
        const titleFromPrev = prev.match(/^(?:title\s*:\s*|\[(\d{1,3})\]\s*)(.+)$/i);
        const rawTitle = titleFromPrev ? titleFromPrev[2] : prev.length > 3 && prev.length < 130 ? prev : undefined;
        const cKey = titleFromPrev?.[1] || fallbackCursor;
        const next = (lines[i + 1] || '').trim();
        registerSource(urlField[1], rawTitle, next.length >= 16 ? next : undefined, next, cKey);
        continue;
      }

      // Pattern D: Bare `https://...` in search output line
      bareUrlRe.lastIndex = 0;
      const bareUrls = line.match(bareUrlRe);
      if (bareUrls) {
        for (const u of bareUrls) {
          const withoutUrl = line.replace(u, '').replace(/[\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
          registerSource(
            u,
            withoutUrl.length >= 4 && withoutUrl.length <= 120 ? withoutUrl : undefined,
            withoutUrl.length > 20 ? withoutUrl : undefined,
            withoutUrl,
            fallbackCursor
          );
        }
      }
    }
  };

  for (const rawTool of executedTools) {
    if (!rawTool || typeof rawTool !== 'object') continue;
    const tool = rawTool as Record<string, unknown>;
    const toolType = typeof tool.type === 'string' ? tool.type : '';
    const toolName = typeof tool.name === 'string' ? tool.name : '';
    const combinedKind = `${toolType} ${toolName}`.trim().toLowerCase();
    // Accept untyped tools, browser_search, browser.search/open/find, and { type: 'function', name: 'browser.search' }
    if (combinedKind && !/browser|search|web|open|fetch/i.test(combinedKind)) {
      continue;
    }

    const explicitToolIndex = parseNonNegativeCursor(tool.index);

    // 1. Structured `search_results.results`
    if (tool.search_results && typeof tool.search_results === 'object') {
      const sr = tool.search_results as Record<string, unknown>;
      ingestResultArray(sr.results);
      if (Array.isArray(sr.items)) ingestResultArray(sr.items);
    }

    // 2. Structured `results` directly on the executed tool
    if (Array.isArray(tool.results)) {
      ingestResultArray(tool.results);
    }

    // 3. Tool arguments (e.g. `browser.open` with `{ id: 2, cursor: -1, url: "https://..." }`)
    let argObj: Record<string, unknown> | null = null;
    if (typeof tool.arguments === 'string' && tool.arguments.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(tool.arguments) as unknown;
        if (parsed && typeof parsed === 'object') argObj = parsed as Record<string, unknown>;
      } catch {
        // ignore invalid JSON
      }
    } else if (tool.arguments && typeof tool.arguments === 'object') {
      argObj = tool.arguments as Record<string, unknown>;
    }

    // Reject negative cursors (Harmony passes `cursor: -1` to mean "current active page")!
    const argCursor =
      (argObj ? parseNonNegativeCursor(argObj.cursor) ?? parseNonNegativeCursor(argObj.id) : undefined) ??
      explicitToolIndex;

    if (argObj && typeof argObj.url === 'string') {
      registerSource(
        argObj.url,
        typeof argObj.title === 'string' ? argObj.title : undefined,
        undefined,
        typeof tool.output === 'string' ? tool.output : undefined,
        argCursor
      );
    }

    // 4. Raw `output` text (Harmony browser search/open output)
    if (typeof tool.output === 'string' && tool.output.trim()) {
      ingestHarmonyTextOutput(tool.output, argCursor);
    }
  }

  return { sources, cursorMap, urlMap };
}

function tokenizeForGrounding(text: string): { words: Set<string>; nums: Set<string> } {
  const words = new Set<string>();
  const nums = new Set<string>();
  const lower = text.toLowerCase();

  // Extract concrete numeric signals (years, dollars, percentages, scores, times, decimals)
  const numMatches = lower.match(/[$€£¥]?\d[\d,]*(?:\.\d+)?%?/g) || [];
  for (const raw of numMatches) {
    const norm = raw.replace(/[,$€£¥%]/g, '');
    if (norm.length >= 2 || /^[$€£¥]/.test(raw) || raw.endsWith('%')) {
      nums.add(norm);
    }
  }

  // Unicode-aware word tokens (supports accented Latin + CJK bigrams/chunks!)
  const latinMatches = lower.match(/\p{Script=Latin}[\p{Script=Latin}\p{Nd}'-]{2,}/gu) || [];
  for (const w of latinMatches) {
    if (w.length >= 4 && !STOP_WORDS.has(w)) {
      words.add(w);
    }
  }
  const cjkRuns = lower.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}/gu) || [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      words.add(run.slice(i, i + 2));
    }
  }
  return { words, nums };
}

/**
 * Checks whether a single sentence/bullet expresses a concrete checkable fact rather than
 * a conversational lead-in, greeting, opinion, or closing follow-up question.
 */
export function isCheckableFactualSentence(rawSpan: string): boolean {
  const clean = rawSpan
    .replace(/^\s*(?:[-•*]|\d+\.)\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean || clean.length < 6) return false;
  // Pure lead-in headers ending in colon ("Here are today's top headlines, Tuesday, Dec 8:")
  if (clean.endsWith(':') || clean.endsWith('：')) return false;
  // Closing questions / offers ("Want me to check another store?")
  if (clean.endsWith('?') || clean.endsWith('？')) return false;
  if (
    /^(?:here (?:are|is)|let me know|want me to|would you like|hope (?:this|that) helps|feel free to|if you(?:'d| would) like|good question|great question|sure thing|no problem|happy to help|overall,?\s+it depends|you'?re welcome|no worries|glad to help|sounds good)/i.test(
      clean
    )
  ) {
    return false;
  }

  const hasCjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(clean);
  if (!hasCjk && clean.length < 22 && !/\d/.test(clean)) return false;

  // Concrete factual signals: digits, currency, percentages, dates, times, scores, CJK declarative sentences, or English factual verbs
  if (/\d/.test(clean)) return true;
  if (hasCjk && clean.length >= 8) return true;
  if (
    /\b(?:is|are|was|were|has|have|had|won|beat|lost|defeated|announced|reported|approved|banned|requires?|allows?|prohibits?|limits?|closes?|opens?|founded|established|located|headquartered|served|named|elected|signed|passed|issued|confirmed|recommended|classified|considered)\b/i.test(
      clean
    )
  ) {
    return true;
  }
  return false;
}

interface CandidateSpan {
  text: string;
  start: number;
  end: number;
}

function splitCleanTextIntoSpans(text: string): CandidateSpan[] {
  const spans: CandidateSpan[] = [];
  let pos = 0;
  const rawLines = text.split('\n');

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const lineStart = pos;
    pos += rawLine.length + 1; // +1 for '\n'

    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#{1,3}\s+/.test(trimmed) || trimmed.endsWith(':') || trimmed.endsWith('：')) continue;

    const leadingWs = rawLine.length - rawLine.trimStart().length;
    const contentStart = lineStart + leadingWs;
    const contentEnd = contentStart + trimmed.length;

    // For bullet or numbered items, treat the entire bullet as one coherent factual unit
    if (/^(?:[-•*]|\d+\.)\s+/.test(trimmed)) {
      spans.push({ text: trimmed, start: contentStart, end: contentEnd });
      continue;
    }

    // For paragraph lines, split into individual sentences cleanly while respecting decimals,
    // abbreviations (U.S., Dr., Mr., Ms., St., Inc., vs., a.m., p.m.), CJK terminators (。！？), and closing quotes/parens.
    const sentenceEndRe = /([.!?](?:["'”’)\]]|\*\*)?(?=\s+|$)|[。！？](?:[」』"'”’)\]]|\*\*)?)/g;
    let cursor = 0;
    let m: RegExpExecArray | null;
    while ((m = sentenceEndRe.exec(trimmed)) !== null) {
      const endIdx = m.index + m[0].length;
      const candidate = trimmed.slice(cursor, endIdx);
      const beforePunct = trimmed.slice(Math.max(0, m.index - 6), m.index + 1);
      const isDecimal = /\d\.$/.test(beforePunct) && /^\d/.test(trimmed.slice(m.index + 1));
      const isAbbrev = /(?:^|[\s(])(?:mr|mrs|ms|dr|st|jr|sr|vs|inc|corp|gov|rep|sen|u\.s|a\.m|p\.m|e\.g|i\.e|no|dept|est|jan|feb|mar|apr|aug|sep|sept|oct|nov|dec)\.$/i.test(
        beforePunct
      );
      if (isDecimal || isAbbrev) continue;

      const leadSpaces = candidate.length - candidate.trimStart().length;
      const cleanSeg = candidate.trim();
      if (cleanSeg) {
        spans.push({
          text: cleanSeg,
          start: contentStart + cursor + leadSpaces,
          end: contentStart + endIdx,
        });
      }
      cursor = endIdx;
    }

    if (cursor < trimmed.length) {
      const remainder = trimmed.slice(cursor);
      const leadSpaces = remainder.length - remainder.trimStart().length;
      const cleanRem = remainder.trim();
      if (cleanRem) {
        spans.push({
          text: cleanRem,
          start: contentStart + cursor + leadSpaces,
          end: contentEnd,
        });
      }
    }
  }

  return spans;
}

/**
 * Deterministic fallback grounding: when a verified web lookup succeeded with real source URLs
 * but the model omitted inline tags, attaches the best-matching verified source(s) right after
 * each concrete checkable factual sentence or bullet.
 */
export function attachFallbackInlineCitations(
  rawCleanText: string,
  sources: ExtractedWebSource[]
): CitedTextResult {
  const cleanText = String(rawCleanText || '').replace(/\r\n/g, '\n');
  if (!cleanText.trim() || sources.length === 0 || UNSURE_OR_ERROR_REPLY_RE.test(cleanText.trim())) {
    return { text: cleanText };
  }

  const spans = splitCleanTextIntoSpans(cleanText).filter((s) => isCheckableFactualSentence(s.text));
  if (spans.length === 0) {
    return { text: cleanText };
  }

  const sourceTokens = sources.map((src) => ({
    src,
    titleTok: tokenizeForGrounding(`${src.title} ${src.publisher}`),
    bodyTok: tokenizeForGrounding(src.searchBlob),
  }));

  const usedSourceIds = new Map<string, string>(); // canonicalUrl -> "1".."N"
  const orderedCitations: MessageCitation[] = [];
  const marks: InlineCitationMark[] = [];

  const getOrCreateCitationId = (src: ExtractedWebSource): string => {
    const existing = usedSourceIds.get(src.canonicalUrl);
    if (existing) return existing;
    const id = String(orderedCitations.length + 1);
    usedSourceIds.set(src.canonicalUrl, id);
    orderedCitations.push({
      id,
      url: src.url,
      title: src.title,
      domain: src.domain,
      publisher: src.publisher,
      ...(src.snippet ? { snippet: src.snippet } : {}),
    });
    return id;
  };

  for (const span of spans) {
    if (marks.length >= MAX_MARKS_PER_MESSAGE) break;
    const spanTok = tokenizeForGrounding(span.text);

    const scored = sourceTokens.map(({ src, titleTok, bodyTok }, idx) => {
      let score = 0;
      for (const n of spanTok.nums) {
        if (titleTok.nums.has(n)) score += 4.5;
        else if (bodyTok.nums.has(n)) score += 3.5;
      }
      for (const w of spanTok.words) {
        if (titleTok.words.has(w)) score += 2.4;
        else if (bodyTok.words.has(w)) score += 1.1;
      }
      return { src, score, idx };
    });

    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    const best = scored[0];
    const chosen: ExtractedWebSource[] = [];

    if (best && best.score >= 2.2) {
      chosen.push(best.src);
      const second = scored[1];
      if (second && second.score >= Math.max(3.4, best.score * 0.65)) {
        chosen.push(second.src);
      }
    } else if (spans.length <= 2 && sources.length <= 3 && best && best.score >= 1.0) {
      chosen.push(best.src);
    }

    if (chosen.length > 0) {
      marks.push({
        charOffset: span.end,
        citationIds: chosen.slice(0, MAX_IDS_PER_MARK).map(getOrCreateCitationId),
      });
    }
  }

  return sanitizeMessageCitations(cleanText, orderedCitations, marks);
}

const SENTINEL_START = '\uE000CITE_';
const SENTINEL_END = '\uE001';
const SENTINEL_RE = /\uE000CITE_(\d+)\uE001/g;

function extractPrecedingSentence(cleanText: string, charOffset: number): string {
  const lineStart = cleanText.lastIndexOf('\n', charOffset - 1) + 1;
  const linePrefix = cleanText.slice(lineStart, charOffset);
  // Trim the sentence's own final punctuation (e.g. `.`, `!`, `?`, `。`, `！`, `？`, `**`, `”`, `)`)
  // then search backwards for the previous sentence terminator so multi-sentence lines evaluate
  // ONLY the sentence immediately preceding the citation mark!
  const withoutTrailingPunct = linePrefix.replace(/[\s"'”’)\]*]*[.!?。！？]+[\s"'”’)\]*]*$/, '');
  const prevEndMatch = Array.from(withoutTrailingPunct.matchAll(/(?:[.!?](?:\s+)|[。！？])/g)).at(-1);
  if (prevEndMatch && prevEndMatch.index !== undefined) {
    return linePrefix.slice(prevEndMatch.index + prevEndMatch[0].length).trim();
  }
  return linePrefix.trim();
}

function shouldSuppressMarkForSentence(sentence: string): boolean {
  const clean = sentence
    .replace(/^\s*(?:[-•*]|\d+\.)\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .trim();
  if (!clean) return true;
  if (clean.endsWith(':') || clean.endsWith('：')) return true;
  if (clean.endsWith('?') || clean.endsWith('？')) return true;
  if (/^#{1,3}\s+/.test(sentence.trim())) return true;
  if (
    /^(?:here (?:are|is)|let me know|want me to|would you like|hope (?:this|that) helps|feel free|if you(?:'d| would) like|good question|great question|sure thing|no problem|happy to help|you'?re welcome|no worries|glad to help|sounds good)/i.test(
      clean
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Parses explicit inline citation tags (`[S1]`, `[S1][S2]`, `[S1, S2]`, Groq Harmony `【1†L15-L18】`,
 * verified markdown links `[Title](https://...)`, or verified `[1]`) against a verified source catalog,
 * strips all ugly raw markers from the prose, normalizes mark offsets right after sentence punctuation
 * (Google AI Overview placement), and optionally falls back to deterministic sentence grounding when
 * the model answered factual claims without emitting inline tags.
 */
export function buildCitedReplyFromCatalog(params: {
  rawText: string;
  sources: ExtractedWebSource[];
  cursorMap?: Map<string, ExtractedWebSource>;
  allowFallbackMatching?: boolean;
  polishSynthesisBoilerplate?: boolean;
  preserveVerifiedLinks?: boolean;
  redactFn?: (val: string) => string;
}): CitedTextResult {
  // Scrub any pre-existing sentinel characters from untrusted model output on entry (blocks sentinel injection!)
  let working = String(params.rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\uE000CITE_\d+\uE001/g, '')
    .replace(/[\uE000\uE001]/g, '');

  const sources = params.sources || [];
  const cursorMap = params.cursorMap || new Map<string, ExtractedWebSource>();
  const urlMap = new Map<string, ExtractedWebSource>();
  for (const s of sources) {
    urlMap.set(s.canonicalUrl, s);
  }

  const sentinelPayloads: ExtractedWebSource[][] = [];
  const makeSentinel = (matched: ExtractedWebSource[]): string => {
    const deduped: ExtractedWebSource[] = [];
    const seen = new Set<string>();
    for (const s of matched) {
      if (!seen.has(s.canonicalUrl)) {
        seen.add(s.canonicalUrl);
        deduped.push(s);
      }
      if (deduped.length >= MAX_IDS_PER_MARK) break;
    }
    if (deduped.length === 0) return '';
    const idx = sentinelPayloads.length;
    sentinelPayloads.push(deduped);
    return `${SENTINEL_START}${idx}${SENTINEL_END}`;
  };

  // Detect whether unmapped Harmony keys in this response are 0-based (e.g. `【0†...】` present) or 1-based!
  const hasZeroBasedHarmonyMarker = /【0(?:[†:,\s]|】)/.test(working) || cursorMap.has('0');

  const resolveHarmonyKey = (rawKey: string): ExtractedWebSource | null => {
    const k = rawKey.trim();
    if (!k) return null;
    if (cursorMap.has(k)) return cursorMap.get(k) || null;
    const num = Number(k);
    if (!Number.isInteger(num) || num < 0) return null;
    if (hasZeroBasedHarmonyMarker) {
      return num < sources.length ? sources[num] : null;
    }
    if (num >= 1 && num <= sources.length) return sources[num - 1];
    return null;
  };

  const resolveSynthesisIndex = (n: number): ExtractedWebSource | null => {
    if (!Number.isInteger(n) || n < 1 || n > sources.length) return null;
    return sources[n - 1];
  };

  // 1. Replace markdown links `[Label](https://...)` (or parenthetical `([Label](https://...))`, or `[Label](S#)`):
  //    - When `preserveVerifiedLinks: true` (shopping/listings/multi-option replies), keep VERIFIED catalog links
  //      as real clickable markdown hyperlinks `[Label](verifiedUrl)` while STILL stripping any unverified/hallucinated URLs!
  //    - Otherwise convert verified URLs into clean inline citation circles and strip unverified URLs.
  const preserveVerifiedLinks = Boolean(params.preserveVerifiedLinks);
  const parenMdLinkRe = new RegExp(`\\(\\s*\\[([^\\]]{1,120})\\]\\((${URL_BALANCED_PAREN_SRC})\\)\\s*\\)`, 'g');
  const inlineMdLinkRe = new RegExp(`\\[([^\\]]{1,120})\\]\\((${URL_BALANCED_PAREN_SRC})\\)`, 'g');

  if (preserveVerifiedLinks) {
    // Support compact `[Label](S3)` / `[Label]([S3])` syntax resolved strictly against verified `sources` catalog
    working = working.replace(/\[([^\]]{1,120})\]\(\s*\[?S(\d{1,2})\]?\s*\)/gi, (_full, label: string, numStr: string) => {
      const cleanLabel = label.replace(/[\[\]]/g, '').trim();
      const matched = resolveSynthesisIndex(Number(numStr));
      if (matched) {
        const display = /^(?:source|link|here)$/i.test(cleanLabel)
          ? `View on ${matched.publisher || matched.domain}`
          : cleanLabel;
        return `[${display}](${matched.url})`;
      }
      return cleanLabel;
    });
  }

  working = working.replace(parenMdLinkRe, (_full, label: string, rawUrl: string) => {
    const safe = sanitizeCitationUrl(rawUrl);
    const matched = safe ? urlMap.get(canonicalizeCitationUrl(safe)) : undefined;
    const cleanLabel = label.replace(/[\[\]]/g, '').trim();
    if (matched) {
      if (preserveVerifiedLinks) {
        const display = /^(?:source|link|here|article|more|read more|website)$/i.test(cleanLabel)
          ? `View on ${matched.publisher || matched.domain}`
          : cleanLabel;
        return `([${display}](${matched.url}))`;
      }
      return makeSentinel([matched]);
    }
    return /^(?:source|link|here|article|more|read more|website)$/i.test(cleanLabel) ? '' : `(${cleanLabel})`;
  });
  working = working.replace(inlineMdLinkRe, (_full, label: string, rawUrl: string) => {
    const safe = sanitizeCitationUrl(rawUrl);
    const matched = safe ? urlMap.get(canonicalizeCitationUrl(safe)) : undefined;
    const cleanLabel = label.replace(/[\[\]]/g, '').trim();
    if (matched) {
      if (preserveVerifiedLinks) {
        const display = /^(?:source|link|here|article)$/i.test(cleanLabel)
          ? `View on ${matched.publisher || matched.domain}`
          : cleanLabel;
        return `[${display}](${matched.url})`;
      }
      const sentinel = makeSentinel([matched]);
      return /^(?:source|link|here|article)$/i.test(cleanLabel) ? sentinel : `${cleanLabel}${sentinel}`;
    }
    return cleanLabel;
  });
  // Strictly strip unsafe/non-http markdown link schemes (javascript:, data:, vbscript:, file:, blob:)
  // regardless of label length, whitespace, or single-level balanced parens inside the URI payload!
  working = working.replace(
    /\[([^\]]+)\]\(\s*(?:javascript|data|vbscript|file|blob):(?:[^()\n]|\([^()\n]*\))*\)/gi,
    (_full, label: string) => label.replace(/[\[\]]/g, '').trim()
  );
  // Strip any truncated/unclosed Markdown link `[Label](https://...` or `[Label](S#` (missing closing paren
  // on any line, supporting balanced parens inside the URL and arbitrary label length!)
  working = working.replace(
    /\[([^\]\n]+)\]\(\s*(?:(?:https?|javascript|data|vbscript|file|blob):(?:[^()\n]|\([^()\n]*\))*|\[?S\d{1,2}\]?)$/gim,
    (_full, label: string) => label.replace(/[\[\]]/g, '').trim()
  );

  // 2. Parse Harmony citation clusters like `【1†L15-L18】【2†L4】` or `【0†source】`
  //    CRITICAL: Only consume horizontal whitespace `[ \t]*` BETWEEN adjacent markers — NEVER eat `\n` or trailing spaces!
  working = working.replace(/【[^】]*】(?:[ \t]*【[^】]*】)*/g, (cluster) => {
    const matched: ExtractedWebSource[] = [];
    const innerRe = /【([^】]*)】/g;
    let m: RegExpExecArray | null;
    while ((m = innerRe.exec(cluster)) !== null) {
      const body = (m[1] || '').trim();
      const idxMatch = body.match(/^(\d{1,2})(?:[†:,\s]|$)/);
      if (idxMatch) {
        const src = resolveHarmonyKey(idxMatch[1]);
        if (src) matched.push(src);
      }
    }
    return makeSentinel(matched);
  });

  // 3. Parse explicit synthesis citation clusters like `[S1]`, `[S1][S2]`, `[S1, S2]`, `[S1, 2]`
  working = working.replace(
    /\[S\d{1,2}(?:[ \t]*,[ \t]*S?\d{1,2})*\](?:[ \t]*\[S\d{1,2}(?:[ \t]*,[ \t]*S?\d{1,2})*\])*/gi,
    (cluster) => {
      const matched: ExtractedWebSource[] = [];
      const nums = cluster.match(/\d{1,2}/g) || [];
      for (const rawNum of nums) {
        const src = resolveSynthesisIndex(Number(rawNum));
        if (src) matched.push(src);
      }
      return makeSentinel(matched);
    }
  );

  // 4. Parse bare bracketed numeric footnotes `[1]` / `[1][2]` / `[1, 2]` ONLY after horizontal whitespace
  //    or sentence/bold punctuation (never `\n`, never immediately after identifier chars like `arr[0]` or `items[1]`),
  //    and preserve original text if no verified source matched (never delete legitimate brackets like `Section [99]`)!
  working = working.replace(
    /(?<=[ \t.,!?;:。！？"'”’)\]*])([ \t]*)((\[\d{1,2}(?:[ \t]*,[ \t]*\d{1,2})*\])(?:[ \t]*\[\d{1,2}(?:[ \t]*,[ \t]*\d{1,2})*\])*)(?=[ \t]|$|\n|[.,!?;:。！？*)"'”’\]])/g,
    (fullMatch, _leadingSpace: string, cluster: string) => {
      const matched: ExtractedWebSource[] = [];
      const nums = cluster.match(/\d{1,2}/g) || [];
      for (const rawNum of nums) {
        const src = resolveSynthesisIndex(Number(rawNum));
        if (src) matched.push(src);
      }
      if (matched.length === 0) return fullMatch;
      return makeSentinel(matched);
    }
  );

  // 5. Apply Haven's standard clean DM prose polish WHILE sentinels stay anchored in place!
  working = working
    .replace(/\[SEALED::[^\]]+\]/gi, 'your account')
    .replace(/:\s*•\s+/g, ':\n- ')
    .replace(/([.!?])\s+•\s+/g, '$1\n- ')
    .replace(/^[•*]\s+/gm, '- ');

  if (params.polishSynthesisBoilerplate) {
    working = working
      .replace(/^[•\-*]\s*(Here (?:are|is) [^:\n]+:)\s*$/gim, '$1')
      .replace(
        /\n*[•\-*]?\s*(?:For more|Read more|Visit|Check out)[^\n]*(?:full [^\n]*site|scoreboard|website|site)[^\n]*\.?/gi,
        ''
      )
      .replace(/\n*Please note that[^\n]*sources?[^\n]*\.?/gi, '')
      .replace(/\s*Live scores can be found on the sources[^\n]*\.?/gi, '')
      .replace(/\b(on|from|in) the sources (provided|I checked|I listed)\b/gi, 'right now')
      .replace(/\bbased on the sources I checked\b/gi, 'right now');
  }

  // Strip any leftover unmapped citation tags (using `[ \t]*`, NEVER `\s*` so newlines stay intact!)
  working = working
    .replace(/【[^】]*】/g, '')
    .replace(/[ \t]*\[S\d{1,2}\]/gi, '');

  const mergeAdjacentSentinels = (input: string): string =>
    input.replace(/(\uE000CITE_\d+\uE001)(?:[ \t]*(\uE000CITE_\d+\uE001))+/g, (cluster) => {
      const merged: ExtractedWebSource[] = [];
      let m: RegExpExecArray | null;
      const re = /\uE000CITE_(\d+)\uE001/g;
      while ((m = re.exec(cluster)) !== null) {
        const idx = Number(m[1]);
        if (sentinelPayloads[idx]) merged.push(...sentinelPayloads[idx]);
      }
      return makeSentinel(merged);
    });

  // Normalize sentinel placement in the exact right order:
  // (a) Remove horizontal space right before a sentinel
  working = working.replace(/[ \t]+(\uE000CITE_\d+\uE001)/g, '$1');
  // (b) Merge consecutive sentinels FIRST so `[S1] 【2†L1】.` stays ONE circle!
  working = mergeAdjacentSentinels(working);
  // (c) Collapse horizontal space between a sentinel and following closing paren/bold/sentence punctuation
  working = working.replace(/(\uE000CITE_\d+\uE001)[ \t]+((?:\*\*|[)\]"'”’])*[.!?。！？])/g, '$1$2');
  // (d) Slide sentinel cleanly PAST closing bold `**`, closing parens/quotes, AND sentence punctuation (`.!?。！？`)
  //     e.g. `($7,500<SENT>).` -> `($7,500).<SENT>`, `**$7,500<SENT>**.` -> `**$7,500**.<SENT>`
  working = working.replace(
    /(\uE000CITE_\d+\uE001)((?:[)\]"'”’]|\*\*)*[.!?。！？](?:[」』"'”’)\]]|\*\*)?)/g,
    '$2$1'
  );
  // (e) Also slide past standalone closing bold `**` when no trailing punctuation follows
  working = working.replace(/(\uE000CITE_\d+\uE001)(\*\*)/g, '$2$1');
  // (f) Merge again if sliding brought two sentinels together
  working = mergeAdjacentSentinels(working);

  working = working
    .replace(/[ \t]+([.,!?;:。！？])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // 6. Single-pass extraction of exact `charOffset` positions on the FINAL clean prose
  let cleanText = '';
  let lastIndex = 0;
  const rawMarks: Array<{ charOffset: number; sources: ExtractedWebSource[] }> = [];
  SENTINEL_RE.lastIndex = 0;
  let sm: RegExpExecArray | null;
  while ((sm = SENTINEL_RE.exec(working)) !== null) {
    cleanText += working.slice(lastIndex, sm.index);
    const payloadIdx = Number(sm[1]);
    const matchedSources = sentinelPayloads[payloadIdx] || [];
    if (matchedSources.length > 0) {
      rawMarks.push({ charOffset: cleanText.length, sources: matchedSources });
    }
    lastIndex = sm.index + sm[0].length;
  }
  cleanText += working.slice(lastIndex);

  if (!cleanText.trim() || UNSURE_OR_ERROR_REPLY_RE.test(cleanText.trim())) {
    return { text: cleanText.trim() };
  }

  // Filter out marks placed on non-factual lead-ins, closing offers/questions, or conversational exclamations
  const keptRawMarks = rawMarks.filter((rm) => {
    if (rm.charOffset <= 0) return false;
    const precedingSentence = extractPrecedingSentence(cleanText, rm.charOffset);
    return !shouldSuppressMarkForSentence(precedingSentence);
  });

  if (keptRawMarks.length > 0) {
    const usedIds = new Map<string, string>();
    const citations: MessageCitation[] = [];
    const citationMarks: InlineCitationMark[] = [];

    for (const rm of keptRawMarks) {
      const ids: string[] = [];
      for (const src of rm.sources) {
        let id = usedIds.get(src.canonicalUrl);
        if (!id) {
          if (citations.length >= MAX_CITATIONS_PER_MESSAGE) continue;
          id = String(citations.length + 1);
          usedIds.set(src.canonicalUrl, id);
          citations.push({
            id,
            url: src.url,
            title: src.title,
            domain: src.domain,
            publisher: src.publisher,
            ...(src.snippet ? { snippet: src.snippet } : {}),
          });
        }
        if (!ids.includes(id) && ids.length < MAX_IDS_PER_MARK) {
          ids.push(id);
        }
      }
      if (ids.length > 0) {
        citationMarks.push({ charOffset: rm.charOffset, citationIds: ids });
      }
    }

    return sanitizeMessageCitations(cleanText, citations, citationMarks, params.redactFn);
  }

  // 7. Deterministic fallback grounding ONLY when verified web sources exist and model omitted tags
  if (params.allowFallbackMatching !== false && sources.length > 0) {
    return attachFallbackInlineCitations(cleanText, sources);
  }

  return { text: cleanText };
}

/**
 * Builds the direct RSS headlines DM reply with exact per-bullet article source circles!
 * Redacts full descriptions BEFORE slicing and sanitizes `*` inside bold headline titles.
 */
export function buildDirectNewsCitedMessage(params: {
  sourceName: string;
  dateLabel: string;
  fallbackSiteUrl: string;
  items: Array<{ title: string; description?: string; link?: string }>;
  redactFn?: (val: string) => string;
}): CitedTextResult {
  const leadIn = `Here are ${params.sourceName}’s top headlines right now, ${params.dateLabel}:`;
  const lines: string[] = [leadIn, ''];
  const citations: MessageCitation[] = [];
  const marks: InlineCitationMark[] = [];
  const seenUrls = new Map<string, string>();

  let offset = leadIn.length + 2; // "\n\n"

  for (const item of params.items.slice(0, 6)) {
    // Redact FULL title/description BEFORE any slicing, and strip `*` so `**title**` bold parsing never breaks!
    const redactedTitle = stripFragmentMarkup(redactFullTextBeforeSlice(item.title || '', params.redactFn))
      .replace(/\*+/g, '')
      .trim();
    const redactedDescFull = item.description
      ? stripFragmentMarkup(redactFullTextBeforeSlice(item.description, params.redactFn))
      : '';
    const desc = redactedDescFull.length > 220
      ? `${redactedDescFull.slice(0, 219).replace(/\s+\S*$/, '').trim()}…`
      : redactedDescFull;

    if (!redactedTitle) continue;

    const bulletLine =
      desc && desc.toLowerCase() !== redactedTitle.toLowerCase()
        ? `- **${redactedTitle}:** ${desc}`
        : `- **${redactedTitle}**`;
    if (lines.length > 2) {
      offset += 1; // preceding '\n'
    }
    lines.push(bulletLine);
    offset += bulletLine.length;

    const safeUrl = sanitizeCitationUrl(item.link || '') || sanitizeCitationUrl(params.fallbackSiteUrl);
    if (safeUrl) {
      const canonical = canonicalizeCitationUrl(safeUrl);
      let id = seenUrls.get(canonical);
      if (!id && citations.length < MAX_CITATIONS_PER_MESSAGE) {
        const domain = extractDisplayDomain(safeUrl);
        const publisher = getFriendlyPublisherName(domain);
        const cleanTitle = sanitizeCitationTitle(item.title, domain, publisher, params.redactFn);
        const cleanSnippet = sanitizeCitationSnippet(item.description || undefined, params.redactFn);
        id = String(citations.length + 1);
        seenUrls.set(canonical, id);
        citations.push({
          id,
          url: safeUrl,
          title: cleanTitle,
          domain,
          publisher,
          ...(cleanSnippet ? { snippet: cleanSnippet } : {}),
        });
      }
      if (id) {
        marks.push({ charOffset: offset, citationIds: [id] });
      }
    }
  }

  const fullText = lines.join('\n');
  return sanitizeMessageCitations(fullText, citations, marks, params.redactFn);
}

/**
 * Defensive sanitizer for citations + inline marks (used both at generation time and when
 * loading persisted `.haven-messages.enc` / `.haven` Recovery Backups from disk).
 * Guarantees every URL is a safe public http(s) URL, every mark references valid citations,
 * offsets are strictly bounded within `text`, and unreferenced citations are pruned.
 */
export function sanitizeMessageCitations(
  text: string,
  rawCitations: unknown,
  rawMarks: unknown,
  redactFn?: (val: string) => string
): CitedTextResult {
  const safeText = String(text || '');
  if (!safeText || !Array.isArray(rawCitations) || rawCitations.length === 0) {
    return { text: safeText };
  }

  const validByOldId = new Map<string, MessageCitation>();
  for (const entry of rawCitations) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const oldId = typeof rec.id === 'string' ? rec.id.trim() : typeof rec.id === 'number' ? String(rec.id) : '';
    const safeUrl = typeof rec.url === 'string' ? sanitizeCitationUrl(rec.url) : null;
    if (!oldId || !safeUrl) continue;

    const domain = extractDisplayDomain(safeUrl);
    const publisher = getFriendlyPublisherName(domain);
    const title = sanitizeCitationTitle(
      typeof rec.title === 'string' ? rec.title : undefined,
      domain,
      publisher,
      redactFn
    );
    const snippet = sanitizeCitationSnippet(
      typeof rec.snippet === 'string' ? rec.snippet : undefined,
      redactFn
    );

    validByOldId.set(oldId, {
      id: oldId,
      url: safeUrl,
      title,
      domain,
      publisher,
      ...(snippet ? { snippet } : {}),
    });
    if (validByOldId.size >= MAX_CITATIONS_PER_MESSAGE) break;
  }

  if (validByOldId.size === 0 || !Array.isArray(rawMarks) || rawMarks.length === 0) {
    return { text: safeText };
  }

  const mergedByOffset = new Map<number, string[]>();
  for (const entry of rawMarks) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const offset = Number(rec.charOffset);
    if (!Number.isInteger(offset) || offset < 0 || offset > safeText.length) continue;
    if (!Array.isArray(rec.citationIds)) continue;

    const bucket = mergedByOffset.get(offset) || [];
    for (const rawId of rec.citationIds) {
      const idStr = typeof rawId === 'string' ? rawId.trim() : typeof rawId === 'number' ? String(rawId) : '';
      if (!idStr || !validByOldId.has(idStr)) continue;
      if (!bucket.includes(idStr) && bucket.length < MAX_IDS_PER_MARK) {
        bucket.push(idStr);
      }
    }
    if (bucket.length > 0) {
      mergedByOffset.set(offset, bucket);
    }
  }

  if (mergedByOffset.size === 0) {
    return { text: safeText };
  }

  const sortedOffsets = Array.from(mergedByOffset.keys())
    .sort((a, b) => a - b)
    .slice(0, MAX_MARKS_PER_MESSAGE);

  const renumberedIdMap = new Map<string, string>();
  const finalCitations: MessageCitation[] = [];
  const finalMarks: InlineCitationMark[] = [];

  for (const offset of sortedOffsets) {
    const oldIds = mergedByOffset.get(offset) || [];
    const newIds: string[] = [];
    for (const oldId of oldIds) {
      let newId = renumberedIdMap.get(oldId);
      if (!newId) {
        const cit = validByOldId.get(oldId)!;
        newId = String(finalCitations.length + 1);
        renumberedIdMap.set(oldId, newId);
        finalCitations.push({ ...cit, id: newId });
      }
      if (!newIds.includes(newId)) newIds.push(newId);
    }
    if (newIds.length > 0) {
      finalMarks.push({ charOffset: offset, citationIds: newIds });
    }
  }

  if (finalCitations.length === 0 || finalMarks.length === 0) {
    return { text: safeText };
  }

  return {
    text: safeText,
    citations: finalCitations,
    citationMarks: finalMarks,
  };
}

/**
 * Identifies concrete, verifiable external factual questions that a user would want to double-check
 * (official contribution/tax limits, laws/TSA/travel rules, medication dosages/clinical ranges/nutrition,
 * current leaders/awards/statistics/records/specs, founding dates, population/economic rates)
 * while strictly excluding personal/first-person memory & account queries, casual chat, drafting, advice,
 * recipes, jokes, simple conceptual explainers, pure arithmetic, scam checks, and Haven self-questions.
 */
export function isVerifiablePublicFactQuery(rawText: string): boolean {
  const clean = String(rawText || '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || clean.length < 12 || clean.length > 360) return false;
  const lower = clean.toLowerCase();

  // 1. Strictly exclude personal / first-person history, health, account, app, reminder, or conversational recall queries!
  if (
    /\b(?:my|mine|our|myself|for me|to me|with me|prescribed|check my|show my|in my|on my|for my|remember(?:ed)?|remind me|set a reminder|add to my calendar|put .* on my calendar|send an? email|email [a-z]+|draft|write a|write me|help me write|rewrite|proofread|brainstorm|give me ideas|recipe for|how do i (?:cook|make|bake)|tell me a joke|what do you think|recommend a|suggest a|what should i (?:eat|watch|wear|do)|explain in simple words|what is a |what are .* vs\.? |difference between .* and )\b/i.test(
      lower
    )
  ) {
    return false;
  }
  // Reject first-person personal history/action forms ("How much ibuprofen did I take today?", "What dosage do I take?", "How much protein did I eat?")
  if (
    /\b(?:did|do|have|had|am|was|will|should|can|could)\s+i\b/i.test(lower) ||
    /\bi\s+(?:took|take|ate|eat|drank|drink|have|had|paid|owe|spent|got|ordered|scheduled|saved|told|asked|said|emailed|texted|sent|contributed|withdrew|weigh)\b/i.test(
      lower
    ) ||
    /\bi'(?:m|ve|d|ll)\b/i.test(lower)
  ) {
    return false;
  }
  // Reject personal conversational recall ("What did Sarah say about the 2026 HSA limit?")
  if (/\bwhat\s+did\s+[a-z][a-z' -]{1,28}\s+(?:say|tell|email|text|write|send|mention|ask)\b/i.test(lower)) {
    return false;
  }
  // Reject unresolved anaphoric follow-ups referencing a prior personal balance/lab/value
  // (e.g., "Is that a good 401(k) amount?", "Does that exceed the 2026 401(k) limit?", "Is that a normal A1C?",
  // "Is it too high for normal A1C?", "How does that compare to normal blood pressure?") — contextless search would discard prior turn state!
  if (
    /\b(?:is|are|was|were)\s+(?:that|this|those|they)\b/i.test(lower) ||
    /\b(?:does|do|did|will|would|can|could|should)\s+(?:that|this|those|they)\b/i.test(lower) ||
    /\b(?:does|did|will|would|can|could|should)\s+it\s+(?!(?:rain|snow|storm|hail|freeze|take|cost|matter|hurt)\b)/i.test(lower) ||
    /\b(?:is|are|was|were)\s+it\s+(?:(?:too|very|way|pretty|really|still|already|quite|a\s+bit|slightly)\s+){0,2}(?:a\s+)?(?:good|bad|great|high|low|normal|abnormal|healthy|unhealthy|enough|close|over|under|within|above|below|safe|okay|ok|concerning|worrying|on\s+track)\b/i.test(
      lower
    ) ||
    /\b(?:that|this)\s+(?:amount|number|balance|result|results|reading|level|value|score|rate|total|figure)\b/i.test(lower) ||
    /\bhow\s+(?:does|do)\s+(?:that|it|this|those|they)\b/i.test(lower)
  ) {
    return false;
  }

  // 2. Exclude pure arithmetic or simple unit math ("what is 15% of 84", "what is 12 * 14")
  if (/^(?:what(?:'s| is)\s+)?[\d.,$%\s+\-*/^()]+(?:\s+of\s+[\d.,$%]+)?\??$/i.test(lower)) {
    return false;
  }

  // 3. Official financial, tax, retirement, government, and economic limits/rules/rates
  if (
    /\b(?:401\s*\(?k\)?|403\s*\(?b\)?|roth\s+ira|traditional\s+ira|ira\s+contribution|hsa|fsa|social\s+security|medicare|irs|standard\s+deduction|tax\s+brackets?|gift\s+tax|estate\s+tax|capital\s+gains?\s+tax|required\s+minimum\s+distribution|rmd\s+age|catch[- ]?up\s+contribution|income\s+limits?|phase[- ]?out|federal\s+funds\s+rate|fed\s+interest\s+rate|minimum\s+wage|tax\s+(?:filing\s+)?deadline)\b/i.test(
      lower
    ) &&
    /\b(?:limit|limits|max|maximum|cap|rate|rates|age|deadline|date|threshold|brackets?|penalty|rule|rules|amount|how much|when|what(?:'s| is| are)|20\d\d)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  // 4. Travel, TSA, passport, Real ID, airline, and civic rules/requirements
  if (
    /\b(?:tsa\s+(?:liquid|liquids|rule|rules|limit|carry[- ]?on|battery|batteries)|real\s+id\s+(?:deadline|requirement|date|enforcement)|passport\s+(?:renewal|validity|processing\s+time|requirement|cost|fee)|global\s+entry\s+(?:cost|fee)|tsa\s+precheck\s+(?:cost|fee)|airline\s+baggage|carry[- ]?on\s+(?:size|dimensions?|limit|weight)|visa\s+requirements?)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  // 5. Medical, medication dosage/safety, clinical ranges, and nutrition facts
  if (
    /\b(?:max(?:imum)?\s+daily\s+dose|dosage|how\s+much\s+(?:ibuprofen|acetaminophen|tylenol|advil|motrin|aleve|naproxen|aspirin|benadryl|diphenhydramine|melatonin|vitamin\s+[a-z0-9]+|magnesium|zinc|iron|protein|caffeine|sodium|sugar|fiber|water)|side\s+effects?\s+of|drug\s+interactions?|normal\s+(?:blood\s+pressure|a1c|cholesterol|resting\s+heart\s+rate|blood\s+sugar|glucose|bmi)|fda\s+approv|cdc\s+(?:guideline|recommendation)|who\s+(?:guideline|recommendation)|how\s+many\s+(?:calories|grams\s+of\s+protein|mg\s+of\s+caffeine|carbs?)\s+(?:are\s+)?in)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  // 6. Concrete verifiable world stats, current officeholders, awards, laws, dates, and records
  if (
    /\b(?:who\s+is\s+the\s+(?:current\s+)?(?:ceo|president|prime\s+minister|governor|mayor|chair(?:man|person)?|head\s+coach|commissioner|director)\s+of|who\s+won\s+(?:the\s+)?(?:20\d\d|19\d\d|nobel|oscar|academy\s+award|grammy|pulitzer|super\s+bowl|world\s+series|world\s+cup|nba\s+finals|stanley\s+cup)|what\s+(?:is|was)\s+the\s+(?:population|gdp|inflation\s+rate|unemployment\s+rate|mortgage\s+rate|interest\s+rate|legal\s+(?:limit|age)|speed\s+limit|elevation|height|length|distance|boiling\s+point|melting\s+point)\s+of|when\s+(?:was|did)\s+.{2,60}\s+(?:founded|established|built|opened|enacted|passed|signed|released|launched|start|end)|what\s+year\s+(?:was|did)\s+|is\s+it\s+legal\s+to\s+)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  return false;
}
