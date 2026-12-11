import type { MessageCitation } from '../types';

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

const INTERNAL_SUFFIXES = [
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

const DISTINCT_PUBLIC_SUBDOMAINS = new Set([
  'news.ycombinator.com',
  'travel.state.gov',
  'health.harvard.edu',
  'dmv.ca.gov',
  'pubmed.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'abcnews.go.com',
  'espn.go.com',
  'finance.yahoo.com',
]);

const FRIENDLY_SITE_NAMES: Record<string, string> = {
  // Government, tax & public services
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

  // Community, forums & social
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

  // Shopping & reviews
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

  // Tech, sports, reference, food & entertainment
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

function isValidPublicHostname(host: string): boolean {
  if (!host || host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return false;
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return false;
  }
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) return false;
  if (/^\d+(?:\.\d+)+$/.test(host)) return false;
  return true;
}

function isPrivateOrShortenerHost(bareHost: string): boolean {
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
  if (URL_SHORTENERS.has(bareHost)) return true;
  for (const shortener of URL_SHORTENERS) {
    if (bareHost.endsWith(`.${shortener}`)) return true;
  }
  return false;
}

export function isSafeExternalCitationUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '80' && u.port !== '443') return false;
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      !host ||
      host === 'localhost' ||
      INTERNAL_SUFFIXES.some((sfx) => host.endsWith(sfx)) ||
      host.includes('xn--') ||
      host.startsWith('[') ||
      !isValidPublicHostname(host)
    ) {
      return false;
    }
    const bareHost = host.replace(/^(?:www\.)+/, '');
    const tld = bareHost.split('.').pop() || '';
    if (HIGH_ABUSE_TLDS.has(tld)) return false;
    if (isPrivateOrShortenerHost(bareHost)) return false;
    return true;
  } catch {
    return false;
  }
}

export function extractDisplayDomainFromUrl(rawUrl: string): string {
  if (!isSafeExternalCitationUrl(rawUrl)) return '';
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^(?:www\.)+/, '').replace(/\.+$/, '');
  } catch {
    return '';
  }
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

export function getFriendlySiteName(rawDomain: string): string {
  const clean = String(rawDomain || '')
    .toLowerCase()
    .replace(/^(?:www\.)+/, '')
    .replace(/\.+$/, '')
    .trim();
  if (!clean) return 'Web source';
  if (FRIENDLY_SITE_NAMES[clean]) return FRIENDLY_SITE_NAMES[clean];

  const parts = clean.split('.').filter(Boolean);
  for (let i = 1; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join('.');
    if (FRIENDLY_SITE_NAMES[suffix]) return FRIENDLY_SITE_NAMES[suffix];
  }
  if (parts.length < 2) return clean;

  const tld = parts[parts.length - 1];
  const secondLevel = parts[parts.length - 2];

  if ((tld === 'gov' || tld === 'us') && parts.length >= 3 && US_STATE_CODES.has(secondLevel)) {
    const agencyLabel = formatDomainBrandLabel(parts[parts.length - 3]);
    if (agencyLabel) return `${secondLevel.toUpperCase()} ${agencyLabel}`;
  }

  const brandSegment = isMultiPartPublicSuffix(parts)
    ? parts[parts.length - 3]
    : secondLevel;

  const formatted = formatDomainBrandLabel(brandSegment);
  return formatted.length >= 2 ? formatted : clean;
}

/**
 * Returns an unspoofable, simple general website title (e.g. "Reddit", "CarGurus", "IRS")
 * derived strictly from the validated `source.url` hostname so tampered `domain` or `publisher`
 * fields can never spoof a different website's brand name.
 */
export function formatCitationSiteName(
  source: Pick<MessageCitation, 'url' | 'domain' | 'publisher'>
): string {
  const verifiedHost = extractDisplayDomainFromUrl(source.url);
  if (verifiedHost) {
    return getFriendlySiteName(verifiedHost);
  }
  const fallbackDomain = String(source.domain || '')
    .toLowerCase()
    .replace(/^(?:www\.)+/, '')
    .replace(/\.+$/, '')
    .trim();
  if (fallbackDomain) {
    return getFriendlySiteName(fallbackDomain);
  }
  return String(source.publisher || '').trim() || 'Web source';
}

/**
 * Strictly derives a privacy-safe, public registrable domain from `rawUrl` for favicon lookup:
 * - Never trusts `source.domain` and never forwards paths or query strings.
 * - Collapses arbitrary/tenant subdomains (e.g. `company.zendesk.com`, `old.reddit.com`,
 *   `m.cargurus.com`, `en.m.wikipedia.org`) to the registrable root domain (except curated
 *   public brand subdomains) so user-specific subdomains never leak to icon CDNs.
 * - Never strips brand labels on multi-part public suffixes (`mobile.co.uk`, `shop.m.com`).
 */
export function extractFaviconDomain(rawUrl: string): string | null {
  if (!isSafeExternalCitationUrl(rawUrl)) return null;
  const bareHost = extractDisplayDomainFromUrl(rawUrl);
  if (!bareHost) return null;

  let target = bareHost;
  if (!DISTINCT_PUBLIC_SUBDOMAINS.has(bareHost)) {
    const parts = bareHost.split('.').filter(Boolean);
    const suffixLen = isMultiPartPublicSuffix(parts) ? 2 : 1;
    const registrableLen = suffixLen + 1;
    if (parts.length > registrableLen) {
      target = parts.slice(-registrableLen).join('.');
    }
  }

  if (!isValidPublicHostname(target)) return null;
  const tld = target.split('.').pop() || '';
  if (HIGH_ABUSE_TLDS.has(tld) || isPrivateOrShortenerHost(target)) return null;
  return target;
}

/**
 * Privacy-first cookieless domain-only favicon cascade:
 * 1) DuckDuckGo IP3 icon CDN (cookieless, privacy-first, registrable domain only)
 * 2) Cookieless `gstatic.com` faviconV2 fallback (never cookie-bearing `www.google.com`)
 */
export function getFaviconUrls(rawUrl: string): string[] {
  const domain = extractFaviconDomain(rawUrl);
  if (!domain) return [];
  return [
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`,
    `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encodeURIComponent(`https://${domain}`)}&size=64`,
  ];
}

export function getSiteMonogram(siteName: string): string {
  const match = String(siteName || '').trim().match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : '';
}

/**
 * Returns up to `maxIcons` distinct-site sources so multi-source pills show overlapping logos
 * for different websites (e.g. Reddit + CarGurus) without duplicating the same logo twice.
 */
export function getDeduplicatedPillSources(
  sources: MessageCitation[],
  maxIcons = 2
): MessageCitation[] {
  const picked: MessageCitation[] = [];
  const seenHosts = new Set<string>();
  const seenNames = new Set<string>();
  for (const src of sources) {
    const hostKey = extractFaviconDomain(src.url) || extractDisplayDomainFromUrl(src.url);
    const nameKey = formatCitationSiteName(src).toLowerCase();
    if ((hostKey && seenHosts.has(hostKey)) || (nameKey && nameKey !== 'web source' && seenNames.has(nameKey))) {
      continue;
    }
    if (hostKey) seenHosts.add(hostKey);
    if (nameKey && nameKey !== 'web source') seenNames.add(nameKey);
    picked.push(src);
    if (picked.length >= maxIcons) break;
  }
  return picked;
}
