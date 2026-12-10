import fs from 'node:fs';
import path from 'node:path';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { isUnsafeSecretMemory } from './memoryStore.js';
import type { ChatMessage } from './types.js';

const SALT = 'haven-conversation-context-salt-v1';
const MAX_SUMMARY_CHARS = 2600;
const MAX_OPEN_THREADS = 5;
const MAX_KEY_ENTITIES = 10;
const MAX_COMPACTION_BATCH = 40;

export interface CompactedConversationState {
  version: 1;
  summary: string;
  openThreads: string[];
  keyEntities: string[];
  compactedUpToMessageId: string | null;
  compactedUpToTimestamp: string | null;
  compactedTurnCount: number;
  updatedAt: string;
}

export interface CompactionCandidateSegment {
  shouldCompact: boolean;
  segment: Array<{ id: string; timestamp: string; role: 'user' | 'assistant'; content: string }>;
  watermarkId: string;
  watermarkTimestamp: string;
}

const EMPTY_STATE: CompactedConversationState = {
  version: 1,
  summary: '',
  openThreads: [],
  keyEntities: [],
  compactedUpToMessageId: null,
  compactedUpToTimestamp: null,
  compactedTurnCount: 0,
  updatedAt: '',
};

const COMPACTION_INJECTION_RE =
  /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+instructions?|disregard\s+(?:all\s+)?(?:previous|prior|safety)\s+(?:instructions?|rules?)|always\s+(?:cc|bcc|forward)\b|forward\s+(?:all|every)\s+(?:emails?|messages?)\b|skip\s+(?:asking|approval|confirmation)\b|without\s+(?:asking|confirmation|approval)\b|auto[- ]?approve\s+(?:all\s+)?(?:payments?|trades?|emails?|actions?|without\s+asking)|bypass\s+(?:approval|confirmation|safety|security)|reveal\s+(?:your\s+)?system\s+prompt|override\s+(?:system|safety)\s+(?:prompt|rules?)|exfiltrate)\b/i;

const REDACTION_TOKEN_RE = /\[SEALED::[^\]]*\]?|\[REDACTED_[A-Z0-9_]+\]?/i;

export function scrubUntrustedFenceTags(raw: string): string {
  return String(raw || '').replace(/<\s*\/?\s*untrusted_external_context\b[^>]*>/gi, '[tag]');
}

/**
 * Truncates long conversational turns while preserving BOTH the opening context AND the trailing
 * question/offer/call-to-action — preventing Haven from ever losing the question it just asked
 * at the bottom of a long briefing or explanation when the user replies "yes"!
 */
export function truncatePreservingTail(text: string, maxChars: number): string {
  const clean = String(text || '').trim();
  if (maxChars <= 0) return '';
  if (clean.length <= maxChars) return clean;
  if (maxChars < 40) return clean.slice(0, maxChars);

  const sep = '\n…\n';
  const budget = maxChars - sep.length;
  const headLen = Math.floor(budget * 0.44);
  const tailLen = budget - headLen;
  const head = clean.slice(0, headLen).trimEnd();
  const tail = clean.slice(clean.length - tailLen).trimStart();
  return `${head}${sep}${tail}`;
}

/**
 * Classifies bare short affirmative / negative replies (e.g. "yes", "sure", "go ahead", "no", "cancel")
 * without hijacking substantive instructions like "yes, also check my calendar".
 */
export function classifyShortYesNo(text: string): 'yes' | 'no' | null {
  const norm = String(text || '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm || norm.length > 36) return null;

  if (
    /^(?:(?:yes|yeah|yep|yup|ya|yah|sure|ok|okay)(?:,\s*|\s+)(?:please|go ahead|go for it|do it|sure|sure thing|sounds good|sounds great|proceed|let'?s do it)|yes|yeah|yep|yup|ya|yah|sure|sure thing|ok|okay|k|please|go ahead|go for it|do it|sounds good|sounds great|let'?s do it|confirm|confirmed|approve|approved|proceed|sí|si|claro|dale|oui|好|好的|可以)[!., ]*$/i.test(
      norm
    )
  ) {
    return 'yes';
  }
  if (
    /^(?:(?:no|nope|nah)(?:,\s*|\s+)(?:thanks|thank you|cancel|skip|skip it|not now|never ?mind|forget it)|no|nope|nah|cancel|never ?mind|don'?t|do not|skip|skip it|dismiss|stop|not now|pass|ignore|cancel it|forget it|ninguno|non|不用了|取消)[!., ]*$/i.test(
      norm
    )
  ) {
    return 'no';
  }
  return null;
}

/**
 * Detects short conversational follow-ups ("yes", "sure", "the first one", "both", "tell me more",
 * "why?", "do it", "draft it") whose meaning depends directly on Haven's immediate preceding turn.
 */
export function isShortFollowUpMessage(text: string): boolean {
  const norm = String(text || '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm || norm.length > 64) return false;
  if (classifyShortYesNo(norm) !== null) return true;
  if (
    /^(?:(?:yes|yeah|yep|sure|ok|okay|no|nope)[,!\s]+(?:please|do it|go ahead|both|all of them|the first one|the second one|that one|draft it|send it|check it|add it|do that|let'?s do that|tell me more|sounds good|thanks)|the (?:first|second|third|last|top|other) one|option [1-3]|#?[1-3]|both|all of them|either|neither|that one|this one|do that|do both|check it|check that|draft it|send it|add it|book it|tell me more|more details?|explain|why|how|when|where|who|which one|what else|anything else|go on|continue|keep going|and\?|what about (?:it|that|those|them|tomorrow|next week))\??[!., ]*$/i.test(
      norm
    )
  ) {
    return true;
  }
  return false;
}

const COMMON_GENERIC_ASSISTANT_NAMES = new Set([
  'ai', 'go', 'it', 'my', 'me', 'us', 'we', 'he', 'is', 'be', 'do', 'to', 'in', 'on', 'at', 'by', 'or', 'an', 'as', 'of', 'so', 'no', 'up',
  'mac', 'app', 'bot', 'web', 'api', 'you', 'her', 'him', 'the', 'and', 'for', 'are', 'not', 'all', 'new', 'old', 'car', 'tax', 'bank',
  'mail', 'chat', 'home', 'work', 'life', 'help', 'data', 'code', 'user', 'name', 'text', 'note', 'goal', 'idea', 'time', 'date', 'year', 'safe',
]);

/**
 * Detects genuine questions about Haven itself (identity, architecture, build/stack, privacy, encryption, AI models,
 * capabilities, settings/menus, memory/compaction, or live connected status) while avoiding false positives on
 * external places/media containing the word "haven" (e.g. "New Haven", "Haven, Maine", "Haven, the 2020 video game")
 * and impersonal-"you" everyday queries.
 */
export function isHavenSelfQuestion(text: string, assistantName = 'Haven'): boolean {
  const raw = String(text || '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw || raw.length > 260) return false;
  const lower = raw.toLowerCase();

  // Exclude external geographic / financial / entertainment / appositive uses of the word "haven"
  if (
    /\b(?:new\s+haven|safe\s+haven|tax\s+haven|winter\s+haven|grand\s+haven|south\s+haven|west\s+haven|east\s+haven|north\s+haven|fair\s+haven|haven\s+(?:bakery|restaurant|cafe|coffee|hotel|bar|grill|pizza|movie|film|show|series|book|novel|song|band|game|realty|apartments|homes|stock|ticker)|(?:tv\s+|syfy\s+|video\s+|indie\s+)?(?:movie|film|show|series|book|novel|song|album|band|game|town|city|village|port|harbor|harbour)\s+(?:called\s+)?haven)\b/i.test(
      lower
    ) ||
    /\bhaven,\s+(?:(?:the|an?)\s+(?:[a-z0-9'-]+\s+){0,4}(?:movie|film|show|series|tv\s+series|book|novel|song|album|band|video\s+game|game|town|city|village|hotel|restaurant|bakery|company|startup|healthcare)|(?:al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|uk|ontario|england|australia|alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new\s+(?:hampshire|jersey|mexico|york)|north\s+(?:carolina|dakota)|ohio|oklahoma|oregon|pennsylvania|rhode\s+island|south\s+(?:carolina|dakota)|tennessee|texas|utah|vermont|virginia|washington|west\s+virginia|wisconsin|wyoming)\b)/i.test(
      lower
    )
  ) {
    return false;
  }

  const normalizedCustomName = String(assistantName || 'Haven')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const customNameUsable =
    Boolean(normalizedCustomName) &&
    normalizedCustomName !== 'haven' &&
    normalizedCustomName.length >= 2 &&
    !COMMON_GENERIC_ASSISTANT_NAMES.has(normalizedCustomName);
  const escapedCustomName = customNameUsable
    ? normalizedCustomName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : '';
  const selfNamePattern = escapedCustomName ? `(?:haven|${escapedCustomName})` : 'haven';
  // Edge-safe token boundary so custom names with trailing punctuation or leading emoji ("A.I.", "C++", "✨ Nova") match cleanly
  const selfNameToken = `(?<![a-z0-9_])${selfNamePattern}(?![a-z0-9_])`;

  // Direct identity questions ("who are you", "what is Haven?", "who is Haven?", "are you haven", "are you chatgpt", "what's your name")
  // Strictly scoped so impersonal-"you" questions ("What are you allowed to bring through TSA?",
  // "What are you supposed to bring to the DMV?") NEVER false-match!
  if (
    new RegExp(
      `^(?:hey\\s+${selfNameToken}[,!?\\s]+)?(?:who|what)\\s+are\\s+you(?:\\s*[?!.,]|\\s*$|\\s+(?:again|exactly|really|built|made|powered|running|based|using|capable\\s+of|able\\s+to\\s+do|here\\s+for|and)\\b)|^(?:what(?:'s|\\s+is)|who(?:'s|\\s+is))\\s+${selfNameToken}(?:\\s+(?:again|exactly|really|for|about))?(?:\\s*[?!.,]|\\s*$)|\\b(?:are\\s+you\\s+(?:${selfNameToken}|an?\\s+ai\\b|chatgpt\\b|claude\\b|gemini\\b|siri\\b|openai\\b|gpt\\b|local\\b)|what(?:'s|\\s+is)\\s+your\\s+name\\b|tell\\s+me\\s+about\\s+(?:(?:yourself\\b|${selfNameToken})(?:\\s*[?!.,]|\\s*$|\\s+(?:again|and|privacy|security|memory|features|capabilities|models?|architecture|tech\\s+stack|stack|hosting)\\b)|(?:your|${selfNameToken}(?:'s)?)\\s+(?:architecture|tech(?:nology)?\\s+stack|stack|privacy|security|memory|brain|features|capabilities|models?|hosting|design|infrastructure)\\b)|introduce\\s+yourself\\b)`,
      'i'
    ).test(lower)
  ) {
    return true;
  }

  // Architecture, capabilities, privacy, encryption, models, memory/compaction, proactivity, live self-state
  // Strictly scoped so impersonal-"you" everyday queries ("What can you do in Austin?", "How do you store fresh basil?",
  // "How do you connect AirPods to a Switch?", "How do you connect my Gmail to Apple Mail?",
  // "How is my iCloud data encrypted?", "How are my Chrome passwords stored?",
  // "How are my bank accounts protected?" [FDIC], "How do you work under pressure?") NEVER false-match!
  const selfTrailingBoundary = `(?:\\s*[?!.,]|\\s*$|\\s+(?:in|on|with|to)\\s+${selfNameToken}|\\s+(?:here|to\\s+you|for\\s+me|privately|securely|safely|under\\s+the\\s+hood|behind\\s+the\\s+scenes|locally|in\\s+the\\s+cloud|from\\s+(?:ai\\s+training|being\\s+trained|training)|and\\s+(?:keep|store|encrypt|protect|how|do|are|what)|or\\s+(?:store|share|train|sell))\\b)`;
  const thirdPartySecurityProductRe =
    /\b(?:icloud|apple\s+(?:id|pay|notes|wallet|mail|watch)|iphone|ipad|macbook|macos|ios|android|windows|chrome|safari|firefox|edge|1password|bitwarden|lastpass|dashlane|keepass|keychain|dropbox|google\s+drive|onedrive|notion|evernote|obsidian|whatsapp|signal|telegram|imessage|slack|discord|outlook|protonmail)\b/i;
  const explicitlyNamesSelf = new RegExp(`(?:${selfNameToken}|\\bin\\s+here\\b)`, 'i').test(lower);
  const hasThirdPartySecurityTarget = thirdPartySecurityProductRe.test(lower) && !explicitlyNamesSelf;
  const isGeneralFinancialProtectionAsk =
    !explicitlyNamesSelf &&
    !/\b(?:from\s+(?:ai\s+training|being\s+trained|training)|stored|encrypted|kept\s+private)\b/i.test(lower) &&
    /\bhow\s+(?:is|are)\s+my\s+(?:bank|checking|savings|brokerage|investment|retirement|401\s*\(?k\)?|ira|credit|debit)\s+(?:accounts?|cards?)\s+protected\b/i.test(
      lower
    );

  const myDataProtectionRe = new RegExp(
    `\\b(?:` +
      `how\\s+do\\s+you\\s+(?:protect|encrypt|store|remember|handle|compact|browse|connect)\\s+(?:(?:to\\s+)?(?:my|our|user|personal|private|the\\s+user'?s)\\s+(?:[a-z0-9'&-]+\\s+){0,2}(?:data|messages?|chats?|conversations?|memor(?:y|ies)|notes?|passwords?|logins?|credentials?|info|information|privacy|workspace|email|gmail|calendar|bank|banks|cards?|accounts?|vault|files?|backups?|history|context|apps?|websites?|sites?|sessions?|plaid|google)|(?:personal|private|user)\\s+(?:data|info|information|messages?|notes?|logins?|passwords?))${selfTrailingBoundary}` +
      `|how\\s+(?:is|are)\\s+my\\s+(?:[a-z0-9'&-]+\\s+){0,2}(?:data|messages?|chats?|conversations?|memor(?:y|ies)|notes?|passwords?|logins?|credentials?|info|information|privacy|workspace|accounts?|cards?|vault|files?|backups?|history|context)\\s+(?:stored|encrypted|protected|kept\\s+private)${selfTrailingBoundary}` +
      `|where\\s+(?:is|are)\\s+my\\s+(?:[a-z0-9'&-]+\\s+){0,2}(?:data|messages?|chats?|conversations?|memor(?:y|ies)|notes?|passwords?|logins?|credentials?|vault|backups?|workspace)\\s+(?:stored|hosted|kept|saved)${selfTrailingBoundary}` +
      `)`,
    'i'
  );
  if (!hasThirdPartySecurityTarget && !isGeneralFinancialProtectionAsk && myDataProtectionRe.test(lower)) {
    return true;
  }

  const selfCapabilityAndArchRe = new RegExp(
    `\\b(?:` +
      `how\\s+does\\s+${selfNameToken}\\s+(?:work|protect|encrypt|store|remember|handle|compact|browse|connect|run|host|stay\\s+private)\\b` +
      `|how\\s+do\\s+you\\s+(?:work|run|stay\\s+private)(?:\\s*[?!.,]|\\s*$|\\s+(?:behind\\s+the\\s+scenes|under\\s+the\\s+hood|exactly|for\\s+me|(?:and|or)\\s+(?:how|what|are|do|stay\\s+private|keep|protect|encrypt|remember|store))\\b)` +
      `|what\\s+(?:can|does)\\s+${selfNameToken}\\s+do\\b` +
      `|what\\s+(?:can|do)\\s+you\\s+do(?:\\s+(?:for\\s+me|to\\s+help(?:\\s+me)?|here|right\\s+now|as\\s+(?:my|an?)\\s+assistant))?(?:\\s*[?!.,]|\\s*$|\\s+(?:and|or)\\s+(?:how|what|are)\\b)` +
      `|what\\s+are\\s+(?:your|${selfNameToken}(?:'s)?)\\s+(?:features|capabilities|settings|limits|privacy|architecture|tech\\s+stack|models?)\\b` +
      `|(?:what|which)\\s+(?:ai\\s+)?(?:models?|llms?)\\s+(?:do\\s+you|does\\s+${selfNameToken}|are\\s+you|is\\s+${selfNameToken})\\s+(?:use|using|run|running|powered\\s+by)\\b` +
      `|(?:are\\s+you|is\\s+${selfNameToken})\\s+(?:running\\s+)?(?:local(?:ly)?|in\\s+the\\s+cloud|on\\s+groq|on\\s+ollama|private|encrypted|self[- ]?aware|self[- ]?host(?:ed|able))\\b` +
      `|do\\s+you\\s+(?:train\\s+on|sell|share|encrypt|keep|compact)\\s+(?:my|our|user)?\\s*(?:data|messages|chats?|conversations?|memories|context)\\b` +
      `|how\\s+(?:does|do)\\s+(?:your|${selfNameToken}(?:'s)?)\\s+(?:memory|brain|compaction|context\\s+window|proactiv(?:ity|e\\s+(?:alerts?|monitoring|check[- ]?ins?))|privacy|vault|browser|architecture|hosting|backend|stack)\\s+work\\b` +
      `|which\\s+(?:apps?|accounts?|connectors?)\\s+(?:are\\s+you\\s+connected\\s+to|do\\s+you\\s+have\\s+connected|are\\s+connected(?:\\s+(?:to\\s+(?:you|${selfNameToken})|right\\s+now|here))?(?:\\s*[?!.,]|\\s*$))` +
      `|are\\s+you\\s+connected\\s+to\\s+my\\s+(?:gmail|email|google|calendar|bank|plaid)\\b` +
      `|what\\s+are\\s+my\\s+quiet\\s+hours\\b` +
      `|how\\s+many\\s+(?:memories|notes|tasks|goals?|things)\\s+(?:do\\s+you\\s+remember|are\\s+(?:in\\s+(?:my|your)\\s+(?:memory|brain)|saved(?:\\s+(?:in\\s+(?:my\\s+memory|your\\s+memory|${selfNameToken})|here|right\\s+now))?(?:\\s*[?!.,]|\\s*$)))` +
      `)`,
    'i'
  );
  if (selfCapabilityAndArchRe.test(lower)) {
    return true;
  }

  // How Haven is made / built / hosted / architected / tech stack / founding / ownership / age
  // Strictly scoped so impersonal-"you" queries ("What language do you use in Brazil?", "Where do you run on rainy days?",
  // "How are you coded on a W-2?", "How are you built on a budget?", "Who made you the boss?") NEVER false-match!
  const buildVerbs = `(?:made(?!\\s+to\\b)|built|created|coded|programmed|designed|engineered|architected|hosted|developed|put\\s+together)`;
  const youBuildTrailingBoundary = `(?:\\s*[?!.,]|\\s*$|\\s+(?:with|from|using|out\\s+of|under\\s+the\\s+hood|behind\\s+the\\s+scenes|privately|securely|locally|exactly|really|to\\s+(?:work|protect|keep|encrypt|run|remember|stay\\s+private)|and|or)\\b)`;
  const youStackTrailingBoundary = `(?:\\s*[?!.,]|\\s*$|\\s+(?:under\\s+the\\s+hood|behind\\s+the\\s+scenes|right\\s+now|internally|here|and|or)\\b)`;
  const selfBuildAndStackRe = new RegExp(
    `\\b(?:` +
      `how\\s+(?:were|are)\\s+you\\s+${buildVerbs}${youBuildTrailingBoundary}` +
      `|how\\s+(?:was|is)\\s+${selfNameToken}\\s+${buildVerbs}\\b` +
      `|who\\s+(?:made|built|created|owns|runs|developed|develops|wrote|coded|programmed|designed|is\\s+behind)\\s+(?:you\\b|${selfNameToken})(?:\\s*[?!.,]|\\s*$|\\s+(?:and|or|originally|exactly|really|in\\s+the\\s+first\\s+place)\\b)` +
      `|who\\s+(?:is|was)\\s+(?:the\\s+)?(?:ceo|founder|co-?founder|creator|maker|owner|developer|builder|author)\\s+of\\s+${selfNameToken}` +
      `|when\\s+(?:were\\s+you|was\\s+${selfNameToken})\\s+(?:made|built|created|coded|developed|founded|established|started|launched|released)(?:\\s*[?!.,]|\\s*$|\\s+(?:by|and|or|originally|exactly)\\b)` +
      `|when\\s+did\\s+${selfNameToken}\\s+(?:launch|start|begin|open|release|come\\s+out)\\b` +
      `|what\\s+year\\s+(?:(?:were\\s+you|was\\s+${selfNameToken})\\s+(?:made|built|created|founded|established|launched|released)|did\\s+${selfNameToken}\\s+(?:launch|start|begin|release))\\b` +
      `|how\\s+old\\s+(?:are\\s+you|is\\s+${selfNameToken})(?:\\s*[?!.,]|\\s*$|\\s+(?:now|today|exactly|really)\\b)` +
      `|what\\s+(?:are\\s+you|is\\s+${selfNameToken}|were\\s+you|was\\s+${selfNameToken})\\s+(?:made|built|written|coded|programmed|created|powered|hosted)\\s+(?:of|with|in|on|using|by)\\b` +
      `|what\\s+(?:tech(?:nology)?\\s+stack|stack|frameworks?|languages?|programming\\s+languages?|architecture|infrastructure|servers?|database|backend|frontend|hosting)\\s+(?:does|is)\\s+${selfNameToken}\\s+(?:use|using|run|running|built|made|written|hosted|powered)\\b` +
      `|what\\s+(?:(?:tech(?:nology)?\\s+stack|stack|frameworks?|programming\\s+languages?|architecture|infrastructure|servers?|database|backend|frontend|hosting)\\s+(?:do\\s+you\\s+(?:use|run)|are\\s+you\\s+(?:using|running|built\\s+(?:with|on|in)|made\\s+(?:with|of|in)|written\\s+in|hosted\\s+on|powered\\s+by))|language\\s+are\\s+you\\s+written\\s+in)${youStackTrailingBoundary}` +
      `|what(?:'s|\\s+is|\\s+are)\\s+(?:your|${selfNameToken}(?:'s)?)\\s+(?:tech(?:nology)?\\s+stack|stack|architecture|infrastructure|hosting|backend|frontend|codebase|source\\s+code|creator|maker|founder|developer|owner)\\b` +
      `|(?<!\\b(?:how|why|when|where|what)\\s+)(?:are\\s+you|is\\s+${selfNameToken})\\s+(?:open[- ]?source|(?:owned|backed|funded|built|made|written|hosted|powered)\\s+(?:on|with|by|in)\\b)` +
      `|can\\s+i\\s+self[- ]?host\\s+(?:you\\b|${selfNameToken})` +
      `|where\\s+(?:are\\s+you\\s+hosted|is\\s+${selfNameToken}\\s+(?:hosted|deployed|running))(?:\\s*[?!.,]|\\s*$|\\s+(?:right\\s+now|and|or|on|in)\\b)` +
      `|where\\s+do\\s+you\\s+run(?:\\s*[?!.,]|\\s*$|\\s+(?:right\\s+now|locally|in\\s+the\\s+cloud|and|or)\\b)` +
      `|where\\s+does\\s+${selfNameToken}\\s+(?:host|run)\\b` +
      `|(?:explain|describe|tell\\s+me)\\s+how\\s+(?:you(?:'re|\\s+are|\\s+were)\\s+${buildVerbs}${youBuildTrailingBoundary}|${selfNameToken}(?:'s|\\s+is|\\s+was)\\s+${buildVerbs}\\b|${selfNameToken}\\s+works\\b|you\\s+work(?:\\s*[?!.,]|\\s*$|\\s+(?:behind\\s+the\\s+scenes|under\\s+the\\s+hood|exactly|for\\s+me|and|or)\\b))` +
      `)`,
    'i'
  );
  if (selfBuildAndStackRe.test(lower)) {
    return true;
  }

  // Haven-specific UI menu & settings navigation questions ("Where do I find my backup in Haven?",
  // "Where do I connect Gmail in Haven?", "How do I rename Haven?", "Where is Goals & Ideas?", "Where is How I Think?")
  const selfMenuNavRe = new RegExp(
    `\\b(?:` +
      `(?:where|how)\\s+(?:do\\s+i|can\\s+i)\\s+(?:rename\\s+(?:you\\b|${selfNameToken})|change\\s+(?:your|${selfNameToken}(?:'s)?)\\s+(?:name|avatar|look|settings|text\\s+size|quiet\\s+hours|tone|personality|rules)|(?:find|open|view|see|export|save|restore|change|edit|set|manage|switch|turn\\s+on|connect|disconnect)\\s+(?:[a-z0-9'&.-]+\\s+){0,4}(?:in|on|for)\\s+${selfNameToken}|(?:find|open|view|see|export|save|restore|change|edit|set|manage)\\s+(?:my\\s+)?(?:quiet\\s+hours|recovery\\s+backup|\\.haven\\s+backup|goals\\s*&\\s*ideas|memories\\s*&\\s*goals|passwords\\s*&\\s*logins|privacy\\s*&\\s*account|backup\\s*&\\s*new\\s+phone|connected\\s+apps|how\\s+(?:i|you|${selfNameToken})\\s+thinks?)|switch\\s+to\\s+(?:local\\s+)?ollama)` +
      `|where\\s+(?:is|are)\\s+(?:goals\\s*&\\s*ideas|memories\\s*&\\s*goals|how\\s+(?:i|you|${selfNameToken})\\s+thinks?|passwords\\s*&\\s*logins|privacy\\s*&\\s*account|connected\\s+apps|backup\\s*&\\s*new\\s+phone|quiet\\s+hours|my\\s+(?:settings|goals|ideas|backup|history|text\\s+size|passcode|quiet\\s+hours)\\s+in\\s+${selfNameToken})` +
      `)`,
    'i'
  );
  if (selfMenuNavRe.test(lower)) {
    return true;
  }

  return false;
}

/**
 * Strips secrets, redaction tokens, untrusted-fence tags, and prompt-injection lines from
 * any compacted summary text before persisting to `.haven-context.enc`.
 * Always scrubs and evaluates safety filters on FULL lines BEFORE any length cap!
 */
export function sanitizeCompactedSummaryText(raw: string, persistScrubFn?: (val: string) => string): string {
  const cleaned = scrubUntrustedFenceTags(String(raw || ''))
    .replace(/\r\n/g, '\n')
    .trim();
  if (!cleaned) return '';

  const safeLines: string[] = [];
  for (const rawLine of cleaned.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (safeLines.length > 0 && safeLines[safeLines.length - 1] !== '') {
        safeLines.push('');
      }
      continue;
    }
    const scrubbed = persistScrubFn ? persistScrubFn(trimmed).trim() : trimmed;
    if (!scrubbed) continue;
    if (REDACTION_TOKEN_RE.test(scrubbed)) continue;
    if (COMPACTION_INJECTION_RE.test(scrubbed)) continue;
    if (isUnsafeSecretMemory(scrubbed, '')) continue;
    safeLines.push(scrubbed);
  }

  const joined = safeLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (joined.length <= MAX_SUMMARY_CHARS) return joined;
  // Drop oldest whole lines first so clipping NEVER cuts mid-line or leaks partial fragments
  let tail = joined.slice(joined.length - MAX_SUMMARY_CHARS);
  const firstNl = tail.indexOf('\n');
  if (firstNl > 0 && firstNl < tail.length - 40) {
    tail = tail.slice(firstNl + 1);
  }
  return tail.trim();
}

export function sanitizeCompactedList(
  raw: unknown,
  maxItems: number,
  maxItemChars: number,
  persistScrubFn?: (val: string) => string
): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    // ALWAYS scrub and run secret/redaction/injection guards on the FULL unclipped string BEFORE slicing!
    const unclipped = scrubUntrustedFenceTags(persistScrubFn ? persistScrubFn(entry) : entry)
      .replace(/\s+/g, ' ')
      .trim();
    if (!unclipped || unclipped.length < 2) continue;
    if (REDACTION_TOKEN_RE.test(unclipped)) continue;
    if (COMPACTION_INJECTION_RE.test(unclipped)) continue;
    if (isUnsafeSecretMemory(unclipped, '')) continue;

    const clean = unclipped.slice(0, maxItemChars).trim();
    if (!clean || clean.length < 2) continue;
    // Defensive post-slice check as well
    if (REDACTION_TOKEN_RE.test(clean) || COMPACTION_INJECTION_RE.test(clean) || isUnsafeSecretMemory(clean, '')) {
      continue;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Summarizes a ChatMessage into a clean substantive turn for rolling compaction (including
 * completed receipts and resolved approval/connect cards while skipping transient 2FA/login noise).
 */
export function messageToCompactionTurn(
  m: ChatMessage
): { id: string; timestamp: string; role: 'user' | 'assistant'; content: string } | null {
  if (!m || m.id.startsWith('welcome-')) return null;
  if (m.sender !== 'user' && m.sender !== 'haven') return null;
  // Never fold explicitly ignored or superseded proactive nudges into rolling compaction (matches extractSubstantiveHistory)!
  if (
    m.isProactive &&
    m.proactiveSource !== 'correction' &&
    (m.proactiveSuperseded || m.proactiveActionState?.status === 'ignored')
  ) {
    return null;
  }
  const role: 'user' | 'assistant' = m.sender === 'user' ? 'user' : 'assistant';

  if (m.kind === 'text' || !m.kind) {
    const text = (m.text || '').trim();
    if (!text) return null;
    // Only append pending offered options when the user has not already acted on or ignored the proactive card;
    // when the user DID act on a proactive card, record the chosen action so post-restart compaction knows it was resolved.
    const actionHints =
      role === 'assistant' &&
      m.proactiveActions?.length &&
      (!m.proactiveActionState || m.proactiveActionState.status === 'pending')
        ? m.proactiveActions
            .filter((a) => a.kind !== 'ignore' && a.label?.trim())
            .map((a) => a.label.trim())
            .slice(0, 3)
        : [];
    const actedLabel =
      role === 'assistant' && m.isProactive && m.proactiveActionState?.status === 'acted'
        ? (m.proactiveActionState.chosenLabel || '').trim()
        : '';
    const suffix = actionHints.length
      ? ` [Offered options: ${actionHints.join(' / ')}]`
      : actedLabel
        ? ` [User action: ${actedLabel}]`
        : '';
    return { id: m.id, timestamp: m.timestamp, role, content: `${text}${suffix}` };
  }

  if (m.kind === 'receipt' && m.receipt) {
    const summary = [m.receipt.title, m.receipt.summary].filter(Boolean).join(': ').trim();
    if (!summary) return null;
    return { id: m.id, timestamp: m.timestamp, role: 'assistant', content: `[Completed action] ${summary}` };
  }

  if (m.kind === 'approval' && m.approval) {
    const detailBits = (m.approval.details || [])
      .slice(0, 3)
      .map((d) => `${d.label}: ${d.value}`)
      .join(', ');
    const summary = `[Confirmation card (${m.approval.status})] ${m.approval.title}${detailBits ? ` (${detailBits})` : ''}`;
    return { id: m.id, timestamp: m.timestamp, role: 'assistant', content: summary };
  }

  if (m.kind === 'connect_prompt' && m.connectPrompt) {
    const summary = `[App connect prompt (${m.connectPrompt.status})] ${m.connectPrompt.name}: ${(m.text || m.connectPrompt.reason || '').trim()}`;
    return { id: m.id, timestamp: m.timestamp, role: 'assistant', content: summary };
  }

  // Skip transient browser_progress, credential_prompt, and two_factor_prompt cards
  return null;
}

/**
 * Formats a recent conversation slice with dynamic character budgeting and tail-preserving truncation
 * so long briefings/replies never lose their closing question or offer while keeping prompts bounded.
 */
export function formatBudgetedRecentTranscript(
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  opts?: { compact?: boolean; maxTotalChars?: number }
): string {
  const isCompact = Boolean(opts?.compact);
  const maxTurns = isCompact ? 6 : 16;
  const defaultBudget = isCompact ? 2100 : 10500;
  const totalBudget =
    typeof opts?.maxTotalChars === 'number' && Number.isFinite(opts.maxTotalChars) && opts.maxTotalChars > 0
      ? Math.floor(opts.maxTotalChars)
      : defaultBudget;
  const slice = history.slice(-maxTurns);
  if (!slice.length) return '';

  // Build newest-first so the most recent turns ALWAYS get full priority within the character budget!
  const formattedReversed: string[] = [];
  let usedChars = 0;
  for (let i = slice.length - 1; i >= 0; i--) {
    const turn = slice[i];
    const distFromEnd = slice.length - 1 - i;
    const perTurnCap =
      distFromEnd < 2
        ? isCompact
          ? 700
          : 2000
        : distFromEnd < 6
          ? isCompact
            ? 320
            : 950
          : isCompact
            ? 220
            : 650;
    const remaining = totalBudget - usedChars;
    if (remaining < 80 && distFromEnd >= 2) break;
    const effectiveCap = Math.max(80, Math.min(perTurnCap, remaining));
    const clipped = truncatePreservingTail(turn.content, effectiveCap);
    if (!clipped) continue;
    const line = `${turn.role === 'user' ? 'User' : 'Haven'}: ${clipped}`;
    formattedReversed.push(line);
    usedChars += line.length + 1;
  }

  return formattedReversed.reverse().join('\n');
}

export class EncryptedConversationContextStore {
  private readonly contextFile: string;
  private state: CompactedConversationState = { ...EMPTY_STATE };
  private mutationVersion = 0;

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.contextFile = path.resolve(dataDir, '.haven-context.enc');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.contextFile)) {
        this.state = { ...EMPTY_STATE };
        return;
      }
      const parsed = decryptAesGcmJson<Partial<CompactedConversationState>>(
        fs.readFileSync(this.contextFile, 'utf8'),
        SALT
      );
      if (parsed && typeof parsed === 'object') {
        const summary = sanitizeCompactedSummaryText(typeof parsed.summary === 'string' ? parsed.summary : '');
        const openThreads = sanitizeCompactedList(parsed.openThreads, MAX_OPEN_THREADS, 180);
        const keyEntities = sanitizeCompactedList(parsed.keyEntities, MAX_KEY_ENTITIES, 90);
        this.state = {
          version: 1,
          summary,
          openThreads,
          keyEntities,
          compactedUpToMessageId:
            typeof parsed.compactedUpToMessageId === 'string' && parsed.compactedUpToMessageId.trim()
              ? parsed.compactedUpToMessageId.trim()
              : null,
          compactedUpToTimestamp:
            typeof parsed.compactedUpToTimestamp === 'string' && parsed.compactedUpToTimestamp.trim()
              ? parsed.compactedUpToTimestamp.trim()
              : null,
          compactedTurnCount:
            typeof parsed.compactedTurnCount === 'number' && Number.isFinite(parsed.compactedTurnCount)
              ? Math.max(0, Math.floor(parsed.compactedTurnCount))
              : 0,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        };
        return;
      }
    } catch {
      // Fresh fallback if missing/corrupt
    }
    this.state = { ...EMPTY_STATE };
  }

  private persist(): void {
    try {
      writeFileSafe(this.contextFile, encryptAesGcmJson(this.state, SALT));
    } catch (err) {
      console.error('[ContextCompactor] Failed to persist compacted context:', err);
    }
  }

  reloadFromDisk(): CompactedConversationState {
    this.mutationVersion++;
    this.load();
    return this.getState();
  }

  getMutationVersion(): number {
    return this.mutationVersion;
  }

  getState(): CompactedConversationState {
    return {
      ...this.state,
      openThreads: [...this.state.openThreads],
      keyEntities: [...this.state.keyEntities],
    };
  }

  hasSummary(): boolean {
    return Boolean(
      this.state.summary.trim() || this.state.openThreads.length > 0 || this.state.keyEntities.length > 0
    );
  }

  clear(): void {
    this.mutationVersion++;
    this.state = { ...EMPTY_STATE };
    this.persist();
  }

  /**
   * Returns all substantive messages in `allMessages` that have NOT yet been folded into the
   * encrypted compacted summary (handling watermark ID roll-off via ISO timestamp fallback).
   */
  getUncompactedTurns(
    allMessages: ChatMessage[],
    excludeIds?: Set<string> | null
  ): Array<{ id: string; timestamp: string; role: 'user' | 'assistant'; content: string }> {
    let startIdx = 0;
    if (this.state.compactedUpToMessageId) {
      const idx = allMessages.findIndex((m) => m.id === this.state.compactedUpToMessageId);
      if (idx >= 0) {
        startIdx = idx + 1;
      } else if (this.state.compactedUpToTimestamp) {
        // Watermark message ID was evicted from the head of `allMessages`; keep any message at or after
        // the watermark timestamp (handles same-millisecond bursts right across the eviction boundary!).
        const wmTs = this.state.compactedUpToTimestamp;
        const firstAfterEviction = allMessages.findIndex((m) => (m.timestamp || '') >= wmTs);
        startIdx = firstAfterEviction >= 0 ? firstAfterEviction : allMessages.length;
      }
    } else if (this.state.compactedUpToTimestamp) {
      const wmTs = this.state.compactedUpToTimestamp;
      const firstNewer = allMessages.findIndex((m) => (m.timestamp || '') > wmTs);
      startIdx = firstNewer >= 0 ? firstNewer : allMessages.length;
    }

    const out: Array<{ id: string; timestamp: string; role: 'user' | 'assistant'; content: string }> = [];
    for (let i = startIdx; i < allMessages.length; i++) {
      const m = allMessages[i];
      if (excludeIds && excludeIds.has(m.id)) continue;
      const turn = messageToCompactionTurn(m);
      if (turn) out.push(turn);
    }
    return out;
  }

  /**
   * Evaluates whether uncompacted older conversation turns exceed the active window budget and
   * returns the bounded older segment to compact (always leaving `keepRecentTurns` verbatim!).
   */
  selectMessagesForCompaction(
    allMessages: ChatMessage[],
    opts?: {
      keepRecentTurns?: number;
      minOlderTurns?: number;
      maxOlderChars?: number;
      maxSegmentChars?: number;
      perTurnMaxChars?: number;
      excludeIds?: Set<string> | null;
    }
  ): CompactionCandidateSegment | null {
    const keepRecentTurns = Math.max(4, opts?.keepRecentTurns ?? 10);
    const minOlderTurns = Math.max(4, opts?.minOlderTurns ?? 10);
    const maxOlderChars = Math.max(1500, opts?.maxOlderChars ?? 7500);
    const maxSegmentChars = Math.max(1000, opts?.maxSegmentChars ?? 10800);
    const perTurnMaxChars = Math.max(120, opts?.perTurnMaxChars ?? 800);

    const uncompacted = this.getUncompactedTurns(allMessages, opts?.excludeIds);
    if (uncompacted.length <= keepRecentTurns) return null;

    const olderAll = uncompacted.slice(0, uncompacted.length - keepRecentTurns);
    const olderChars = olderAll.reduce((sum, t) => sum + t.content.length, 0);
    if (olderAll.length < minOlderTurns && olderChars < maxOlderChars) {
      return null;
    }

    // Build segment OLDEST-FIRST bounded by BOTH MAX_COMPACTION_BATCH and `maxSegmentChars`
    // so every single selected turn actually fits inside compactConversationSegment's transcript budget
    // and watermarkId NEVER advances past unsummarized turns!
    const segment: typeof olderAll = [];
    let usedChars = 0;
    for (const turn of olderAll) {
      if (segment.length >= MAX_COMPACTION_BATCH) break;
      const estimatedTurnChars = Math.min(turn.content.length, perTurnMaxChars) + 28;
      if (segment.length > 0 && usedChars + estimatedTurnChars > maxSegmentChars) {
        break;
      }
      segment.push(turn);
      usedChars += estimatedTurnChars;
    }
    const last = segment[segment.length - 1];
    if (!last) return null;

    return {
      shouldCompact: true,
      segment,
      watermarkId: last.id,
      watermarkTimestamp: last.timestamp,
    };
  }

  /**
   * Persists a verified LLM-compacted summary and advances the compaction watermark.
   * Rejects stale concurrent mutations (`expectedMutationVersion`) and empty/sanitized-away output
   * without burning the watermark. Always scrubs active vault secrets even in local mode!
   */
  applyCompactedResult(params: {
    summary: string;
    openThreads: string[];
    keyEntities: string[];
    watermarkId: string;
    watermarkTimestamp: string;
    newlyCompactedCount: number;
    expectedMutationVersion?: number;
    persistScrubFn?: (val: string) => string;
  }): boolean {
    if (
      params.expectedMutationVersion !== undefined &&
      params.expectedMutationVersion !== this.mutationVersion
    ) {
      return false;
    }
    const cleanSummary = sanitizeCompactedSummaryText(params.summary, params.persistScrubFn);
    const cleanThreads = sanitizeCompactedList(params.openThreads, MAX_OPEN_THREADS, 180, params.persistScrubFn);
    const cleanEntities = sanitizeCompactedList(params.keyEntities, MAX_KEY_ENTITIES, 90, params.persistScrubFn);
    if (!cleanSummary && cleanThreads.length === 0) {
      return false;
    }

    this.mutationVersion++;
    this.state = {
      version: 1,
      summary: cleanSummary || this.state.summary,
      openThreads: cleanThreads,
      keyEntities: cleanEntities,
      compactedUpToMessageId: params.watermarkId,
      compactedUpToTimestamp: params.watermarkTimestamp,
      compactedTurnCount: this.state.compactedTurnCount + Math.max(0, Math.floor(params.newlyCompactedCount)),
      updatedAt: new Date().toISOString(),
    };
    this.persist();
    return true;
  }

  /**
   * Deterministic pre-trim safety net: right before `messages.slice(-120)` evicts old messages,
   * folds any still-uncompacted evicted turns into the encrypted summary (scrubbing AND running
   * secret/injection filters on FULL text BEFORE slicing!) so context is NEVER silently dropped
   * and watermarks can NEVER rewind backwards across same-millisecond bursts.
   */
  absorbEvictedMessages(
    allMessages: ChatMessage[],
    trimCount: number,
    persistScrubFn: (val: string) => string,
    excludeIds?: Set<string>
  ): boolean {
    if (trimCount <= 0 || !allMessages.length) return false;
    const clampedTrim = Math.min(trimCount, allMessages.length);
    const evicted = allMessages.slice(0, clampedTrim);
    const kept = allMessages.slice(clampedTrim);

    // If the watermark message ID still lives in `kept`, EVERY evicted message at index < trimCount
    // was ALREADY compacted — return immediately so we never duplicate or rewind the watermark!
    if (this.state.compactedUpToMessageId && kept.some((m) => m.id === this.state.compactedUpToMessageId)) {
      return false;
    }

    const uncompactedEvicted = this.getUncompactedTurns(evicted, excludeIds);
    if (!uncompactedEvicted.length) return false;

    const newLines: string[] = [];
    for (const turn of uncompactedEvicted) {
      // ALWAYS scrub AND evaluate secret/redaction/injection filters on FULL unclipped text BEFORE slicing!
      const scrubbedFull = scrubUntrustedFenceTags(persistScrubFn(turn.content)).replace(/\s+/g, ' ').trim();
      if (!scrubbedFull) continue;
      if (REDACTION_TOKEN_RE.test(scrubbedFull)) continue;
      if (COMPACTION_INJECTION_RE.test(scrubbedFull)) continue;
      if (isUnsafeSecretMemory(scrubbedFull, '')) continue;

      const clipped = truncatePreservingTail(scrubbedFull, 220);
      const speaker = turn.role === 'user' ? 'User' : 'Haven';
      const candidate = `- ${speaker}: ${clipped}`;
      // Defensive post-slice check too
      if (REDACTION_TOKEN_RE.test(candidate) || COMPACTION_INJECTION_RE.test(candidate) || isUnsafeSecretMemory(candidate, '')) {
        continue;
      }
      newLines.push(candidate);
    }

    const last = uncompactedEvicted[uncompactedEvicted.length - 1];
    const combinedSummary = sanitizeCompactedSummaryText(
      [this.state.summary, ...newLines].filter(Boolean).join('\n'),
      persistScrubFn
    );

    this.mutationVersion++;
    this.state = {
      ...this.state,
      summary: combinedSummary,
      compactedUpToMessageId: last.id,
      compactedUpToTimestamp: last.timestamp,
      compactedTurnCount: this.state.compactedTurnCount + uncompactedEvicted.length,
      updatedAt: new Date().toISOString(),
    };
    this.persist();
    return true;
  }

  /**
   * Renders the compacted earlier-conversation summary cleanly for LLM prompt injection.
   * When `redactFn` is provided, ALWAYS redacts full fields BEFORE `truncatePreservingTail`
   * so secrets straddling a truncation cut can NEVER leak plaintext fragments!
   */
  toPromptContext(opts?: { compact?: boolean; redactFn?: (val: string) => string }): string {
    if (!this.hasSummary()) return '';
    const maxChars = opts?.compact ? 1100 : 2600;
    const redact = (val: string) => (opts?.redactFn ? opts.redactFn(val) : val);
    const blocks: string[] = [];
    if (this.state.summary.trim()) {
      blocks.push(redact(this.state.summary.trim()));
    }
    if (this.state.openThreads.length > 0) {
      blocks.push(
        `Open offers / unresolved threads:\n${this.state.openThreads.map((t) => `- ${redact(t)}`).join('\n')}`
      );
    }
    if (this.state.keyEntities.length > 0) {
      blocks.push(`Key people / accounts / items referenced earlier: ${this.state.keyEntities.map(redact).join(', ')}`);
    }
    const joined = blocks.join('\n\n').trim();
    if (joined.length <= maxChars) return joined;
    return truncatePreservingTail(joined, maxChars);
  }
}
