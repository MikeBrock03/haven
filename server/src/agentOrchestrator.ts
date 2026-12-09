import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { EncryptedBrainStore } from './brainStore.js';
import {
  CONNECTOR_META,
  extractProactiveMuteTarget,
  isAutomatedContactEmail,
  normalizeProactiveMuteEntry,
  parseAddressHeaderList,
  type CalendarEvent,
  type ConnectorId,
  type EmailSnippet,
  type LearnedContact,
  type LocalConnectorsStore,
} from './connectors.js';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import {
  assessAndSynthesizeLookup,
  assessAuthenticatedPageSufficiency,
  auditTurnForCorrection,
  buildFallbackChatMessages,
  consolidateBrainMemories,
  evaluateProactiveTaskOrGoal,
  generateMorningBriefing,
  generateProactiveMessage,
  planBrowserStep,
  routeUserTurn,
  runGroqBrowserSearch,
  sanitizeProactiveSuggestedActions,
  syncMemoriesFromTurn,
  synthesizeContextPreservingChatReply,
  synthesizeWebAnswer,
  triageProactiveGmail,
  verifyCorrectionWithWebResults,
  type GoogleActionIntent,
  type MemorySyncOp,
  type ProactiveSuggestedAction,
  type SiteCheckIntent,
} from './llmProviders.js';
import { analyzeLinkSafety, probeDomainMetadataSafely } from './linkSafety.js';
import { estimateTravelTime } from './locationService.js';
import { isUnsafeSecretMemory, type EncryptedMemoryStore } from './memoryStore.js';
import type { LocalProfileStore } from './profileStore.js';
import type { PushNotificationService } from './pushService.js';
import {
  createGoogleCalendarEvent,
  deleteGoogleCalendarEvent,
  fetchRealIcsCalendar,
  hasGoogleOAuthTokens,
  hasPlaidItems,
  searchGmailForContact,
  sendGoogleEmail,
  syncAllPlaidItems,
  syncGoogleCalendarAndGmail,
  trashGoogleEmail,
  updateGoogleCalendarEvent,
} from './realIntegrations.js';
import {
  addCalendarDays,
  formatCalendarEventWindow,
  formatDayAndTimeInZone,
  getZonedParts,
  sanitizeTimeZone,
  zonedWallClockToDate,
} from './timeUtils.js';
import type { BrowserFrame, ChatMessage, EngineConfig, ProactiveAction, ProactiveMeta } from './types.js';
import { isSharedMultiTenantDomain, normalizeBaseDomain, type EncryptedVault } from './vault.js';
import { isAllowedAuthHost, type EphemeralVMManager } from './vmManager.js';

interface PendingApprovalAction {
  approvalId: string;
  messageId: string;
  requiresLiveVm?: boolean;
  onApprove: () => Promise<void>;
  onReject: () => Promise<void>;
}

interface PendingConnectPrompt {
  promptId: string;
  messageId: string;
  connectorId: ConnectorId;
  originalUserMessage: string;
  originalUserMessageId?: string;
  fromProactiveAction?: boolean;
}

interface SiteLoginTarget {
  siteName: string;
  domain: string;
  loginUrl: string;
  dashboardUrl?: string;
  actionSummary: string;
  isActionIntent: boolean;
  needsNavigation?: boolean;
  conversationContext?: string;
}

interface RecentAuthenticatedSiteContext {
  site: SiteLoginTarget;
  vaultRef?: string;
  vaultBacked: boolean;
  hadSavedSession: boolean;
  rememberSession: boolean;
  authenticatedAt: number;
  lastUrl: string;
  lastTitle: string;
  pages: Array<{ url: string; title: string; text: string }>;
  availableSections: string[];
}

const RECENT_SITE_CONTEXT_TTL_MS = 30 * 60_000;

interface PendingCredentialPrompt {
  promptId: string;
  messageId: string;
  mode: 'save_and_login' | 'confirm_login';
  site: SiteLoginTarget;
  vaultRef?: string;
  originalGoal: string;
  hasLiveVm?: boolean;
}

interface PendingTwoFactorPrompt {
  promptId: string;
  messageId: string;
  site: SiteLoginTarget;
  /** Exact hostname observed when the 2FA card was created (pins external IdP challenges without wildcard trust) */
  expectedChallengeHost?: string;
  originalGoal: string;
  rememberSession: boolean;
  progressMsgId: string;
  steps: NonNullable<ChatMessage['browserSteps']>;
  attemptCount: number;
  /** Optional continuation callback for mid-session step-up 2FA during autonomous browser actions */
  onResumeAfterTwoFactor?: (
    authState: Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>,
    frame: BrowserFrame,
    filled?: boolean
  ) => Promise<void>;
}

const KNOWN_LOGIN_SITES: Array<{
  pattern: RegExp;
  siteName: string;
  domain: string;
  loginUrl: string;
  dashboardUrl?: string;
}> = [
  { pattern: /\bvanguard\b/i, siteName: 'Vanguard', domain: 'vanguard.com', loginUrl: 'https://logon.vanguard.com/logon', dashboardUrl: 'https://dashboard.web.vanguard.com/' },
  { pattern: /\bcapital\s*one\b/i, siteName: 'Capital One', domain: 'capitalone.com', loginUrl: 'https://verified.capitalone.com/auth/signin', dashboardUrl: 'https://myaccounts.capitalone.com/accountSummary' },
  { pattern: /\bfidelity\b/i, siteName: 'Fidelity', domain: 'fidelity.com', loginUrl: 'https://digital.fidelity.com/prgw/digital/login/full-page', dashboardUrl: 'https://digital.fidelity.com/ftgw/digital/portfolio/summary' },
  { pattern: /\bschwab\b/i, siteName: 'Charles Schwab', domain: 'schwab.com', loginUrl: 'https://client.schwab.com/Login/SignOn/CustomerCenterLogin.aspx' },
  { pattern: /\bchase\b/i, siteName: 'Chase', domain: 'chase.com', loginUrl: 'https://secure.chase.com/web/auth/dashboard', dashboardUrl: 'https://secure.chase.com/web/auth/dashboard' },
  { pattern: /\bbank of america\b|\bbofa\b/i, siteName: 'Bank of America', domain: 'bankofamerica.com', loginUrl: 'https://www.bankofamerica.com/' },
  { pattern: /\bamex\b|\bamerican express\b/i, siteName: 'American Express', domain: 'americanexpress.com', loginUrl: 'https://global.americanexpress.com/login', dashboardUrl: 'https://global.americanexpress.com/dashboard' },
  { pattern: /\bciti(bank|cards)?\b/i, siteName: 'Citi', domain: 'citi.com', loginUrl: 'https://online.citi.com/US/login.do' },
  { pattern: /\bwells\s*fargo\b/i, siteName: 'Wells Fargo', domain: 'wellsfargo.com', loginUrl: 'https://connect.secure.wellsfargo.com/auth/login/present' },
  { pattern: /\brobinhood\b/i, siteName: 'Robinhood', domain: 'robinhood.com', loginUrl: 'https://robinhood.com/login' },
  { pattern: /\bcoinbase\b/i, siteName: 'Coinbase', domain: 'coinbase.com', loginUrl: 'https://login.coinbase.com/' },
  { pattern: /\bamazon\b/i, siteName: 'Amazon', domain: 'amazon.com', loginUrl: 'https://www.amazon.com/ap/signin' },
  { pattern: /\bpg&?e\b/i, siteName: 'PG&E', domain: 'pge.com', loginUrl: 'https://www.pge.com/en/account/sign-in.html' },
  { pattern: /\bunited(\s+airlines)?\b/i, siteName: 'United', domain: 'united.com', loginUrl: 'https://www.united.com/en/us/signin' },
  { pattern: /\bdelta(\s+airlines)?\b/i, siteName: 'Delta', domain: 'delta.com', loginUrl: 'https://www.delta.com/login/loginPage' },
];

const HIGH_STAKES_CLICK_RE =
  /\b(place\s+(?:(?:your|this|my|a|an)\s+)?(?:buy\s+|sell\s+|market\s+|limit\s+)?(?:order|trade)|submit\s+(?:(?:your|this|my|a|an)\s+)?(?:(?:[a-z0-9]{1,12}\s+)?(?:buy\s+|sell\s+|market\s+|limit\s+)?)?(?:order|trade|payment|transfer|wire|application|booking|reservation)|(?:confirm|review|preview)\s+(?:&\s*|and\s+)(?:confirm|submit|place|buy|sell|order|trade|pay|purchase|transfer)|confirm\s+(?:(?:your|this|my|a|an)\s+)?(?:purchase|payment|transfer|wire|order|trade|booking|reservation)|complete\s+(?:(?:your|this|my|a|an)\s+)?(?:purchase|payment|transfer|checkout|order|trade|booking|reservation)|(?:pay|transfer|wire|send)\s+(?:now|[$£€¥]\s*[\d,]+(?:\.\d{1,2})?(?:\s+now)?|(?:(?:your|my|this|the|a|an)\s+)?(?:balance|bill|total|amount|due|money|funds|payment|transfer|wire|order)(?:\s+now)?)|send\s+(?:(?:buy|sell)\s+)?(?:order|payment|transfer|wire|money|funds)|execute\s+(?:(?:buy|sell)\s+)?(?:order|trade|transfer|wire|payment)|finish\s*(?:&|and)\s*pay|buy\s+now|sell\s+now|make\s+(?:a\s+)?(?:payment|transfer|wire)|authorize)\b/i;

export function isSafePreviewOrderLabel(label: string): boolean {
  const lbl = label.trim();
  if (!lbl) return false;
  return (
    /^(preview|review)\b/i.test(lbl) &&
    !/\b(submit|place|execute|confirm|buy|sell|pay|purchase|send|transfer|authorize)\b/i.test(lbl)
  );
}

export function isHighStakesSubmitClick(
  targetLabel: string | Array<string | undefined>,
  pageUrl: string,
  pageText: string
): boolean {
  const candidates = (Array.isArray(targetLabel) ? targetLabel : [targetLabel])
    .map((s) => (s || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (candidates.length === 0) return false;

  // Check EACH label candidate individually (button text AND aria-label separately!) so aria-label concatenation
  // like "Submit Submit VTI order" can NEVER defeat anchored review-screen matching!
  const allSafePreview = candidates.every((c) => isSafePreviewOrderLabel(c));
  if (allSafePreview) return false;

  const contextBlob = `${pageUrl} ${pageText.slice(0, 2000)}`;
  const isReviewOrPreviewContext =
    /(review\s+(?:your\s+)?order|order\s+preview|preview\s+order|order\s+summary|payment\s+summary|transfer\s+summary|pay\s+(?:your\s+)?bill|bill\s+pay|estimated\s+(?:total|cost|proceeds|value)|confirm\s+your\s+(?:order|trade|transfer|payment)|review\s+and\s+submit|\/(?:review|preview|confirm|checkout|pay[-_]?bill)\b)/i.test(
      contextBlob
    );

  for (const raw of candidates) {
    if (isSafePreviewOrderLabel(raw)) continue;
    if (HIGH_STAKES_CLICK_RE.test(raw)) return true;
    const stripped = raw.replace(/[\u2190-\u21ff\u25b6\u25ba\u279c\u27a1>→]+/g, '').trim();
    if (
      isReviewOrPreviewContext &&
      (/^(submit|confirm|confirm\s+order|place|execute|send|finish\s*(?:&|and)\s*pay|complete|buy|sell|pay|transfer|wire)$/i.test(stripped) ||
        /^(submit|confirm|place|buy|sell|send|pay|transfer|wire|complete)\s+(?:your\s+|my\s+|this\s+)?[a-z0-9.$£€¥,&-]{1,16}(?:\s+(?:order|now))?$/i.test(stripped))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Deterministic safety guard for strictly read-only authenticated website exploration:
 * blocks any transactional/mutating control (Buy, Sell, Trade, Transfer, Pay, Confirm, Approve,
 * Edit, Update, Enroll, Delete, Cancel, Close Account/Position, Sign Out, Submit)
 * while permitting strictly read-only view/history tabs (Balances & Holdings, Order History, Activity, etc.).
 */
export function isWriteOrTransactionalClick(targetLabel: string | Array<string | undefined>): boolean {
  const candidates = (Array.isArray(targetLabel) ? targetLabel : [targetLabel])
    .map((s) => (s || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (candidates.length === 0) return false;

  const safeHistoryCompoundRe =
    /^(?:view\s+|see\s+|show\s+)?(?:(?:my|your|all|recent|past)\s+)?(?:order|trade|transfer|payment|bill|transaction|deposit|withdrawal|dividend|tax|account)s?\s+(?:history|activity|statements?|receipts?|documents?|details?)$/i;
  const hardWriteVerbRe =
    /\b(?:buy|sell|place|submit|confirm|agree|approve|execute|accept|decline|reject|subscribe|unsubscribe|activate|enable|contribute|roll\s+over|reinvest|opt[- ]?(?:in|out)|(?:set\s+up|turn\s+on|manage)\s+autopay|add\s+(?:to\s+(?:cart|bag)|payment\s+method)|link\s+(?:bank|account|card)|order\s+now|complete\s+(?:payment|transfer|checkout|order|purchase)|upgrade|downgrade|renew|unlock\s+card|send|wire|pay|withdraw|rebalance|liquidate|redeem|rollover|delete|remove|close\s+(?:account|position|card|order|trade|policy|plan)|cancel|authorize|check\s*out|purchase|edit|change|update|save|schedule|exchange|disable|deactivate|disconnect|unlink|revoke|reset|book|reserve|freeze|lock\s+card|apply\s+now|enroll|unenroll|open\s+(?:an?\s+)?(?:new\s+)?account|move\s+(?:money|funds)|add\s+(?:funds|money|bank|card|account|beneficiary|recipient)|modify\s+(?:order|booking|reservation|transfer|payment|plan|allocation|contribution)|adjust\s+(?:allocation|contribution|order|limit|autopay|payment)|claim\s+(?:offer|reward|bonus|cashback|credit)|switch\s+(?:plan|fund|investment|account|tier)|pause\s+(?:subscription|plan|autopay|membership|card|transfer|payment)|(?:continue|proceed)\s+to\s+(?:payment|checkout|submit|confirm|order|transfer)|(?:log|sign)[-\s_]*(?:out|off)|funds|money|now|make)\b/i;
  const mutatingControlRe =
    /\b(?:buy|sell|trade|place\s+(?:an?\s+)?(?:order|trade)|submit|confirm|agree|approve|execute|accept|decline|reject|subscribe|unsubscribe|activate|enable|contribute|roll\s+over|reinvest|opt[- ]?(?:in|out)|(?:set\s+up|turn\s+on|manage)\s+autopay|add\s+(?:to\s+(?:cart|bag)|payment\s+method)|link\s+(?:bank|account|card)|order\s+now|complete\s+(?:payment|transfer|checkout|order|purchase)|upgrade|downgrade|renew|unlock\s+card|send|transfer|wire|pay|make\s+(?:a\s+)?payment|withdraw|deposit|rebalance|liquidate|redeem|rollover|delete|remove|close\s+(?:account|position|card|order|trade|policy|plan)|cancel|authorize|check\s*out|purchase|edit|change|update|save|schedule|exchange|disable|deactivate|disconnect|unlink|revoke|reset|book|reserve|freeze|lock\s+card|apply\s+now|enroll|unenroll|open\s+(?:an?\s+)?(?:new\s+)?account|move\s+(?:money|funds)|add\s+(?:funds|money|bank|card|account|beneficiary|recipient)|modify\s+(?:order|booking|reservation|transfer|payment|plan|allocation|contribution)|adjust\s+(?:allocation|contribution|order|limit|autopay|payment)|claim\s+(?:offer|reward|bonus|cashback|credit)|switch\s+(?:plan|fund|investment|account|tier)|pause\s+(?:subscription|plan|autopay|membership|card|transfer|payment)|(?:log|sign)[-\s_]*(?:out|off)|(?:continue|proceed)\s+to\s+(?:payment|checkout|submit|confirm|order|transfer))\b/i;

  for (const raw of candidates) {
    if (HIGH_STAKES_CLICK_RE.test(raw)) return true;
    if (safeHistoryCompoundRe.test(raw) && !hardWriteVerbRe.test(raw)) continue;
    if (mutatingControlRe.test(raw)) return true;
  }
  return false;
}

/**
 * Validates that a target URL during strictly read-only authenticated site exploration is
 * http(s), stays strictly on the same public-suffix base domain, and is not a logout/mutating route
 * (including SPA hash/query/suffixed routes like /#/logout, ?action=logout, /logout_confirm, /logoutPage).
 */
export function isAllowedReadOnlyUrl(rawUrl: string, expectedDomain: string): boolean {
  const cleanUrl = (rawUrl || '').trim();
  const expectedBase = normalizeBaseDomain(expectedDomain || '');
  if (!cleanUrl || !expectedBase || isSharedMultiTenantDomain(expectedBase)) return false;
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (normalizeBaseDomain(parsed.hostname) !== expectedBase) return false;
  const fullRoute = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  if (
    /(?:[\/#?&=])(?:(?:log[-_]?out|sign[-_]?out|log[-_]?off|sign[-_]?off)[a-z0-9_-]*|(?:delete[-_]?account|close[-_]?account|cancel[-_]?(?:order|flight|plan|subscription)|transfer[-_]?funds|submit[-_]?order|place[-_]?order|wire[-_]?transfer|disconnect[-_]?account|unlink[-_]?account|deactivate[-_]?account)(?:$|[^a-z]|_|page|confirm|now|session|callback|redirect|step|flow))/i.test(
      fullRoute
    ) ||
    /\/(?:accounts?|orders?|trades?|funds?|wires?|cards?|payments?|transfers?|subscriptions?|plans?)\/(?:delete|close|cancel|transfer|submit|execute|confirm|deactivate|disconnect|unlink|revoke|buy|sell|order)(?:$|[^a-z]|_)/i.test(
      fullRoute
    ) ||
    /\/session\/(?:end|destroy|invalidate)(?:$|[^a-z]|_)/i.test(fullRoute) ||
    /\/(?:checkout|unsubscribe|revoke|pay|payment|transfer|wire|buy|sell|pay[-_]?bill|bill[-_]?pay|make[-_]?payment|transfer[-_]?money|send[-_]?money|wire[-_]?funds|buy[-_]?stock|sell[-_]?stock|place[-_]?order|submit[-_]?order)(?:$|\/|[?#])/i.test(
      fullRoute
    ) ||
    /[?&#](?:action|cmd|do|op)=(?:delete|remove|cancel|close|transfer|pay|submit|logout|signout|revoke|unsubscribe)(?:$|[^a-z]|_)/i.test(
      fullRoute
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Detects when an LLM reply lazily asks the user to manually provide/share data (or claims missing
 * prior context) even though the user asked for details Haven can fetch from an available website.
 */
export function isLazyAskForAvailableSiteData(userText: string, assistantReply: string): boolean {
  const u = (userText || '').trim();
  const a = (assistantReply || '').trim();
  if (!u || !a) return false;

  const asksForSiteDetail =
    /\b(break\s*(?:it\s+|that\s+|this\s+)?down|breakdown|by\s+(?:account\s+)?type|allocat(?:ed|ion)|holdings?|positions?|401\s*\(?k\)?|ira|roth|brokerage|stocks?|etfs?|mutual\s+funds?|transactions?|charges?|statements?|recent\s+activity|more\s+details|account\s+details|what'?s\s+in\s+(?:it|there|my)|which\s+accounts?|how\s+(?:is|are)\s+(?:it|that|they|my\s+assets?)\s+(?:split|allocated|invested)|seat|boarding|confirmation|tracking|bill\s+breakdown|usage|kwh)\b/i.test(
      u
    );
  if (!asksForSiteDetail) return false;

  // Never treat general hypothetical/educational advice questions ("How should a 35-year-old allocate stocks and ETFs in a Roth IRA?") as a personal site-data request!
  const looksGeneralAdviceQuestion =
    /^\s*(?:how\s+should\s+(?:a|an|someone|you|people)|what\s+(?:is|are)\s+(?:a\s+good|the\s+best)\s+way\s+to|in\s+general|generally)\b/i.test(
      u
    ) && !/\b(my|mine|i\b|i've|i\s+have)\b/i.test(u);
  if (looksGeneralAdviceQuestion) return false;

  const hasPersonalOrFollowUpCue =
    /\b(my|mine|i\b|i've|i\s+have|break\s*(?:it|that|this)?\s*down|what'?s\s+in\s+(?:it|there)|how\s+(?:is|are)\s+(?:it|that|they)\s+(?:split|allocated|invested))\b/i.test(
      u
    );
  if (!hasPersonalOrFollowUpCue) return false;

  const claimsMissingContext =
    /\b(missing\s+some\s+context|don['’]t\s+see\s+(?:a|any)\s+previous\s+message|without\s+more\s+context|which\s+(?:amount|account)\s+are\s+you\s+referring\s+to)\b/i.test(
      a
    );
  if (claimsMissingContext) return true;

  // If the reply ALREADY gives an itemized multi-amount or percentage breakdown (e.g. >= 2 distinct
  // currency figures or >= 2 percentage allocations) and only asks for personal-only context, do NOT discard it!
  const distinctAmounts = new Set(
    a.match(/(?:\$|£|€|¥)\s*[\d,]+(?:\.\d{2})?|\b[\d,]+(?:\.\d{2})?\s*(?:USD|EUR|GBP|CAD|AUD|JPY)\b/gi) || []
  );
  const distinctPercents = new Set(a.match(/\b\d{1,3}(?:\.\d+)?%/g) || []);
  if (distinctAmounts.size >= 2 || distinctPercents.size >= 2) return false;

  const asksHumanToProvideAccountData =
    /\b(?:(?:if\s+you|could\s+you|can\s+you|please)\s+(?:let\s+me\s+know|share|tell\s+me|provide|send)|let\s+me\s+know)\s+[^.!?\n]{0,80}\b(?:breakdown|allocat(?:ed|ion)|split|holdings?|positions?|accounts?|account\s+types?|401\s*\(?k\)?|ira|roth|brokerage|assets?|balances?|transactions?|charges?|statements?|seat|boarding|bill\s+details?|tracking)\b/i.test(
      a
    ) ||
    /\b(?:don['’]t\s+have\s+(?:access\s+to\s+)?(?:the|your)\s+(?:breakdown|allocation|holdings|sub-?accounts|account\s+details|transactions))\b/i.test(
      a
    );

  return asksHumanToProvideAccountData;
}

/**
 * Detects an accidental context-amnesia reply when prior conversation history actually exists.
 */
export function looksLikeContextAmnesiaReply(assistantReply: string): boolean {
  return /\b(missing\s+some\s+context|don['’]t\s+see\s+(?:a|any)\s+previous\s+message|i\s+don['’]t\s+have\s+(?:the\s+)?previous\s+(?:message|context)|could\s+you\s+share\s*:?\s*(?:\n|\s)*(?:the\s+)?total\s+amount)\b/i.test(
    assistantReply || ''
  );
}

/**
 * Extracts clean substantive conversational turns (user + Haven text messages only, excluding
 * welcome boilerplate and transient UI prompt cards). Accepts either a single `beforeMessageId`
 * (slicing strictly before it) OR a `Set<string>` of message IDs to exclude (preserving replies
 * that arrived after a queued message was pushed!).
 */
export function extractSubstantiveHistory(
  messages: ChatMessage[],
  beforeOrExclude?: string | Set<string> | null
): Array<{ role: 'user' | 'assistant'; content: string }> {
  let slice = messages;
  let excludeSet: Set<string> | null = null;
  if (typeof beforeOrExclude === 'string' && beforeOrExclude) {
    const idx = messages.findIndex((m) => m.id === beforeOrExclude);
    if (idx >= 0) {
      slice = messages.slice(0, idx);
    }
  } else if (beforeOrExclude instanceof Set && beforeOrExclude.size > 0) {
    excludeSet = beforeOrExclude;
  }
  return slice
    .filter(
      (m) =>
        (!excludeSet || !excludeSet.has(m.id)) &&
        (m.sender === 'user' || m.sender === 'haven') &&
        m.kind === 'text' &&
        !m.id.startsWith('welcome-') &&
        Boolean((m.text || '').trim())
    )
    .map((m) => ({
      role: m.sender === 'user' ? ('user' as const) : ('assistant' as const),
      content: m.text,
    }));
}

export function stripGenericBrandPhraseCollisions(raw: string): string {
  return (raw || '')
    .replace(
      /\btarget[\s-]+(?:date|retirement|fund|funds|allocation|asset|mix|balance|amount|savings|goal|price|return|weight)\b/gi,
      ' '
    )
    .replace(/\bchase[\s-]+(?:down|after|up|away|out)\b/gi, ' ')
    .replace(/\bdiscover\s+(?:how|what|why|when|where|if|whether|that|the|more|new|my)\b/gi, ' ')
    .replace(/\bcapital[\s-]+(?:gains?|loss(?:es)?|appreciation|preservation|markets?)\b/gi, ' ')
    .replace(/\bdelta\s+(?:between|of|in|from)\b/gi, ' ')
    .replace(/\bunited\s+states\b/gi, ' ')
    .replace(/\bally\s+(?:with|against)\b/gi, ' ')
    .replace(/\bfirst[\s-]+(?:time|step|thing|month|year|quarter|half|page|account|deposit|payment)\b/gi, ' ');
}

export function hasExplicitSiteActionIntent(text: string): boolean {
  return /\b(buy|sell|trade|invest|transfer\s+(?:money|funds|\$)|send\s+money|wire\s+(?:money|funds)|pay\s+(?:off\s+)?(?:my|the|a)\s+(?:[a-z0-9'&]+\s+){0,4}(?:bill|card|balance|credit|loan|rent|mortgage)|make\s+a\s+payment|submit\s+(?:a\s+)?(?:payment|order|trade|transfer)|place\s+(?:an?\s+)?(?:order|trade)|rebalance|withdraw|deposit|book\s+a|reserve\s+a|cancel\s+(?:my|the)\s+(?:[a-z0-9'&]+\s+){0,3}(?:card|order|subscription|reservation|flight)|update\s+(?:my|the)\s+(?:[a-z0-9'&]+\s+){0,3}(?:settings?|address|email|phone|password|pin|beneficiary|autopay)|change\s+(?:my|the)\s+(?:[a-z0-9'&]+\s+){0,3}(?:settings?|address|email|phone|password|pin|beneficiary|plan|seat)|add\s+(?:a\s+)?(?:beneficiary|payee|card|bank)|close\s+(?:my|the)\s+account|delete\s+(?:my|the)\s+account|log\s*out|sign\s*out)\b/i.test(
    text || ''
  );
}

export function detectSiteLoginRequest(text: string): SiteLoginTarget | null {
  const hasExplicitLogin = /\b(log\s*in(to)?|sign\s*in(to)?|login\s+to|signin\s+to|log\s*on(\s+to)?)\b/i.test(text);
  const isActionIntent = hasExplicitSiteActionIntent(text);
  const hasPersonalAccountWord =
    /\b(account|accounts|balance|balances|portfolio|roth|ira|401k|401\(k\)|statement|statements|holdings|card|cards|positions|bill|bills|checking|savings|brokerage|investments?|transactions?|charges?|credit limit|due date|summary)\b/i.test(
      text
    );
  const hasPersonalOwnership =
    /\b(my|mine|i have|do i have|check my|show my|open my|what'?s my|whats my|what is my|how much is in my|how much do i have|in my)\b/i.test(
      text
    );
  const hasAccountIntent =
    isActionIntent ||
    (hasPersonalAccountWord && hasPersonalOwnership) ||
    /\b(my account|my balance|my portfolio|my roth|my ira|my 401k|my statement|my holdings|my card|my positions|my bill|check my)\b/i.test(
      text
    );

  // 1. Check pinned known financial & everyday portals first (prevents search phishing!)
  // Strip everyday English collisions ("delta between", "united states", "chase down", "target date") first!
  const cleanedBrandText = stripGenericBrandPhraseCollisions(text);
  for (const known of KNOWN_LOGIN_SITES) {
    if (known.pattern.test(cleanedBrandText) && (hasExplicitLogin || hasAccountIntent)) {
      return {
        siteName: known.siteName,
        domain: known.domain,
        loginUrl: known.loginUrl,
        dashboardUrl: known.dashboardUrl,
        actionSummary: text.slice(0, 120),
        isActionIntent,
      };
    }
  }

  // 2. Any arbitrary website when user explicitly asks to log in / sign in (e.g. "log into https://the-internet.herokuapp.com/login")
  if (hasExplicitLogin) {
    const urlMatch =
      text.match(/https?:\/\/[^\s,]+/i)?.[0] ||
      text.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+\b(?:\/[^\s,]*)?)/i)?.[0];
    if (urlMatch) {
      const fullUrl = /^https?:\/\//i.test(urlMatch) ? urlMatch : `https://${urlMatch}`;
      try {
        const parsed = new URL(fullUrl);
        const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
        const base = normalizeBaseDomain(host);
        if (!base || isSharedMultiTenantDomain(base)) return null;
        const pretty = base.split('.')[0];
        const siteName = pretty.charAt(0).toUpperCase() + pretty.slice(1);
        return {
          siteName,
          domain: host,
          loginUrl: fullUrl,
          actionSummary: text.slice(0, 120),
          isActionIntent,
        };
      } catch {
        // ignore invalid URL
      }
    }
  }

  return null;
}

const KNOWN_SAFE_DOMAINS = [
  'news.ycombinator.com',
  'ycombinator.com',
  'flysfo.com',
  'espn.com',
  'nfl.com',
  'ncaa.com',
  'cbssports.com',
  'wikipedia.org',
  'weather.gov',
  'sfmta.com',
  'reddit.com',
  'amazon.com',
  'nytimes.com',
  'reuters.com',
  'apnews.com',
];

function sanitizeSearchQuery(rawQuery: string, fallbackGoal: string): string {
  const candidate = (rawQuery || '').trim();
  const base = candidate.length >= 3 ? candidate : fallbackGoal;
  const wantsCurrent = /\b(right now|going on|live|currently|today|tonight)\b/i.test(base);

  // Strip conversational filler so Haven never searches a verbatim chat sentence
  let cleaned = base
    .replace(/^(hey haven,?\s*)?(can|could|would|will) you (please )?(check|look up|find|tell me|get me|see|search( for)?|give me)\b/i, '')
    .replace(/^(please\s+)?(check|look up|find|tell me|let me know|what is|what are|what's|whats|what time does|when does|how much is|how much does)\b/i, '')
    .replace(/\b(the )?scores? of (any )?/i, ' ')
    .replace(/\b(the )?weather like (in |for )?/i, ' ')
    .replace(/\b(for me|please|going on right now|happening right now|going on|right now|at the moment|currently)\b/gi, ' ')
    .replace(/\bany\b/gi, ' ')
    .replace(/[?!.]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip leading filler articles/prepositions
  while (/^(the|a|an|of|about|for|if|whether)\s+/i.test(cleaned)) {
    cleaned = cleaned.replace(/^(the|a|an|of|about|for|if|whether)\s+/i, '').trim();
  }

  // Re-attach intent keywords if normalized out above
  if (/\bscores?\b/i.test(base) && !/\bscores?\b/i.test(cleaned)) {
    cleaned = `${cleaned} scores`.trim();
  }
  if (/\bweather\b/i.test(base) && !/\bweather\b/i.test(cleaned)) {
    cleaned = `${cleaned} weather`.trim();
  }
  if (/\b(close|closes|open|opens|hours)\b/i.test(base) && !/\bhours\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\b(close|closes|open|opens)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    cleaned = `${cleaned} hours`.trim();
  }
  if (
    /\b(how many|number of|total count)\b/i.test(fallbackGoal) &&
    !/\b(how many|number of|count|total)\b/i.test(cleaned)
  ) {
    cleaned = `number of ${cleaned}`.trim();
  }

  if (!cleaned) cleaned = base.trim();

  // US locale awareness: disambiguate bare "football" (when user didn't mention soccer/premier league)
  if (
    /\bfootball\b/i.test(cleaned) &&
    !/\b(nfl|college|ncaa|soccer|premier|uefa|fifa|la liga|champions)\b/i.test(cleaned)
  ) {
    cleaned = `NFL college ${cleaned}`;
  }

  if (wantsCurrent && !/\b(today|live|tonight|now)\b/i.test(cleaned)) {
    cleaned = `${cleaned} today`;
  }

  return cleaned.replace(/\s+/g, ' ').trim().slice(0, 75);
}

function queryOverlap(a: string, b: string): number {
  const wordsA = new Set(a.toLowerCase().split(/\W+/).filter((w) => w.length > 2));
  const wordsB = new Set(b.toLowerCase().split(/\W+/).filter((w) => w.length > 2));
  if (!wordsA.size || !wordsB.size) return 0;
  let shared = 0;
  for (const w of wordsA) if (wordsB.has(w)) shared++;
  return shared / Math.min(wordsA.size, wordsB.size);
}

function capitalizeStep(label: string, fallback: string): string {
  const s = (label || '').trim() || fallback;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

type SearchResultItem = { index: number; title: string; url: string; snippet: string };

/**
 * General-purpose authoritative result selector for everyday US consumer lookups.
 * Avoids spam, login walls, betting/odds noise, and wrong-locale soccer sites when user meant US football.
 */
function rankSearchResults(
  results: SearchResultItem[],
  cleanQuery: string,
  goal: string
): SearchResultItem[] {
  const wantsSoccer = /\b(soccer|premier league|uefa|fifa|la liga|champions league|mls|bundesliga)\b/i.test(goal);
  const wantsCount = /\b(how many|number of|total number|how much .* total|store count)\b/i.test(goal);
  const queryWords = cleanQuery
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 3 && !['today', 'live', 'hours', 'weather', 'scores', 'score', 'price'].includes(w));

  const scored = results.map((r, rankIdx) => {
    let score = 20 - rankIdx * 2;
    let host = '';
    try {
      host = new URL(r.url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return { r, score: -999 };
    }
    const haystack = `${host} ${r.url} ${r.title} ${r.snippet}`.toLowerCase();

    // Strong penalties for low-signal, login-walled, betting/promo, or spammy pages
    if (/(pinterest|facebook|instagram|tiktok|x\.com|twitter\.com|quora)\b/.test(host)) score -= 25;
    if (/(draftkings|fanduel|betmgm|caesars|oddsshark|actionnetwork|covers\.com)\b/.test(host)) score -= 30;
    if (/(betting|sportsbook|\/odds|promo|gambling|wager|picks-against-the-spread)/i.test(haystack)) score -= 35;
    if (!wantsSoccer && /(livescore|flashscore|sofascore|goal\.com|bbc\.co\.uk\/sport\/football)/.test(haystack)) {
      score -= 40;
    }

    // For "how many <brand> in <state>" count queries, avoid interactive store-locator widgets
    // (which only show 1-2 nearby stores by IP!) and strongly prefer count/statistics/Wikipedia articles!
    if (wantsCount) {
      if (
        (/^(locations|stores|storelocator|find)\./i.test(host) ||
          /\/(store-?locator|find-a-store|locations\/?$|stores\/?$)/i.test(r.url)) &&
        !/\b(number of|how many|\d{2,4}\s+(locations|stores|restaurants))\b/i.test(r.title)
      ) {
        score -= 34;
      }
      if (/\b(number of|how many|by state|statistics|store count|locations in|stores in)\b/i.test(`${r.title} ${r.url}`)) {
        score += 18;
      }
      if (/(scrapehero\.com|statista\.com|wikipedia\.org|menuism\.com|worldpopulationreview\.com)/i.test(host)) {
        score += 14;
      }
      if (/\b\d{2,5}\s+(locations|stores|restaurants|branches|shops)\b/i.test(r.snippet)) {
        score += 15;
      }
    }

    // Authority & intent-specific path bonuses (general US consumer sources + exact brand/domain match)
    if (/\.(gov|edu)$/.test(host)) score += 14;
    if (/(espn\.com|nfl\.com|ncaa\.com|cbssports\.com|weather\.com|accuweather\.com|wunderground\.com|wikipedia\.org|reuters\.com|apnews\.com|flysfo\.com)/.test(host)) {
      score += 12;
    }
    if (!wantsCount && /\/(scoreboard|scores|schedule|weather|forecast|locations|hours)\b/i.test(r.url)) {
      score += 12;
    }
    for (const w of queryWords) {
      if (host.includes(w) && !wantsCount) score += 10;
      else if (r.title.toLowerCase().includes(w)) score += 3;
    }

    return { r, score };
  });

  return scored
    .filter((s) => s.score > -10)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.r);
}

function looksBlockedOrEmpty(text: string): boolean {
  const t = text.trim();
  if (t.length < 140) return true;
  return /(access denied|403 forbidden|just a moment|one last step|verifying you'?re not a bot|please verify you are a human|verify you are human|complete the challenge|protected by altcha|switch to traditional captcha|unusual traffic|enable javascript|bots use duckduckgo|bots are using duckduckgo|select all squares|verify you are not a bot|something went wrong|an error occurred|temporarily unavailable|service unavailable|too many requests|rate limit exceeded|bad gateway|gateway timeout|no results found)/i.test(
    t.slice(0, 750)
  );
}

function isSearchEngineUrl(url: string): boolean {
  return /(google\.com\/search|search\.brave\.com|duckduckgo\.com|mojeek\.com)/i.test(url);
}

export function shouldSyncMemoryForMessage(
  rawText: string,
  prevAssistantText?: string,
  hasIncompleteOrActiveTasks = false
): boolean {
  const normalized = (rawText || '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length < 2) return false;
  const lower = normalized.toLowerCase();

  // Before skipping short "yes/yep/done" acks: allow them if Haven just asked about completing an active task/goal!
  if (
    hasIncompleteOrActiveTasks &&
    prevAssistantText &&
    /^(?:yes|yeah|yep|yup|done|finished|did it|all done|completed)[!., ]*$/i.test(lower) &&
    /\b(done|finish|finished|complete|completed|did you|chance to|check[- ]?in|still need|pull up)\b/i.test(
      prevAssistantText
    )
  ) {
    return true;
  }

  // Allow Haven's own proactive snooze / reschedule quick replies ("Check back tomorrow", "Remind me Friday") when tasks are active!
  if (
    hasIncompleteOrActiveTasks &&
    /\b(?:check\s+back|follow\s+up|remind\s+me|ping\s+me|nudge\s+me)\s+(?:tomorrow|tonight|later|next\s+week|(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|on\s+\w+|in\s+\d+)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  // Skip tiny non-substantive acknowledgements
  if (
    /^(hi|hey|hello|ok|okay|k|yes|yeah|yep|no|nope|nah|thanks|thank you|thx|ty|cool|great|awesome|got it|sounds good|lol|haha|nice|sure)[!?. ]*$/i.test(
      lower
    )
  ) {
    return false;
  }

  // Pure memory-recall questions don't add/edit memory unless they also include new context
  if (/^(what do you remember( about me)?|do you remember me|show my memories|what did i tell you)\??$/i.test(lower)) {
    return false;
  }

  // Explicit remember / forget / update directives ALWAYS run
  if (isExplicitMemoryCommand(normalized)) {
    return true;
  }

  // If Haven just asked a clarifying question (e.g. "Which friend is it?"), even a 1-word answer like "Jake" or "Friday" MUST sync!
  if (prevAssistantText && prevAssistantText.includes('?') && normalized.length >= 2 && normalized.length <= 160) {
    if (
      /\b(who|which|name|friend|birthday|when|where|what|prefer|favorite|allergy|diet|city|live|neighborhood|detail|remember|done|finish|task|goal|deadline|subscription)\b/i.test(
        prevAssistantText
      )
    ) {
      return true;
    }
  }

  // Active tasks, errands, commitments, goals, waiting-on loops, and task completions!
  const taskAndGoalRe =
    /\b(?:(?:add|create|save|log|track|set)\s+(?:an?\s+)?(?:active\s+)?(?:task|goal|to-?do|follow[- ]?up)\b|i\s+(?:need\s+to|have\s+to|gotta|must|should|want\s+to|plan\s+to|am\s+trying\s+to|am\s+working\s+on|am\s+waiting\s+(?:on|for|to\s+hear)|finished|completed|done\s+with|crossed\s+off|already\s+(?:did|sent|paid|returned|booked|renewed|cancelled|canceled))|i'?m\s+(?:trying\s+to|working\s+on|waiting\s+(?:on|for|to\s+hear)|hoping\s+to|aiming\s+to|done\s+with)|need\s+to\s+(?:renew|return|cancel|call|email|pay|schedule|book|fix|submit|send|pick\s+up|drop\s+off|follow\s+up)|all\s+done\b|got\s+it\s+done\b|mark\s+(?:it|that)\s+done|still\s+need\s+to|my\s+goal\s+is|waiting\s+to\s+hear\s+back)\b/i;
  if (taskAndGoalRe.test(lower)) {
    return true;
  }

  // Focused personal-fact patterns (avoids burning 120B calls on everyday lookups like "Tell me the score" or "Check my calendar"!)
  const personalStatementRe =
    /\b(?:i'?m\s+(?:a\b|an\b|not\b|allergic|vegetarian|vegan|pescatarian|gluten|dairy|kosher|halal|moving|living|flying|going|planning|working|studying|trying|saving|training|into|from|based|taking|getting|pregnant|married|engaged|single)|i\s+(?:am|live|lived|moved|work|worked|prefer|love|hate|dislike|enjoy|usually|always|never|take|have\s+a|got\s+a|own\s+a|drink|eat|fly|stay|wake|sleep|speak|was\s+born)\b|i'?ve\s+(?:been|lived|worked|got|always|never)\b|we\s+(?:are|live|moved|prefer|love|hate|have\s+a|plan|are\s+planning|are\s+going|are\s+flying)\b|we'?re\s+(?:moving|going|planning|flying|getting)\b|our\s+(?:anniversary|wedding|dog|cat|pet|baby|son|daughter|kid|kids|family|trip|flight|house|apartment|home|doctor|dentist|vet)\b|my\s+(?:name|nickname|mom|mother|dad|father|parents?|wife|husband|spouse|partner|girlfriend|boyfriend|fianc[eé]e?|sister|brother|sibling|friend|best\s+friend|coworker|boss|neighbor|son|daughter|kid|kids|child|children|baby|family|dog|cat|pet|puppy|kitten|doctor|dentist|vet|therapist|birthday|anniversary|allergy|allergies|diet|favorite|favourite|goal|goals|task|tasks|job|work|company|school|college|home|address|neighborhood|city|airline|seat|coffee|tea|meds|medication|prescription|car|hobby|hobbies)\b)/i;
  if (personalStatementRe.test(lower)) {
    return true;
  }

  // Direct mentions of family, friends, pets, allergies, diet, birthdays/anniversaries, or travel/food preferences
  const durableTopicRe =
    /\b(?:mom|mother|dad|father|wife|husband|spouse|partner|girlfriend|boyfriend|fianc[eé]e?|sister|brother|daughter|son|puppy|kitten|birthday|anniversary|allergic|allergy|allergies|vegetarian|vegan|pescatarian|gluten[- ]?free|dairy[- ]?free|kosher|halal|aisle seat|window seat|favorite|favourite|prefer\b)\b/i;
  if (durableTopicRe.test(lower) && !/^(?:what|who|when|where|how|why|can you|could you)\s+(?:is|are|was|were|did|does|do)\s+(?:the|a|an)\b/i.test(lower)) {
    return true;
  }

  // Non-English personal sharing (Spanish, Chinese, French, etc.)
  if (/(mi |mis |soy |vivo |prefiero |favorit|cumpleaños|aniversario|alérgic|perro|gato|mamá|papá|espos|novi|amigo|amiga|necesito |tengo que |terminé|我|我的|喜欢|生日|过敏|需要|完成了|je suis|j'habite|je préfère|mon anniversaire|je dois)/i.test(normalized)) {
    return true;
  }

  // If there's an active incomplete-detail memory or open task and the user gave a short direct answer/update
  if (hasIncompleteOrActiveTasks && /^(?:his|her|their|its)\s+name\s+is\b|^it'?s\s+[A-Z]|^done\b|^finished\b/i.test(normalized)) {
    return true;
  }

  return false;
}

/**
 * Strictly sanitizes a background reflection web-verification query before sending to external search:
 * redacts all PII (including emails!) and blocks any query containing redaction tokens, emails, URLs, or secrets.
 */
export function sanitizePublicVerifyQuery(
  rawQuery: string,
  redactNoEmails?: (s: string) => string
): string | null {
  const scrubbed = (redactNoEmails ? redactNoEmails(rawQuery) : rawQuery).replace(/\s+/g, ' ').trim();
  if (scrubbed.length < 4 || scrubbed.length > 180) return null;
  if (/\[SEALED::[^\]]*\]|\[REDACTED_[A-Z_]+\]/i.test(scrubbed)) return null;
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(scrubbed)) return null;
  if (/(?:https?:\/\/|www\.)\S+/i.test(scrubbed)) return null;
  if (isUnsafeSecretMemory(scrubbed, '')) return null;
  return scrubbed;
}

/**
 * Determines whether a completed Haven reply warrants a silent, high-effort post-turn reflection pass
 * to catch wrong assumptions, calendar/memory/email contradictions, or unverified factual mistakes.
 */
export function shouldReflectOnTurn(userText: string, assistantReply: string): boolean {
  const u = (userText || '').trim();
  const a = (assistantReply || '').trim();
  if (u.length < 8 || a.length < 35) return false;
  // Skip trivial greetings, acknowledgements, and Haven's own courtesy/snooze quick replies
  if (
    /^(hi|hey|hello|ok|okay|yes|yeah|no|thanks|thank you|thanks for catching that|thanks for double-checking|looks good(?:, thanks)?|looks fine(?: to me)?|all done(?:, thanks)?|check back tomorrow|remind me tomorrow|cool|great|got it|sounds good|bye|goodnight)[!?. ]*$/i.test(
      u
    )
  ) {
    return false;
  }
  // Skip system/error fallback replies
  if (/\b(couldn['’]t reach|temporarily unavailable|timed out|please try again)\b/i.test(a)) {
    return false;
  }
  // Skip simple pure memory-confirmation replies that end by asking a clarifying question (e.g. "Got Dec 12! Which friend is it?")
  if (isExplicitMemoryCommand(u) && a.endsWith('?') && a.length < 180) {
    return false;
  }
  return true;
}

export function isExplicitMemoryCommand(rawText: string): boolean {
  const normalized = (rawText || '').replace(/[’‘]/g, "'").trim();
  return (
    /\b(remember\s+(?:that|my|i'?m|i\s+|we\s+|this)|don't forget|dont forget|keep in mind|note that|forget that|forget about|stop remembering|delete .* memory|remove .* memory|scratch that|no longer|not anymore|actually i|actually we|call me|my name is)\b/i.test(
      normalized
    ) || /(recuerda|no olvides|olvida|mi nombre es|llámame|记住|别忘了|忘了)/i.test(normalized)
  );
}

/**
 * Computes whether a local wall-clock time falls in the daily Morning Check-In window.
 * Even if Quiet Hours are turned Off (start === end, e.g. 0..0), clamps start to 8 AM — NEVER midnight!
 */
export function isInMorningBriefingWindow(
  localHour: number,
  localMinute: number,
  quietHoursStart?: number,
  quietHoursEnd?: number
): boolean {
  const qStart = typeof quietHoursStart === 'number' ? quietHoursStart : 22;
  const qEnd = typeof quietHoursEnd === 'number' ? quietHoursEnd : 8;
  const quietOff = qStart === qEnd;
  const morningStart = !quietOff && qEnd >= 6 && qEnd <= 10 ? qEnd : 8;
  return (localHour >= morningStart && localHour < 11) || (localHour === 11 && localMinute <= 30);
}

const REDUNDANT_DONE_OR_SNOOZE_LABEL_RE =
  /^(?:all done!?|mark(?:ed)? done|done!?|remind(?: me)? (?:tomorrow|later|in \d+ ?(?:hr|hour|hours|min|minutes))|check back tomorrow|snooze.*)$/i;
const REDUNDANT_IGNORE_LABEL_RE =
  /^(?:ignore|dismiss|skip|never ?mind|no thanks|not now|looks fine(?:\s*[·-]\s*ignore|[,. ]+thanks)?|looks good(?:[,. ]+thanks)?)$/i;

/**
 * Builds literal, concrete, self-contained action buttons for the bottom of every proactive message,
 * always ending with a zero-friction Ignore option (and instant Mark done / Snooze buttons for reminders & tasks).
 * All suggested actions AND legacy quickReplies pass through sanitizeProactiveSuggestedActions so prompt-injection
 * verbs and redaction placeholders can never bypass sanitization.
 */
export function buildProactiveActions(params: {
  source: NonNullable<ChatMessage['proactiveSource']>;
  suggestedActions?: ProactiveSuggestedAction[];
  quickReplies?: string[];
  meta?: ProactiveMeta;
}): ProactiveAction[] {
  const actions: ProactiveAction[] = [];
  const seenLabels = new Set<string>();
  const rawSuggested = sanitizeProactiveSuggestedActions(
    params.suggestedActions?.length ? params.suggestedActions : undefined,
    params.suggestedActions?.length ? undefined : params.quickReplies,
    []
  );

  // Reserve built-in action labels so LLM suggestions can NEVER shadow instant buttons or Ignore!
  const reservedBuiltInLabels = new Set<string>(['ignore', 'looks fine · ignore']);
  if (params.source === 'reminder' && params.meta?.reminderId) {
    reservedBuiltInLabels.add('mark done');
    reservedBuiltInLabels.add('snooze 1 hr');
  } else if (params.source === 'task' && params.meta?.taskId) {
    reservedBuiltInLabels.add('mark done');
    reservedBuiltInLabels.add('remind tomorrow');
  }

  const addAction = (act: ProactiveAction, allowReserved = false) => {
    const key = act.label.trim().toLowerCase();
    if (!key || seenLabels.has(key)) return;
    if (!allowReserved && reservedBuiltInLabels.has(key)) return;
    seenLabels.add(key);
    actions.push(act);
  };

  if (params.source === 'reminder' && params.meta?.reminderId) {
    addAction(
      {
        id: 'complete_reminder',
        label: 'Mark done',
        kind: 'complete_reminder',
        style: 'primary',
      },
      true
    );
    addAction(
      {
        id: 'snooze_reminder_60',
        label: 'Snooze 1 hr',
        kind: 'snooze_reminder',
        snoozeMinutes: 60,
        style: 'secondary',
      },
      true
    );
    for (const s of rawSuggested) {
      if (actions.length >= 3) break;
      if (REDUNDANT_DONE_OR_SNOOZE_LABEL_RE.test(s.label.trim()) || REDUNDANT_IGNORE_LABEL_RE.test(s.label.trim())) {
        continue;
      }
      addAction({
        id: `prompt_${actions.length + 1}`,
        label: s.label.trim().slice(0, 40),
        kind: 'prompt',
        prompt: (s.prompt || s.label).trim().slice(0, 180),
        style: 'secondary',
      });
    }
  } else if (params.source === 'task' && params.meta?.taskId) {
    for (const s of rawSuggested) {
      if (actions.length >= 1) break;
      if (REDUNDANT_DONE_OR_SNOOZE_LABEL_RE.test(s.label.trim()) || REDUNDANT_IGNORE_LABEL_RE.test(s.label.trim())) {
        continue;
      }
      addAction({
        id: 'prompt_1',
        label: s.label.trim().slice(0, 40),
        kind: 'prompt',
        prompt: (s.prompt || s.label).trim().slice(0, 180),
        style: 'primary',
      });
    }
    addAction(
      {
        id: 'complete_task',
        label: 'Mark done',
        kind: 'complete_task',
        style: actions.length === 0 ? 'primary' : 'secondary',
      },
      true
    );
    addAction(
      {
        id: 'snooze_task_tomorrow',
        label: 'Remind tomorrow',
        kind: 'snooze_task',
        snoozeMinutes: 24 * 60,
        style: 'secondary',
      },
      true
    );
  } else {
    let idx = 0;
    for (const s of rawSuggested) {
      if (actions.length >= 3) break;
      const cleanLabel = s.label.trim().slice(0, 40);
      if (!cleanLabel || REDUNDANT_IGNORE_LABEL_RE.test(cleanLabel)) continue;
      idx += 1;
      addAction({
        id: `prompt_${idx}`,
        label: cleanLabel,
        kind: 'prompt',
        prompt: (s.prompt || cleanLabel).trim().slice(0, 180),
        style: actions.length === 0 ? 'primary' : 'secondary',
      });
    }
  }

  addAction(
    {
      id: 'ignore',
      label: params.source === 'finance' ? 'Looks fine · Ignore' : 'Ignore',
      kind: 'ignore',
      style: 'muted',
    },
    true
  );

  return actions;
}

/**
 * Counts consecutive unanswered (or ignored) non-reminder proactive messages at the tail of chat
 * so Haven automatically backs off instead of piling up messages when the user hasn't engaged.
 */
export function countUnansweredProactiveStreak(messages: ChatMessage[]): {
  count: number;
  lastProactiveAtMs: number;
} {
  let count = 0;
  let lastProactiveAtMs = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.sender === 'user') break;
    if (!m.isProactive) continue;
    // User tapping an actionable option counts as positive engagement and resets the streak
    if (m.proactiveActionState?.status === 'acted') break;
    // Post-turn self-corrections & explicit user-requested reminders don't penalize the streak
    if (m.proactiveSource === 'correction' || m.proactiveSource === 'reminder') continue;
    count += 1;
    if (!lastProactiveAtMs) {
      const parsed = Date.parse(m.timestamp);
      if (!Number.isNaN(parsed)) lastProactiveAtMs = parsed;
    }
  }
  return { count, lastProactiveAtMs };
}

/**
 * Parses explicit user chat commands to silence proactive alerts from a specific company/sender
 * (e.g. "Stop alerting me about Fandango", "Don't notify me about AEG Presents emails", "Mute Fandango alerts").
 * Strictly scoped so ordinary questions never false-positive!
 */
export function parseExplicitProactiveMuteCommand(rawText: string): string | null {
  const clean = rawText.trim().replace(/[’‘]/g, "'");
  if (clean.length < 10 || clean.length > 140 || /\?$/.test(clean)) return null;
  // Never hijack multi-clause compound requests (e.g. "Stop alerting me about X and check my flight")
  if (/\b(?:and|also|but)\s+(?:can|could|please|check|send|email|add|remind|tell|show|what|how|do)\b/i.test(clean)) {
    return null;
  }
  const patterns = [
    /^(?:please\s+)?(?:stop|quit)\s+(?:alerting|notifying|pinging|bothering|messaging|updating|nudging)\s+me\s+(?:about|for|from)\s+(.+?)(?:\s+(?:emails?|alerts?|notifications?|messages?|anymore|again))?[.!]*$/i,
    /^(?:please\s+)?(?:don't|dont|do not|never)\s+(?:alert|notify|ping|bother|message|update|nudge)\s+me\s+(?:about|for|from)\s+(.+?)(?:\s+(?:emails?|alerts?|notifications?|messages?|anymore|again))?[.!]*$/i,
    /^(?:please\s+)?mute\s+(?:proactive\s+)?(?:alerts?|notifications?|emails?)\s+(?:from|about)\s+(.+?)[.!]*$/i,
    /^(?:please\s+)?mute\s+(.+?)\s+(?:alerts?|notifications?|proactive\s+emails?)[.!]*$/i,
  ];
  for (const re of patterns) {
    const m = clean.match(re);
    if (m?.[1]) {
      const candidate = m[1]
        .replace(/^(?:the|my|any)\s+/i, '')
        .replace(/^(?:proactive\s+)?(?:emails?|alerts?|notifications?|messages?|updates?|promos?|newsletters?)\s+(?:from|about)\s+/i, '')
        .replace(/^(?:the|my|any)\s+/i, '')
        .replace(/'s\b/gi, '')
        .trim();
      const normalized = normalizeProactiveMuteEntry(candidate);
      if (normalized) return normalized;
    }
  }
  return null;
}

export function isScamVerificationQuestion(text: string): boolean {
  const analysis = analyzeLinkSafety(text);
  return analysis.verdict === 'high_risk_scam' || analysis.verdict === 'caution_shortener';
}

/**
 * Detects BOTH URL-based scam checks AND URL-less phishing/legitimacy questions
 * (e.g. "I got a text telling me to log into my Vanguard account to unlock it — is this legit?")
 * so Haven gives safety advice instead of presenting a login or Plaid connect prompt!
 */
export function isPhishingOrLegitimacyQuestion(text: string): boolean {
  if (isScamVerificationQuestion(text)) return true;
  return (
    /\b(is\s+(?:this|that|it)\s+(?:a\s+)?(?:scam|phishing|fake|legit|legitimate|real|safe|fraud|suspicious)|could\s+(?:this|that)\s+be\s+(?:a\s+)?(?:scam|phishing|fake)|scam\s+(?:text|sms|email|message|call)|phishing\s+(?:text|sms|email|message)|got\s+a\s+(?:weird|suspicious|sketchy|random)\s+(?:text|sms|email|message|call)|telling\s+me\s+to\s+(?:log\s*in|sign\s*in|verify|unlock|confirm|click|tap))\b/i.test(
      text || ''
    ) ||
    (/\b(got\s+a\s+(?:text|sms|email|message|call)|received\s+a\s+(?:text|sms|email|message|call))\b/i.test(
      text || ''
    ) &&
      /\b(legit|legitimate|scam|fake|phishing|real|safe|trust|unlock|suspended|locked|fraud)\b/i.test(text || ''))
  );
}

/**
 * Resolves relative & calendar reminder/event dates ("tomorrow 4pm", "Dec 12 at 7pm", "this Sunday at noon", "in 2 hours")
 * into BOTH an absolute ISO-8601 timestamp (`dueAt`) and a clean human label (`due`).
 */
export function resolveReminderDue(
  rawDue: string,
  userText: string,
  now = new Date(),
  userTimeZone?: string
): { dueLabel: string; dueAt: string; inferredFallback?: boolean; hasTimeSpec?: boolean } {
  const tz = sanitizeTimeZone(userTimeZone);
  const combined = `${rawDue || ''} ${userText || ''}`.toLowerCase();
  let target: Date;
  let hasTimeSpec = false;

  // Relative offset ("in 30 minutes", "in 2 hours")
  const relMin = combined.match(/\bin\s+(\d+)\s*(?:min|mins|minute|minutes)\b/);
  const relHr = combined.match(/\bin\s+(\d+)\s*(?:hr|hrs|hour|hours)\b/);
  if (relMin) {
    target = new Date(now.getTime() + Number(relMin[1]) * 60_000);
    hasTimeSpec = true;
  } else if (relHr) {
    target = new Date(now.getTime() + Number(relHr[1]) * 60 * 60_000);
    hasTimeSpec = true;
  } else {
    const nowZ = getZonedParts(now, tz);
    let wallDate = { year: nowZ.year, month: nowZ.month, day: nowZ.day };
    let matchedDate = false;

    // 0. Exact ISO-8601 date-time with offset or date (e.g. "2026-11-29T14:00:00-08:00")
    const isoWithOffset = (rawDue || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/);
    if (isoWithOffset) {
      if (isoWithOffset[7]) {
        const parsedIso = new Date(isoWithOffset[0]);
        if (!Number.isNaN(parsedIso.getTime())) {
          return {
            dueLabel: formatDayAndTimeInZone(parsedIso, tz, true),
            dueAt: parsedIso.toISOString(),
            inferredFallback: false,
            hasTimeSpec: true,
          };
        }
      } else {
        const dt = zonedWallClockToDate(
          {
            year: Number(isoWithOffset[1]),
            month: Number(isoWithOffset[2]),
            day: Number(isoWithOffset[3]),
            hour: Number(isoWithOffset[4]),
            minute: Number(isoWithOffset[5]),
            second: Number(isoWithOffset[6] || 0),
          },
          tz
        );
        return {
          dueLabel: formatDayAndTimeInZone(dt, tz, true),
          dueAt: dt.toISOString(),
          inferredFallback: false,
          hasTimeSpec: true,
        };
      }
    }

    // 1. Explicit calendar date ("Dec 12", "December 12th", "Jan 5, 2027", "12/12")
    const monthNames = [
      'jan(?:uary)?',
      'feb(?:ruary)?',
      'mar(?:ch)?',
      'apr(?:il)?',
      'may',
      'jun(?:e)?',
      'jul(?:y)?',
      'aug(?:ust)?',
      'sep(?:t(?:ember)?)?',
      'oct(?:ober)?',
      'nov(?:ember)?',
      'dec(?:ember)?',
    ];
    const monthDateRe = new RegExp(
      `\\b(${monthNames.join('|')})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
      'i'
    );
    const mdMatch = combined.match(monthDateRe);
    const slashMatch = !mdMatch ? combined.match(/\b(1[0-2]|0?[1-9])\/([0-3]?\d)(?:\/(\d{2,4}))?\b/) : null;

    if (mdMatch) {
      const mStr = mdMatch[1].toLowerCase().slice(0, 3);
      const mIdx = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(mStr);
      const dayNum = Number(mdMatch[2]);
      const explicitYear = mdMatch[3] ? Number(mdMatch[3]) : null;
      if (mIdx >= 0 && dayNum >= 1 && dayNum <= 31) {
        let yr = explicitYear || nowZ.year;
        const candidate = zonedWallClockToDate({ year: yr, month: mIdx + 1, day: dayNum, hour: 12, minute: 0 }, tz);
        if (!explicitYear && candidate.getTime() < now.getTime() - 12 * 60 * 60 * 1000) {
          yr += 1;
        }
        wallDate = { year: yr, month: mIdx + 1, day: dayNum };
        matchedDate = true;
      }
    } else if (slashMatch) {
      const monthNum = Number(slashMatch[1]);
      const dayNum = Number(slashMatch[2]);
      const rawYr = slashMatch[3] ? Number(slashMatch[3]) : null;
      const explicitYear = rawYr ? (rawYr < 100 ? 2000 + rawYr : rawYr) : null;
      if (monthNum >= 1 && monthNum <= 12 && dayNum >= 1 && dayNum <= 31) {
        let yr = explicitYear || nowZ.year;
        const candidate = zonedWallClockToDate({ year: yr, month: monthNum, day: dayNum, hour: 12, minute: 0 }, tz);
        if (!explicitYear && candidate.getTime() < now.getTime() - 12 * 60 * 60 * 1000) {
          yr += 1;
        }
        wallDate = { year: yr, month: monthNum, day: dayNum };
        matchedDate = true;
      }
    } else if (/\btomorrow\b|\bmañana\b/.test(combined)) {
      wallDate = addCalendarDays(wallDate, 1);
      matchedDate = true;
    } else if (/\btoday\b|\btonight\b|\bhoy\b/.test(combined)) {
      matchedDate = true;
    } else {
      const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
      for (let i = 0; i < weekdays.length; i++) {
        if (new RegExp(`\\b${weekdays[i]}\\b`).test(combined)) {
          let delta = (i - nowZ.weekday + 7) % 7;
          const saidNext = new RegExp(`\\bnext\\s+${weekdays[i]}\\b`).test(combined);
          if (delta === 0 && (saidNext || !/\bthis\b/.test(combined))) delta = 7;
          wallDate = addCalendarDays(wallDate, delta);
          matchedDate = true;
          break;
        }
      }
    }

    // Parse explicit clock time (e.g. "4pm", "4:30 pm", "17:00", "noon", "midnight") in user's actual timezone!
    const timeMatch = combined.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
    const time24Match = !timeMatch ? combined.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/) : null;
    let hr = 9;
    let min = 0;
    let explicitTime = false;

    if (timeMatch) {
      hr = Number(timeMatch[1]);
      min = Number(timeMatch[2] || '0');
      const isPm = /^p/i.test(timeMatch[3]);
      if (isPm && hr < 12) hr += 12;
      if (!isPm && hr === 12) hr = 0;
      explicitTime = true;
      hasTimeSpec = true;
    } else if (time24Match) {
      hr = Number(time24Match[1]);
      min = Number(time24Match[2]);
      explicitTime = true;
      hasTimeSpec = true;
    } else if (/\bnoon\b|\bmidday\b/.test(combined)) {
      hr = 12;
      explicitTime = true;
      hasTimeSpec = true;
    } else if (/\bmidnight\b/.test(combined)) {
      hr = 0;
      explicitTime = true;
      hasTimeSpec = true;
    } else if (/\bmorning\b/.test(combined)) {
      hr = 9;
      hasTimeSpec = true;
    } else if (/\bafternoon\b/.test(combined)) {
      hr = 14;
      hasTimeSpec = true;
    } else if (/\bevening\b|\btonight\b/.test(combined)) {
      hr = 19;
      hasTimeSpec = true;
    } else if (matchedDate) {
      hr = 9;
    } else {
      // Fallback: 1 hour from now (flagged so instant calendar writes can ask instead of guessing!)
      target = new Date(now.getTime() + 60 * 60_000);
      return {
        dueLabel: formatDayAndTimeInZone(target, tz, true),
        dueAt: target.toISOString(),
        inferredFallback: true,
        hasTimeSpec: false,
      };
    }

    target = zonedWallClockToDate({ ...wallDate, hour: hr, minute: min }, tz);
    if (explicitTime && !matchedDate && target.getTime() <= now.getTime()) {
      wallDate = addCalendarDays(wallDate, 1);
      target = zonedWallClockToDate({ ...wallDate, hour: hr, minute: min }, tz);
    }
  }

  return {
    dueLabel: formatDayAndTimeInZone(target, tz, true),
    dueAt: target.toISOString(),
    inferredFallback: false,
    hasTimeSpec,
  };
}

const ITEM_MATCH_STOP_WORDS = new Set([
  'email', 'emails', 'mail', 'message', 'messages', 'inbox', 'from', 'the', 'about',
  'that', 'this', 'event', 'events', 'calendar', 'meeting', 'appointment', 'delete',
  'remove', 'cancel', 'trash', 'please', 'can', 'you', 'my', 'for', 'with', 'and',
]);

function escapeMatchRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWordBoundaryMatch(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeMatchRegex(needle)}(?:$|[^a-z0-9])`, 'i');
  return re.test(haystack);
}

/**
 * Field-weighted, word-boundary matcher used before unconfirmed calendar/email deletions.
 * Primary fields (title / sender / subject) can score up to 100; secondary-only matches
 * (notes / email snippet) are capped at 45 — strictly below the instant-delete threshold (55).
 */
export function scoreItemMatch(
  query: string,
  primaryFields: Array<string | undefined>,
  secondaryFields: Array<string | undefined> = []
): number {
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  const primary = primaryFields.filter(Boolean).join(' ').toLowerCase();
  const secondary = secondaryFields.filter(Boolean).join(' ').toLowerCase();
  if (!primary && !secondary) return 0;

  if (q.length >= 3 && hasWordBoundaryMatch(primary, q)) return 100;

  const tokens = q
    .split(/[^a-z0-9@.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t.length > 2 && !ITEM_MATCH_STOP_WORDS.has(t));
  if (!tokens.length) return 0;

  let primaryHits = 0;
  let secondaryOnlyHits = 0;
  for (const tok of tokens) {
    if (hasWordBoundaryMatch(primary, tok)) {
      primaryHits++;
    } else if (hasWordBoundaryMatch(secondary, tok)) {
      secondaryOnlyHits++;
    }
  }
  if (primaryHits === 0 && secondaryOnlyHits === 0) return 0;

  const primaryScore = (primaryHits / tokens.length) * 90;
  const secondaryBonus =
    primaryHits > 0
      ? (secondaryOnlyHits / tokens.length) * 10
      : Math.min(45, (secondaryOnlyHits / tokens.length) * 45);
  return Math.round(primaryScore + secondaryBonus);
}

const KNOWN_MISSING_TLD_MAP: Record<string, string> = {
  gmail: 'gmail.com',
  googlemail: 'googlemail.com',
  yahoo: 'yahoo.com',
  ymail: 'ymail.com',
  icloud: 'icloud.com',
  me: 'me.com',
  mac: 'mac.com',
  outlook: 'outlook.com',
  hotmail: 'hotmail.com',
  live: 'live.com',
  msn: 'msn.com',
  aol: 'aol.com',
  protonmail: 'protonmail.com',
  proton: 'proton.me',
  comcast: 'comcast.net',
  verizon: 'verizon.net',
  att: 'att.net',
  sbcglobal: 'sbcglobal.net',
};

const KNOWN_TYPO_DOMAIN_MAP: Record<string, string> = {
  'gamil.com': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gmali.com': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'gmail.om': 'gmail.com',
  'yaho.com': 'yahoo.com',
  'yahoo.co': 'yahoo.com',
  'yahoo.con': 'yahoo.com',
  'hotmial.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com',
  'outlok.com': 'outlook.com',
  'outlook.con': 'outlook.com',
  'iclod.com': 'icloud.com',
  'icloud.con': 'icloud.com',
};

export interface NormalizedEmailResult {
  valid: boolean;
  email?: string;
  correctedFrom?: string;
  partialAddress?: string;
}

/**
 * Validates and smartly normalizes user-entered email addresses:
 * - Rejects incomplete addresses like "john@mycompany" instead of silently sending to them
 * - Automatically completes obvious missing TLDs ("michael@gmail" -> "michael@gmail.com")
 *   and repairs common provider typos ("@gamil.com" -> "@gmail.com"), setting `correctedFrom`
 *   so the Yes/No confirmation card surfaces the fix transparently!
 */
export function normalizeAndValidateEmail(raw: string): NormalizedEmailResult {
  const cleaned = (raw || '')
    .trim()
    .replace(/^[<("']+|[>)"'.,;:!?]+$/g, '')
    .trim();
  if (!cleaned) return { valid: false };

  // Extract a candidate token containing "@" (handles both full and missing-TLD tokens!)
  const candidateMatch = cleaned.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/);
  if (!candidateMatch) return { valid: false };
  const candidate = candidateMatch[0].replace(/\.+$/, '');
  const parts = candidate.split('@');
  if (parts.length !== 2) return { valid: false, partialAddress: candidate };
  const [local, rawDomain] = parts;
  const domain = rawDomain.toLowerCase();
  if (!local || !domain || /\s/.test(local) || /\s/.test(domain) || domain.startsWith('.')) {
    return { valid: false, partialAddress: candidate };
  }

  // 1. Missing TLD on a well-known consumer email provider (e.g. "michael@gmail" -> "michael@gmail.com")
  if (!domain.includes('.')) {
    const fixedDomain = KNOWN_MISSING_TLD_MAP[domain];
    if (fixedDomain) {
      return {
        valid: true,
        email: `${local}@${fixedDomain}`,
        correctedFrom: candidate,
      };
    }
    return { valid: false, partialAddress: candidate };
  }

  // 2. Common provider typo (e.g. "sarah@gamil.com" -> "sarah@gmail.com")
  if (KNOWN_TYPO_DOMAIN_MAP[domain]) {
    return {
      valid: true,
      email: `${local}@${KNOWN_TYPO_DOMAIN_MAP[domain]}`,
      correctedFrom: candidate,
    };
  }

  // 3. Strict RFC-style validation (requires real TLD >= 2 letters, no double dots)
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(candidate)) {
    return { valid: false, partialAddress: candidate };
  }

  return { valid: true, email: candidate };
}

export interface ContactMatchCandidate {
  name: string;
  email: string;
  score: number;
  frequency: number;
}

export function resolveRecipientFromContacts(
  query: string,
  learnedContacts: LearnedContact[],
  inboxEmails: EmailSnippet[] = [],
  sentEmails: EmailSnippet[] = [],
  memoryItems: Array<{ title: string; detail: string }> = []
):
  | { status: 'matched'; contact: ContactMatchCandidate }
  | { status: 'ambiguous'; candidates: ContactMatchCandidate[] }
  | { status: 'none' } {
  const cleanQ = (query || '').trim().toLowerCase();
  if (!cleanQ || cleanQ.length < 2) return { status: 'none' };

  // Build unified contact pool (learned contacts first, supplemented by inbox/sent/memory addresses)
  const pool = new Map<string, { name: string; email: string; freq: number }>();
  for (const c of learnedContacts) {
    const em = c.email.trim().toLowerCase();
    if (!em || isAutomatedContactEmail(em)) continue;
    pool.set(em, {
      name: c.name || em,
      email: em,
      freq: c.sentCount * 4 + c.calendarCount * 2.5 + c.receivedCount,
    });
  }
  for (const m of sentEmails) {
    for (const r of parseAddressHeaderList(m.to || '')) {
      if (isAutomatedContactEmail(r.email)) continue;
      const ex = pool.get(r.email);
      if (ex) ex.freq = Math.max(ex.freq, 4);
      else pool.set(r.email, { name: r.name || r.email, email: r.email, freq: 4 });
    }
  }
  for (const m of inboxEmails) {
    const em = (m.fromEmail || '').trim().toLowerCase();
    if (!em || isAutomatedContactEmail(em)) continue;
    if (!pool.has(em)) {
      pool.set(em, { name: m.from || em, email: em, freq: 1 });
    }
  }
  for (const mem of memoryItems) {
    const blob = `${mem.title} ${mem.detail}`;
    const found = blob.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
    for (const rawEm of found) {
      const em = rawEm.toLowerCase();
      if (isAutomatedContactEmail(em)) continue;
      if (!pool.has(em)) {
        pool.set(em, { name: mem.title || em, email: em, freq: 3 });
      }
    }
  }

  const qStrip = cleanQ
    .replace(/^(?:email|send|mail|reply\s+to|to)\s+/i, '')
    .replace(/[^a-z0-9@._\s-]/g, ' ')
    .trim();
  if (!qStrip) return { status: 'none' };

  const isPartialEmailQ = qStrip.includes('@');
  const [qLocal, qDom] = isPartialEmailQ ? qStrip.split('@') : [qStrip, ''];
  const qTokens = qStrip
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !['email', 'mail', 'gmail', 'yahoo', 'icloud', 'outlook', 'hotmail', 'com'].includes(t));

  const scored: ContactMatchCandidate[] = [];
  for (const c of pool.values()) {
    const nameLower = c.name.toLowerCase();
    const emailLower = c.email.toLowerCase();
    const [emLocal, emDom] = emailLower.split('@');
    let score = 0;

    if (isPartialEmailQ) {
      if (emailLower === qStrip) score = 120;
      else if (emailLower.startsWith(qStrip)) score = 105;
      else if (qLocal && emLocal && (emLocal === qLocal || emLocal.includes(qLocal)) && (!qDom || emDom.startsWith(qDom))) {
        score = emLocal === qLocal ? 95 : 75;
      }
    } else {
      if (nameLower === qStrip || emailLower === qStrip) {
        score = 110;
      } else if (hasWordBoundaryMatch(nameLower, qStrip)) {
        score = 90;
      } else if (qTokens.length > 0) {
        let nameHits = 0;
        let emailHits = 0;
        for (const tok of qTokens) {
          if (hasWordBoundaryMatch(nameLower, tok)) nameHits++;
          else if (hasWordBoundaryMatch(emLocal.replace(/[._-]+/g, ' '), tok)) emailHits++;
        }
        if (nameHits === qTokens.length) score = 88;
        else if (nameHits + emailHits === qTokens.length) score = 78;
        else if (nameHits > 0) score = Math.round((nameHits / qTokens.length) * 65);
        else if (emailHits > 0) score = Math.round((emailHits / qTokens.length) * 55);
      }
    }

    if (score >= 55) {
      scored.push({ name: c.name, email: c.email, score, frequency: c.freq });
    }
  }

  if (!scored.length) return { status: 'none' };
  scored.sort((a, b) => b.score - a.score || b.frequency - a.frequency);

  if (scored.length === 1) {
    return { status: 'matched', contact: scored[0] };
  }

  const top = scored[0];
  const second = scored[1];
  // Clear winner by text match score OR overwhelmingly more frequently contacted (e.g. emailed 3x+ vs 1x inbox)
  if (top.score - second.score >= 15) {
    return { status: 'matched', contact: top };
  }
  if (top.frequency >= 6 && top.frequency >= second.frequency * 3) {
    return { status: 'matched', contact: top };
  }

  return { status: 'ambiguous', candidates: scored.slice(0, 4) };
}

export function cleanReminderTitle(rawTitle: string): string {
  const s = (rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!s) return 'Reminder';
  // Preserve proper names like "Sarah" or "Dr. Patel" — only capitalize first character cleanly!
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function buildFriendlyStatus(goal: string, routerStatusLabel?: string, isPreRoute = false): string {
  const cleanRouter = (routerStatusLabel || '')
    .replace(/\.+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanRouter && cleanRouter.length >= 4 && cleanRouter.length <= 34 && /^[\p{Extended_Pictographic}]/u.test(cleanRouter)) {
    return `${cleanRouter}…`;
  }

  const g = goal.toLowerCase();

  // Safety & personal/chat intents checked FIRST so we NEVER show "Looking that up" or "Checking store info" on them!
  if (isScamVerificationQuestion(g)) {
    return '🛡️ Checking safety…';
  }
  if (/\b(write|draft|compose|reply to|thank(ing)?)\b.*\b(text|message|email|note|letter|card)\b/i.test(g)) {
    return '✍️ Drafting a message…';
  }
  if (/\b(pill|pills|medication|medicine|dose|dosage|pharmacy|prescription|refill|doctor|hospital|health|insurance|deductible|copay)\b/i.test(g)) {
    return '💊 Checking health info…';
  }
  if (/\b(gmail|inbox|send an email|send email|reply to .* email|delete .* email|trash .* email|my email)\b/i.test(g)) {
    return '✉️ Checking Gmail…';
  }
  if (/\b(calendar|schedule|appointment|put .* on my calendar|add .* to my calendar)\b/i.test(g)) {
    return '📅 Checking calendar…';
  }
  if (/\b(remind|reminder)\b/i.test(g)) {
    return '⏰ Saving reminder…';
  }
  if (/\b(joke|pun|make me laugh|funny)\b/i.test(g)) {
    return '😄 Thinking of one…';
  }
  if (/\b(became a |grandma|grandpa|engaged|graduated|got the job|promoted|good news|celebrat|happy birthday)\b/i.test(g)) {
    return '🎉 Reading your news…';
  }
  if (/\b(university|college|school|campus|degree|tuition|graduate|founded|alma mater)\b/i.test(g)) {
    if (/\b(how old|age|founded|established|started)\b/i.test(g)) return '🎓 Searching age…';
    return '🎓 Checking school info…';
  }
  if (/\b(weather|forecast|temperature|rain|snow|humidity|wind|storm)\b/i.test(g)) {
    return '🌤️ Checking weather…';
  }
  if (/\b(stock|etf|ticker|share price|market|nasdaq|nyse|s&p|crypto|bitcoin)\b/i.test(g)) {
    return '📈 Checking price…';
  }
  if (/\b(vanguard|capital one|chase|bank|balance|credit card|account|portfolio|ira|401k|charge|bill)\b/i.test(g)) {
    return '🏦 Checking account…';
  }
  if (/\b(airport|flight|parking|airline|terminal|tsa|boarding)\b/i.test(g)) {
    return '✈️ Checking travel info…';
  }
  if (/\b(drive|driving|directions|traffic|miles|route|how long does it take)\b/i.test(g)) {
    return '🚗 Checking drive time…';
  }
  if (/\b(football|nfl|nba|mlb|nhl|soccer|basketball|baseball|score|scores|game|games)\b/i.test(g)) {
    return '🏈 Checking live scores…';
  }
  if (/\b(restaurant|drive-?in|burger|pizza|coffee|cafe|fast food|diner|ice cream|food|menu|eat|recipe)\b/i.test(g)) {
    if (/\b(how many|number of|count|total)\b/i.test(g)) return '🍔 Counting locations…';
    return '🍔 Checking restaurants…';
  }
  if (/\b(store|store hours|open until|closes at|membership|costco|grocery|supermarket|shop)\b/i.test(g)) {
    if (/\b(how many|number of|count|total)\b/i.test(g)) return '🗺️ Counting locations…';
    return '🛒 Checking store info…';
  }
  if (/\b(news|headlines|hacker news|npr|latest)\b/i.test(g)) {
    return '📰 Checking headlines…';
  }
  if (/\b(population|census|how many|number of|capital of)\b/i.test(g)) {
    return '🗺️ Checking facts…';
  }
  if (/\b(how old|age of|born|founded)\b/i.test(g)) {
    return '📅 Searching age…';
  }
  if (/\b(how much|price|cost|rate|rates|fee)\b/i.test(g)) {
    return '🏷️ Checking prices…';
  }
  return isPreRoute ? '💭 Thinking…' : '🔍 Looking that up…';
}

export function resolveEffectiveGoal(
  rawText: string,
  routerResolvedGoal: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  userName?: string
): string {
  const cleanRaw = rawText.trim();
  let cleanResolved = (routerResolvedGoal || '').trim();
  // Never let the router rewrite "my" into "<UserName>'s" (causes synthesis to speak about the user in 3rd person!)
  if (cleanResolved && userName?.trim()) {
    const escapedName = userName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`\\b${escapedName}\\b`, 'i').test(cleanRaw)) {
      cleanResolved = cleanResolved
        .replace(new RegExp(`\\b${escapedName}['’]s\\b`, 'gi'), 'my')
        .replace(new RegExp(`\\bfor\\s+${escapedName}\\b`, 'gi'), 'for me');
    }
  }
  if (cleanResolved.length >= 12) return cleanResolved;

  // Preserve recent user + assistant context on short clarifications AND anaphoric follow-ups
  // (e.g., "the restaurant", "what about in Texas?", "is that a good amount? can you break it down by type?")
  const prevUser = [...history].reverse().find((m) => m.role === 'user')?.content?.trim() || '';
  const prevAssistant = [...history].reverse().find((m) => m.role === 'assistant')?.content?.trim() || '';
  const looksLikeShortFollowUp =
    Boolean(prevUser) &&
    cleanRaw.length <= 65 &&
    (!/^(what|how|where|when|who|why|can you|could you|tell me|check|find|remind|log\s*in|sign\s*in)\b/i.test(cleanRaw) ||
      /^(what about|how about|and in|no[ ,]|i meant|actually)\b/i.test(cleanRaw));
  const looksLikeAnaphoricFollowUp =
    Boolean(prevAssistant || prevUser) &&
    cleanRaw.length <= 220 &&
    /\b(it|that|this|those|them|there|the\s+same|break\s*(?:it|that|this)\s*down|breakdown|by\s+(?:account\s+)?type|more\s+details?|what\s+about|how\s+about|is\s+that|how\s+much\s+(?:is|was)\s+that)\b/i.test(
      cleanRaw
    );

  if (looksLikeShortFollowUp) {
    return `${prevUser} (clarification: ${cleanRaw})`;
  }
  if (looksLikeAnaphoricFollowUp) {
    const ctxBits = [
      prevUser ? `prior question: ${prevUser.slice(0, 120)}` : '',
      prevAssistant ? `prior answer: ${prevAssistant.slice(0, 180)}` : '',
    ].filter(Boolean);
    return ctxBits.length ? `${cleanRaw} (context — ${ctxBits.join(' | ')})` : cleanRaw;
  }
  return cleanRaw;
}

/**
 * Picks a natural, human DM emoji reaction rather than blindly auto-liking every message:
 * - 😂 for jokes, puns, and laughter
 * - 🎉 for exciting news & celebrations
 * - ❤️ for thanks, warmth, or sweet personal moments
 * - 👍 as a true "got it, I'm on it" confirmation for lookups, reminders, logins, and tasks
 * - null for ordinary conversational questions/chatter that don't need an emoji
 */
function chooseSmartReaction(
  text: string,
  modelReaction: '👍' | '😂' | '❤️' | '🎉' | null,
  isActionOrTask: boolean
): '👍' | '😂' | '❤️' | '🎉' | null {
  const t = text.trim();
  if (t.length < 2) return null;

  // 1. Expressive humor / jokes -> 😂
  if (
    modelReaction === '😂' ||
    /\b(knock knock|why did the|why don'?t|what do you call|a man walks into|two guys walk into|haha|hehe|lmao|lmfao|lol|rofl)\b/i.test(t) ||
    /[😂🤣😆]/.test(t)
  ) {
    return '😂';
  }

  // 2. Celebrations / exciting milestones -> 🎉
  if (
    modelReaction === '🎉' ||
    /\b(got the job|i'?m engaged|we'?re engaged|graduated|we won|passed my|got promoted|big news|good news|celebrat)\b/i.test(t)
  ) {
    return '🎉';
  }

  // 3. Gratitude / heartfelt moments -> ❤️
  if (
    modelReaction === '❤️' ||
    /\b(thank you|thanks so much|thanks a lot|appreciate you|appreciate it|you'?re the best|love you|so helpful)\b/i.test(t)
  ) {
    return '❤️';
  }

  // 4. True "got it / on it" confirmation for tasks, lookups, reminders, logins -> 👍
  if (isActionOrTask) {
    return '👍';
  }

  // Plain conversational messages only get 👍 if the router explicitly chose it (otherwise no auto-reaction!)
  return modelReaction === '👍' && t.length > 24 ? '👍' : null;
}

/**
 * Official Brave Search JSON API (independent web index, ~200ms, zero CAPTCHAs)
 * used as Haven's primary search engine whenever BRAVE_SEARCH_API_KEY is configured in .env.
 */
async function queryBraveSearchApi(
  query: string
): Promise<{ results: SearchResultItem[]; summaryText: string } | null> {
  const braveKey = (process.env.BRAVE_SEARCH_API_KEY || '').trim();
  if (!braveKey) return null;
  try {
    const bRes = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=8&country=us&search_lang=en`,
      {
        headers: { Accept: 'application/json', 'X-Subscription-Token': braveKey },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!bRes.ok) return null;
    const bJson = (await bRes.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string; extra_snippets?: string[] }> };
      infobox?: { results?: Array<{ title?: string; long_desc?: string; description?: string }> };
      locations?: { results?: Array<{ title?: string; postal_address?: { displayAddress?: string }; opening_hours?: string[] }> };
    };
    const webItems = bJson.web?.results || [];
    const results: SearchResultItem[] = webItems
      .filter((it) => it.url && it.title)
      .slice(0, 8)
      .map((it, i) => ({
        index: i + 1,
        title: String(it.title || '').trim(),
        url: String(it.url || '').trim(),
        snippet: [it.description, ...(it.extra_snippets || []).slice(0, 2)]
          .filter(Boolean)
          .join(' ')
          .replace(/<[^>]+>/g, '')
          .trim(),
      }));

    const parts: string[] = [];
    for (const info of bJson.infobox?.results || []) {
      if (info.title || info.long_desc || info.description) {
        parts.push(`INSTANT ANSWER (${info.title || query}): ${info.long_desc || info.description || ''}`);
      }
    }
    for (const loc of (bJson.locations?.results || []).slice(0, 3)) {
      const hrs = loc.opening_hours?.length ? ` · Hours: ${loc.opening_hours.join(', ')}` : '';
      parts.push(`PLACE: ${loc.title || ''} (${loc.postal_address?.displayAddress || ''})${hrs}`);
    }
    for (const r of results) {
      parts.push(`[${r.index}] ${r.title} (${r.url}): ${r.snippet}`);
    }
    const summaryText = parts.join('\n').trim();
    if (!results.length && summaryText.length < 60) return null;
    return { results, summaryText };
  } catch {
    return null;
  }
}

/**
 * Uses official, documented, zero-CAPTCHA public knowledge APIs (Brave Search API if configured,
 * Wikipedia Action API & DuckDuckGo Instant Answer API) as clean open sources.
 */
function decodeXmlEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lightweight zero-Chrome RSS/Atom news reader (~0.3s) for general news/headline lookups!
 * Eliminates 2.5s headless Chrome boot + DOM scrape noise ("Review.", photo credits, sidebars)
 * across major public news feeds and any site exposing a standard RSS/Atom feed.
 */
export async function fetchCleanNewsFeedFastPath(
  goal: string
): Promise<Array<{ url: string; title: string; text: string }> | null> {
  if (!/\b(news|headlines|top stories|latest stories|breaking news)\b/i.test(goal)) return null;
  const g = goal.toLowerCase();
  const feedCandidates: Array<{ match: RegExp; name: string; feedUrl: string; siteUrl: string }> = [
    { match: /\bnpr\b/i, name: 'NPR News', feedUrl: 'https://feeds.npr.org/1001/rss.xml', siteUrl: 'https://www.npr.org' },
    { match: /\bbbc\b/i, name: 'BBC News', feedUrl: 'https://feeds.bbci.co.uk/news/rss.xml', siteUrl: 'https://www.bbc.com/news' },
    { match: /\b(ny ?times|new york times)\b/i, name: 'New York Times', feedUrl: 'https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml', siteUrl: 'https://www.nytimes.com' },
    { match: /\b(guardian)\b/i, name: 'The Guardian', feedUrl: 'https://www.theguardian.com/us-news/rss', siteUrl: 'https://www.theguardian.com' },
    { match: /\b(cbs news)\b/i, name: 'CBS News', feedUrl: 'https://www.cbsnews.com/latest/rss/main', siteUrl: 'https://www.cbsnews.com' },
    { match: /\b(abc news)\b/i, name: 'ABC News', feedUrl: 'https://abcnews.go.com/abcnews/topstories', siteUrl: 'https://abcnews.go.com' },
    { match: /\b(pbs)\b/i, name: 'PBS NewsHour', feedUrl: 'https://www.pbs.org/newshour/feeds/rss/headlines', siteUrl: 'https://www.pbs.org/newshour' },
  ];
  const matched = feedCandidates.find((c) => c.match.test(g));
  if (!matched) return null;

  try {
    const res = await fetch(matched.feedUrl, {
      headers: { 'User-Agent': 'HavenPersonalAssistant/1.0', Accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const xml = await res.text();
    const items: string[] = [];
    const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let m: RegExpExecArray | null;
    while ((m = itemRe.exec(xml)) !== null && items.length < 7) {
      const block = m[1];
      const title = decodeXmlEntities(block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
      const desc = decodeXmlEntities(block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1] || '');
      if (!title || title.length < 10) continue;
      items.push(desc && desc !== title ? `${title} — ${desc.slice(0, 220)}` : title);
    }
    if (items.length < 3) return null;
    return [
      {
        url: matched.siteUrl,
        title: `${matched.name} Top Headlines`,
        text: items.map((line, i) => `${i + 1}. ${line}`).join('\n'),
      },
    ];
  } catch {
    return null;
  }
}

function isTimeSensitiveLiveQuery(goal: string): boolean {
  return /\b(score|scores|who won|did .* win|box score|game|today|tonight|yesterday|tomorrow|weekend|this week|right now|now|live|current|currently|latest|weather|forecast|temperature|price|prices|pricing|cost|rate|rates|hours|close|closes|open|opens|stock|traffic|flight|news|headlines|standings|schedule|status|results)\b/i.test(
    goal
  );
}

function friendlyErrorText(err: unknown, fallback = 'Something went wrong — please try again in a moment.'): string {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/ECONNREFUSED|fetch failed|Couldn’t reach|timeout|aborted/i.test(msg)) {
    return 'Haven’s assistant is momentarily busy — give it a second and try again.';
  }
  if (
    /page\.evaluate|execution context|target closed|frame was detached|protocol error|playwright|net::err_|most likely because of a navigation|could not read page/i.test(
      msg
    )
  ) {
    return 'That website reloaded unexpectedly while I was checking it — try asking again and I’ll take a fresh look.';
  }
  if (/model did not return valid json|synthesis error|assess error|route error|empty .* reply/i.test(msg)) {
    return 'Haven hit a temporary hiccup thinking through that — send your message once more and I’ll get it right.';
  }
  return fallback;
}

function safeHostFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '') || 'website';
  } catch {
    return 'website';
  }
}

interface EspnScoreboardGame {
  name: string;
  date: string;
  statusDetail: string;
  summaryLine: string;
  searchBlob: string;
}

/**
 * Official zero-CAPTCHA public ESPN JSON scoreboard reader (~200ms, zero headless Chrome).
 * Covers NFL, NBA, MLB, NHL, College Football, and College Basketball with exact live/final scores!
 * Strictly requires explicit sports intent and current-slate timing so everyday non-sports queries
 * ("heat index", "magic kingdom", "sharks in Maui") and past-day queries ("Lakers yesterday")
 * never get hijacked and flow cleanly to Groq live web search.
 */
export async function fetchEspnSportsFastPath(
  goal: string,
  userTimeZone?: string
): Promise<Array<{ url: string; title: string; text: string }> | null> {
  const g = goal.toLowerCase();
  if (
    /\b(video game|board game|steam|playstation|xbox|nintendo|switch|chess|poker|wordle|credit score|sat score|act score|test score|exam score|imdb|rotten tomatoes|metacritic|movie score|music score|film score|heat index|heat wave|magic kingdom|king'?s road|lightning storm|wild berries|shooting stars)\b/i.test(
      g
    ) ||
    /\b(yesterday|days? ago|last night|last week|two weeks ago|last month|last season|last year|202[0-5]|super bowl \d+|all[- ]?time|rivalry|history)\b/i.test(
      g
    )
  ) {
    return null;
  }

  const tz = sanitizeTimeZone(userTimeZone);
  const nowParts = getZonedParts(new Date(), tz);
  const weekdayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const monthShorts = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  // Skip today's scoreboard if user asked about a different specific calendar date (e.g. "Nov 25")
  const explicitDateMatch = g.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i
  );
  if (explicitDateMatch) {
    const reqMon = monthShorts.indexOf(explicitDateMatch[1].toLowerCase().slice(0, 3)) + 1;
    const reqDay = Number(explicitDateMatch[2]);
    if (reqMon !== nowParts.month || reqDay !== nowParts.day) {
      return null;
    }
  }
  // Skip today's scoreboard if user explicitly asked about another weekday ("on Thursday", "Monday's game")
  const explicitDayMatch = g.match(
    /\b(?:on\s+|last\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:'?s\s+game|\s+game|\b)/i
  );
  if (explicitDayMatch) {
    const reqWeekday = weekdayNames.indexOf(explicitDayMatch[1].toLowerCase());
    if (reqWeekday >= 0 && reqWeekday !== nowParts.weekday) {
      return null;
    }
  }

  const leagueDefs: Array<{
    id: string;
    label: string;
    endpoint: string;
    siteUrl: string;
    hintRe: RegExp;
  }> = [
    {
      id: 'nfl',
      label: 'NFL',
      endpoint: 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard',
      siteUrl: 'https://www.espn.com/nfl/scoreboard',
      hintRe:
        /\b(nfl|49ers|niners|seahawks|chiefs|eagles|cowboys|packers|ravens|bills|lions|raiders|rams|chargers|bears|bengals|steelers|broncos|vikings|texans|dolphins|jets|patriots|saints|falcons|bucs|buccaneers|panthers|cardinals|commanders|colts|jaguars|titans|browns|giants|super bowl)\b/i,
    },
    {
      id: 'nba',
      label: 'NBA',
      endpoint: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard',
      siteUrl: 'https://www.espn.com/nba/scoreboard',
      hintRe:
        /\b(nba|warriors|lakers|celtics|knicks|suns|nuggets|bucks|heat|sixers|76ers|mavs|mavericks|spurs|clippers|kings|thunder|rockets|nets|bulls|cavaliers|cavs|timberwolves|wolves|pelicans|grizzlies|pacers|hawks|hornets|magic|pistons|raptors|wizards|blazers|jazz)\b/i,
    },
    {
      id: 'mlb',
      label: 'MLB',
      endpoint: 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard',
      siteUrl: 'https://www.espn.com/mlb/scoreboard',
      hintRe:
        /\b(mlb|baseball|dodgers|yankees|padres|mets|red sox|cubs|astros|braves|phillies|mariners|rangers|orioles|guardians|twins|tigers|royals|brewers|reds|pirates|rockies|diamondbacks|marlins|nationals|athletics|angels|white sox|blue jays|rays|giants|cardinals|world series)\b/i,
    },
    {
      id: 'nhl',
      label: 'NHL',
      endpoint: 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard',
      siteUrl: 'https://www.espn.com/nhl/scoreboard',
      hintRe:
        /\b(nhl|hockey|sharks|bruins|rangers|oilers|panthers|avalanche|maple leafs|canadiens|penguins|capitals|blackhawks|red wings|flyers|stars|golden knights|kraken|canucks|flames|ducks|devils|islanders|hurricanes|lightning|wild|blues|predators|sabres|senators|blue jackets)\b/i,
    },
    {
      id: 'cfb',
      label: 'College Football',
      endpoint: 'https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard',
      siteUrl: 'https://www.espn.com/college-football/scoreboard',
      hintRe: /\b(college football|ncaa football|cfb|cfp|sec|big ten|acc|big 12)\b/i,
    },
    {
      id: 'cbb',
      label: 'College Basketball',
      endpoint: 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard',
      siteUrl: 'https://www.espn.com/mens-college-basketball/scoreboard',
      hintRe: /\b(college basketball|ncaa basketball|march madness)\b/i,
    },
  ];

  // ALWAYS require explicit sports intent so everyday nouns ("heat index", "kings road", "sharks in Maui") NEVER hijack!
  const hasSportsIntent =
    /\b(score|scores|who won|did .* win|box score|game|games|play today|play tonight|playing today|playing tonight|schedule|standings|beat|vs\.?|versus|nfl|nba|mlb|nhl|ncaa|college football|college basketball|super bowl|world series|playoffs|espn|quarter|halftime|inning|touchdown|kickoff|tip-?off)\b/i.test(
      g
    );
  if (!hasSportsIntent) {
    return null;
  }

  let matchedLeagues = leagueDefs.filter((l) => l.hintRe.test(g));

  // Disambiguate shared team names when user explicitly named a city or sport ("SF Giants" -> MLB, "NY Giants" -> NFL)
  if (/\b(sf|san francisco)\s+giants\b/i.test(g) || /\bst\.?\s*louis\s+cardinals\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'mlb');
  } else if (/\b(ny|new york)\s+giants\b/i.test(g) || /\barizona\s+cardinals\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'nfl');
  } else if (/\btexas\s+rangers\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'mlb');
  } else if (/\b(ny|new york)\s+rangers\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'nhl');
  } else if (/\bflorida\s+panthers\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'nhl');
  } else if (/\bcarolina\s+panthers\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'nfl');
  } else if (/\b(la|los angeles)\s+kings\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'nhl');
  } else if (/\bsacramento\s+kings\b/i.test(g)) {
    matchedLeagues = matchedLeagues.filter((l) => l.id === 'nba');
  }

  // Support generic "football scores" / "basketball scores" too
  if (matchedLeagues.length === 0) {
    if (/\bfootball\b/i.test(g) && !/\bsoccer|premier|uefa|fifa\b/i.test(g)) {
      matchedLeagues.push(leagueDefs[0], leagueDefs[4]);
    } else if (/\bbasketball\b/i.test(g)) {
      matchedLeagues.push(leagueDefs[1]);
    }
  }

  if (matchedLeagues.length === 0) {
    return null;
  }

  const NON_TEAM_TOKENS = new Set([
    'the', 'what', 'was', 'were', 'did', 'who', 'won', 'win', 'score', 'scores', 'final',
    'game', 'games', 'today', 'tonight', 'this', 'week', 'nfl', 'nba', 'mlb', 'nhl', 'ncaa',
    'football', 'basketball', 'baseball', 'hockey', 'college', 'espn', 'check', 'wrapped',
    'over', 'and', 'for', 'with', 'from', 'something', 'about', 'live', 'right', 'now', 'play',
    'playing', 'beat', 'against', 'versus', 'san', 'new', 'los', 'bay', 'city', 'red', 'blue',
    'white', 'golden', 'maple', 'time', 'when', 'where', 'sunday', 'monday', 'tuesday',
    'wednesday', 'thursday', 'friday', 'saturday', 'schedule', 'standings', 'box',
  ]);
  const queryTeamTokens = g
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !NON_TEAM_TOKENS.has(t));

  const pages: Array<{ url: string; title: string; text: string }> = [];

  await Promise.all(
    matchedLeagues.slice(0, 2).map(async (league) => {
      try {
        const res = await fetch(league.endpoint, {
          headers: { 'User-Agent': 'HavenPersonalAssistant/1.0', Accept: 'application/json' },
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          events?: Array<{
            name?: string;
            date?: string;
            status?: { type?: { shortDetail?: string; completed?: boolean; state?: string } };
            competitions?: Array<{
              competitors?: Array<{
                homeAway?: string;
                winner?: boolean;
                score?: string;
                records?: Array<{ summary?: string }>;
                team?: { displayName?: string; shortDisplayName?: string; abbreviation?: string; name?: string };
              }>;
              headlines?: Array<{ shortLinkText?: string; description?: string }>;
            }>;
          }>;
        };

        const games: EspnScoreboardGame[] = [];
        const asksSchedule = /\b(schedule|next game|when do|when does)\b/i.test(g);
        const nowMs = Date.now();
        for (const ev of json.events || []) {
          const comp = ev.competitions?.[0];
          const competitors = comp?.competitors || [];
          if (competitors.length < 2) continue;
          // Ignore far-future offseason/preseason games (>7 days out) for live score queries
          if (ev.date && !asksSchedule) {
            const evMs = new Date(ev.date).getTime();
            if (!Number.isNaN(evMs) && Math.abs(evMs - nowMs) > 7 * 24 * 60 * 60 * 1000) {
              continue;
            }
          }

          const away = competitors.find((c) => c.homeAway === 'away') || competitors[0];
          const home = competitors.find((c) => c.homeAway === 'home') || competitors[1];
          const awayName = away.team?.displayName || away.team?.shortDisplayName || 'Away';
          const homeName = home.team?.displayName || home.team?.shortDisplayName || 'Home';
          const awayRec = away.records?.[0]?.summary ? ` (${away.records[0].summary})` : '';
          const homeRec = home.records?.[0]?.summary ? ` (${home.records[0].summary})` : '';
          const statusState = ev.status?.type?.state || '';
          const rawStatus = ev.status?.type?.shortDetail || '';
          const localDate = ev.date
            ? new Date(ev.date).toLocaleString('en-US', {
                timeZone: tz,
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                timeZoneName: 'short',
              })
            : '';

          const scoreLine =
            statusState === 'pre'
              ? `${awayName}${awayRec} at ${homeName}${homeRec} — Scheduled (${localDate || rawStatus})`
              : `${awayName} ${away.score ?? '0'}${awayRec} vs ${homeName} ${home.score ?? '0'}${homeRec} — ${rawStatus}${localDate ? ` (${localDate})` : ''}`;
          const headline = comp?.headlines?.[0]?.shortLinkText || comp?.headlines?.[0]?.description || '';
          const summaryLine = headline ? `${scoreLine} | Note: ${headline.slice(0, 160)}` : scoreLine;
          const searchBlob = `${ev.name || ''} ${awayName} ${away.team?.abbreviation || ''} ${homeName} ${home.team?.abbreviation || ''} ${awayName.includes('49ers') || homeName.includes('49ers') ? 'niners' : ''}`.toLowerCase();
          games.push({
            name: ev.name || `${awayName} vs ${homeName}`,
            date: localDate,
            statusDetail: rawStatus,
            summaryLine,
            searchBlob,
          });
        }

        if (games.length === 0) return;

        // Word-boundary team matching ONLY (never ".includes('nets')" matching "Charlotte Hornets"!)
        const teamAliasesFromLeague = league.hintRe.source
          .replace(/^\\b\(|\)\\b$/g, '')
          .split('|')
          .filter(
            (tok) =>
              !/^(nfl|nba|mlb|nhl|super bowl|world series|baseball|hockey|college|ncaa|cfb|cfp|sec|big|acc|march)/.test(
                tok
              )
          )
          .filter((tok) => new RegExp(`\\b${escapeMatchRegex(tok)}\\b`, 'i').test(g))
          .map((tok) =>
            tok === 'niners'
              ? '49ers'
              : tok === 'bucs'
                ? 'buccaneers'
                : tok === '76ers'
                  ? 'sixers'
                  : tok === 'mavs'
                    ? 'mavericks'
                    : tok === 'cavs'
                      ? 'cavaliers'
                      : tok === 'wolves'
                        ? 'timberwolves'
                        : tok
          );
        const uniqueRequestedTeams = Array.from(new Set(teamAliasesFromLeague));

        const matchedGames =
          uniqueRequestedTeams.length >= 2
            ? games.filter((gm) => uniqueRequestedTeams.every((tok) => hasWordBoundaryMatch(gm.searchBlob, tok)))
            : uniqueRequestedTeams.length === 1
              ? games.filter((gm) => hasWordBoundaryMatch(gm.searchBlob, uniqueRequestedTeams[0]))
              : queryTeamTokens.length
                ? games.filter((gm) => queryTeamTokens.some((tok) => hasWordBoundaryMatch(gm.searchBlob, tok)))
                : games;

        if ((uniqueRequestedTeams.length > 0 || queryTeamTokens.length > 0) && matchedGames.length === 0) {
          return;
        }

        const selected =
          uniqueRequestedTeams.length > 0 || queryTeamTokens.length > 0
            ? matchedGames.slice(0, 8)
            : games.slice(0, 16);
        pages.push({
          url: league.siteUrl,
          title: `ESPN ${league.label} Live Scoreboard`,
          text: selected.map((gm) => `- ${gm.summaryLine}`).join('\n'),
        });
      } catch {
        // non-fatal — fall through cleanly to Groq browser_search
      }
    })
  );

  return pages.length > 0 ? pages : null;
}

export async function fetchPublicKnowledgeFallback(
  query: string
): Promise<Array<{ url: string; title: string; text: string }>> {
  const results: Array<{ url: string; title: string; text: string }> = [];
  const headers = { 'User-Agent': 'HavenPersonalAssistant/1.0 (https://localhost; local-user-agent)' };

  const brave = await queryBraveSearchApi(query);
  if (brave && brave.summaryText.length >= 60) {
    results.push({
      url: brave.results[0]?.url || 'https://search.brave.com',
      title: `Brave Search: ${query}`,
      text: brave.summaryText,
    });
    return results;
  }

  // 1. Official DuckDuckGo Instant Answer JSON API
  try {
    const ddgRes = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      { headers, signal: AbortSignal.timeout(5000) }
    );
    if (ddgRes.ok) {
      const ddg = (await ddgRes.json()) as {
        Heading?: string;
        AbstractText?: string;
        AbstractURL?: string;
        Answer?: string;
        RelatedTopics?: Array<{ Text?: string }>;
      };
      const parts = [
        ddg.Answer,
        ddg.AbstractText,
        ...(ddg.RelatedTopics || [])
          .slice(0, 4)
          .map((t) => t.Text)
          .filter(Boolean),
      ].filter(Boolean);
      const combined = parts.join('\n').trim();
      if (combined.length >= 60) {
        results.push({
          url: ddg.AbstractURL || 'https://duckduckgo.com',
          title: ddg.Heading || query,
          text: combined,
        });
      }
    }
  } catch {
    // non-fatal
  }

  // 2. Official Wikipedia Public Action API (search -> plain-text article extract)
  try {
    const searchRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&format=json`,
      { headers, signal: AbortSignal.timeout(6000) }
    );
    if (searchRes.ok) {
      const searchJson = (await searchRes.json()) as {
        query?: { search?: Array<{ pageid: number; title: string; snippet: string }> };
      };
      const top = searchJson.query?.search?.[0];
      if (top?.pageid) {
        const extRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&pageids=${top.pageid}&explaintext=1&exchars=4000&format=json`,
          { headers, signal: AbortSignal.timeout(6000) }
        );
        if (extRes.ok) {
          const extJson = (await extRes.json()) as {
            query?: { pages?: Record<string, { title?: string; extract?: string }> };
          };
          const page = extJson.query?.pages?.[String(top.pageid)];
          if (page?.extract && page.extract.trim().length >= 120) {
            const slug = encodeURIComponent((page.title || top.title).replace(/\s+/g, '_'));
            results.push({
              url: `https://en.wikipedia.org/wiki/${slug}`,
              title: page.title || top.title,
              text: page.extract.trim(),
            });
          }
        }
      }
    }
  } catch {
    // non-fatal
  }

  return results;
}

function hasRichInstantAnswer(text: string, goal: string): boolean {
  const top = text.slice(0, 1200);
  // Weather instant card (temperature + conditions/high-low/humidity/wind)
  if (
    /\b(weather|forecast|temperature|rain|hot|cold)\b/i.test(goal) &&
    /\d+\s*°\s*[FC]?\b/i.test(top) &&
    /(humidity|wind|precipitation|clear|cloudy|sunny|rain|snow|H\s*\d+°)/i.test(top)
  ) {
    return true;
  }
  // Local store / business hours instant card (open until / closes at / closes X PM)
  if (
    /\b(hours|close|closes|open)\b/i.test(goal) &&
    /(open until|closes?\s+(at\s+)?\d{1,2}(:\d{2})?\s*(am|pm)|open now|closed now|\d{1,2}:\d{2}\s*(am|pm))/i.test(
      top
    )
  ) {
    return true;
  }
  return false;
}

function isAllowedDirectUrl(candidateUrl: string, userGoal: string): boolean {
  if (!/^https?:\/\//i.test(candidateUrl)) return false;
  try {
    const host = new URL(candidateUrl).hostname.toLowerCase().replace(/^www\./, '');
    // Reject search engines masquerading as direct URLs (let Brave Search handle queries cleanly)
    if (host.includes('google.com') || host.includes('bing.com') || host.includes('duckduckgo.com')) {
      return false;
    }
    if (userGoal.toLowerCase().includes(host)) return true;
    return KNOWN_SAFE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

export class AgentOrchestrator {
  private messages: ChatMessage[] = [];
  private listeners = new Set<(event: { type: string; payload: unknown }) => void>();
  private pendingApproval: PendingApprovalAction | null = null;
  private pendingConnects = new Map<string, PendingConnectPrompt>();
  private pendingCredentials = new Map<string, PendingCredentialPrompt>();
  private pendingTwoFactors = new Map<string, PendingTwoFactorPrompt>();
  private lastPlaidSyncMs = 0;
  private pendingManualSignIn: {
    site: SiteLoginTarget;
    originalGoal: string;
    progressMsgId: string;
    steps: NonNullable<ChatMessage['browserSteps']>;
    rememberSession: boolean;
    onResumed?: () => Promise<void>;
  } | null = null;
  private lastLoginAttempt: {
    site: SiteLoginTarget;
    vaultRef: string;
    originalGoal: string;
    rememberSession: boolean;
  } | null = null;
  private recentAuthenticatedSites = new Map<string, RecentAuthenticatedSiteContext>();
  private isBusy = false;
  private resumingManualSignIn = false;
  private restoreEpoch = 0;
  private pendingQueuedMsgIds = new Set<string>();
  private messageQueueTimer: NodeJS.Timeout | null = null;
  private messageQueue: Array<{
    text: string;
    options?: {
      skipPushUser?: boolean;
      internalPrompt?: string;
      queuedUserMsgId?: string;
      dedupUserMsgId?: string;
      fromProactiveAction?: boolean;
    };
  }> = [];
  private lastActivityAt = Date.now();
  private proactiveTimer: NodeJS.Timeout | null = null;
  private pendingMemorySync: Promise<void> | null = null;
  private proactiveSyncInFlight = false;
  private proactiveRunPromise: Promise<{
    triggered: boolean;
    source?: string;
    message?: string;
    syncedGoogle?: boolean;
  }> | null = null;
  private proactiveRunIsManual = false;
  private turnSeq = 0;
  private isShutDown = false;
  private reflectedMsgIds = new Set<string>();
  private pendingReflection: Promise<void> | null = null;
  private lastGentleBootstrapCheckAt = 0;
  private memoryMutationSeq = 0;
  private lastBrainSweepFailureAt = 0;
  private lastBrainSweepStaleAt = 0;
  private lastUiInteractionAt = 0;
  private brainSweepPromotedToManual = false;
  private brainSweepInFlight: Promise<{
    ran: boolean;
    deleted: number;
    updated: number;
    linked: number;
    merged: number;
    skippedReason?: 'busy' | 'not_due' | 'empty' | 'stale' | 'error';
  }> | null = null;
  private readonly dataDir: string;
  private readonly messagesFile: string;
  private vault: EncryptedVault;
  private vm: EphemeralVMManager;
  private memory: EncryptedMemoryStore;
  private brain: EncryptedBrainStore;
  private profile: LocalProfileStore;
  private connectors: LocalConnectorsStore;
  private push: PushNotificationService;
  private getConfig: () => EngineConfig;

  constructor(params: {
    vault: EncryptedVault;
    vm: EphemeralVMManager;
    memory: EncryptedMemoryStore;
    brain?: EncryptedBrainStore;
    profile: LocalProfileStore;
    connectors: LocalConnectorsStore;
    push: PushNotificationService;
    dataDir?: string;
    getConfig: () => EngineConfig;
  }) {
    this.vault = params.vault;
    this.vm = params.vm;
    this.memory = params.memory;
    this.profile = params.profile;
    this.connectors = params.connectors;
    this.push = params.push;
    this.dataDir = path.resolve(params.dataDir || process.cwd());
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this.brain = params.brain || new EncryptedBrainStore(this.dataDir, this.memory);
    this.messagesFile = path.join(this.dataDir, '.haven-messages.enc');
    this.getConfig = params.getConfig;

    // Automatically cancel any pending VM-backed prompts (2FA, manual sign-in, live-VM approvals, login_error credentials),
    // complete orphaned browser progress cards, and drain queued chat turns if the idle VM shreds or crashes!
    this.vm.onStateChange((vmState) => {
      if ((vmState.status === 'shredding' || vmState.status === 'sleeping') && !this.isBusy) {
        this.cancelStalePendingTwoFactors();
        this.clearPendingManualSignIn();
        this.cancelStalePendingApproval({ onlyLiveVm: true });
        this.cancelStalePendingCredentials({ onlyLiveVm: true });
        this.completeActiveBrowserProgress();
        this.scheduleNextQueuedMessage();
      }
    });

    this.loadPersistedMessages();
    let greetingId = this.messages[0]?.id || `welcome-1-${uuid().slice(0, 8)}`;
    if (!this.messages.length) {
      const freshWelcome = this.createWelcomeMessages();
      greetingId = freshWelcome[0].id;
      this.messages.push(...freshWelcome);
    }

    this.profile.onChange((updated) => {
      const first = this.messages.find((m) => m.id === greetingId);
      if (first) {
        const nextGreetingName = updated.userName ? ` ${updated.userName}` : '';
        const nextText = `Hey${nextGreetingName} — I’m ${updated.assistantName}. Text me anything you need help with, in any language.`;
        if (first.text !== nextText) {
          first.text = nextText;
          this.persistMessages();
          this.broadcast('message_update', first);
        }
      }
    });

    this.memory.onChange(() => {
      this.memoryMutationSeq++;
    });
    this.brain.onChange(() => {
      this.memoryMutationSeq++;
    });
    this.vault.onChange((entries) => {
      const liveDomains = new Set(
        entries.flatMap((e) => e.pinnedDomains.map((d) => normalizeBaseDomain(d))).filter(Boolean)
      );
      for (const [domain, rec] of this.recentAuthenticatedSites.entries()) {
        const hasSessionNow = this.vault.hasSiteSession(domain);
        if (rec.hadSavedSession && !hasSessionNow) {
          this.recentAuthenticatedSites.delete(domain);
        } else if (rec.vaultBacked && !liveDomains.has(domain) && !hasSessionNow) {
          this.recentAuthenticatedSites.delete(domain);
        }
      }
      if (this.lastLoginAttempt) {
        const lastDomain = normalizeBaseDomain(this.lastLoginAttempt.site.domain);
        if (!liveDomains.has(lastDomain) && !this.vault.hasSiteSession(lastDomain)) {
          this.lastLoginAttempt = null;
        }
      }
    });

    this.startProactiveWatcher();
  }

  private createWelcomeMessages(): ChatMessage[] {
    const p = this.profile.get();
    const greetingName = p.userName ? ` ${p.userName}` : '';
    return [
      {
        id: `welcome-1-${uuid().slice(0, 8)}`,
        sender: 'haven',
        kind: 'text',
        timestamp: new Date().toISOString(),
        text: `Hey${greetingName} — I’m ${p.assistantName}. Text me anything you need help with, in any language.`,
      },
      {
        id: `welcome-2-${uuid().slice(0, 8)}`,
        sender: 'haven',
        kind: 'text',
        timestamp: new Date().toISOString(),
        text: "I can answer everyday questions, remember important dates and plans, or look things up online for you — all inside your private, encrypted workspace.",
      },
    ];
  }

  private loadPersistedMessages() {
    try {
      if (!fs.existsSync(this.messagesFile)) {
        this.messages = [];
        return;
      }
      const parsed = decryptAesGcmJson<ChatMessage[]>(
        fs.readFileSync(this.messagesFile, 'utf8'),
        'haven-chat-history-salt-v1'
      );
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Resolve any in-flight pending cards from before restart so stale buttons never dead-end
        this.messages = parsed.slice(-120).map((m) => {
          const copy = { ...m };
          if (copy.approval?.status === 'pending') {
            copy.approval = { ...copy.approval, status: 'rejected' };
          }
          if (copy.credentialPrompt?.status === 'pending') {
            copy.credentialPrompt = { ...copy.credentialPrompt, status: 'rejected' };
          }
          if (copy.twoFactorPrompt?.status === 'pending') {
            copy.twoFactorPrompt = { ...copy.twoFactorPrompt, status: 'cancelled' };
          }
          if (copy.connectPrompt?.status === 'pending') {
            copy.connectPrompt = { ...copy.connectPrompt, status: 'dismissed' };
          }
          if (copy.kind === 'browser_progress') {
            if (!copy.browserCompleted) {
              copy.browserCompleted = true;
            }
            if (copy.manualSignInSite) {
              delete copy.manualSignInSite;
            }
            if (Array.isArray(copy.browserSteps) && copy.browserSteps.some((s) => s.status !== 'done')) {
              copy.browserSteps = copy.browserSteps.map((s) =>
                s.status === 'done' ? s : { ...s, status: 'done' as const }
              );
            }
          }
          return copy;
        });
      }
    } catch {
      // ignore corrupted/missing history
    }
  }

  private writeMessagesNow() {
    try {
      const slice = this.messages.slice(-120);
      writeFileSafe(this.messagesFile, encryptAesGcmJson(slice, 'haven-chat-history-salt-v1'));
    } catch {
      // non-fatal
    }
  }

  private persistMessages() {
    // Route through writeFileSafe (leading-edge immediate + trailing coalesce under Cloud Run GCS FUSE)
    this.writeMessagesNow();
  }

  cancelPendingMessageWrites() {
    // Message persistence routes directly through cryptoHelper.writeFileSafe, which is cancelled via cancelPendingWritesUnder(dataDir).
  }

  flushPendingWrites() {
    // Message persistence routes directly through cryptoHelper.writeFileSafe, flushed via flushAllPendingFileWritesAsync().
  }

  /**
   * Marks the user as actively interacting with Haven (chat, Memory cards, or Brain Inspector)
   * so background idle sweeps wait until editing/viewing settles.
   */
  touchActivity(): void {
    const now = Date.now();
    this.lastActivityAt = now;
    this.lastUiInteractionAt = now;
  }

  /**
   * Returns true while a Brain Consolidation Sweep is actively executing.
   */
  isBrainSweepInFlight(): boolean {
    return this.brainSweepInFlight !== null;
  }

  /**
   * Fast pre-check for background schedulers (e.g. Cloud Scheduler `/api/internal/tick`) so
   * capped tick slots are only consumed by workspaces actually eligible to run a consolidation sweep.
   */
  isBackgroundBrainSweepEligible(now = new Date()): boolean {
    if (this.isShutDown || this.isBusy || this.proactiveRunPromise || this.pendingMemorySync || this.brainSweepInFlight) {
      return false;
    }
    if (!this.profile.get().onboardingCompleted) return false;
    if (!this.brain.isBrainSweepDue(now)) return false;
    const nowMs = now.getTime();
    if (nowMs - this.lastBrainSweepFailureAt < 10 * 60_000) return false;
    if (nowMs - this.lastBrainSweepStaleAt < 2 * 60_000) return false;
    if (this.lastUiInteractionAt > 0 && Date.now() - this.lastUiInteractionAt < 60_000) return false;
    return true;
  }

  private startProactiveWatcher() {
    this.proactiveTimer = setInterval(() => {
      void this.maybeSendAutonomousProactiveMessage()
        .then((res) => {
          if (
            !res.triggered &&
            Date.now() - this.lastActivityAt >= 60_000 &&
            this.isBackgroundBrainSweepEligible()
          ) {
            return this.runBrainConsolidationSweep();
          }
          return undefined;
        })
        .catch(() => {});
    }, 15000);
  }

  private async syncConnectorsForProactive(opts?: {
    force?: boolean;
    expectedRestoreEpoch?: number;
  }): Promise<{ syncedGoogle: boolean; googleAuthExpired: boolean }> {
    if (this.proactiveSyncInFlight) {
      return { syncedGoogle: false, googleAuthExpired: false };
    }
    const startRestoreEpoch = opts?.expectedRestoreEpoch ?? this.restoreEpoch;
    const isStaleRestore = () => this.isShutDown || this.restoreEpoch !== startRestoreEpoch;
    this.proactiveSyncInFlight = true;
    let syncedGoogle = false;
    let googleAuthExpired = false;
    const nowMs = Date.now();
    const userTz = this.profile.getTimeZone();

    try {
      // 1. Refresh Google Calendar + Gmail (at most once every 4 minutes unless forced)
      const googleDue =
        Boolean(opts?.force) || nowMs - this.connectors.getLastGoogleBackgroundSyncMs() >= 4 * 60_000;
      if (
        !isStaleRestore() &&
        googleDue &&
        hasGoogleOAuthTokens(this.dataDir) &&
        (this.connectors.isConnected('calendar') || this.connectors.isConnected('gmail'))
      ) {
        try {
          const synced = await syncGoogleCalendarAndGmail(this.dataDir, userTz);
          if (
            !isStaleRestore() &&
            (this.connectors.isConnected('calendar') || this.connectors.isConnected('gmail'))
          ) {
            this.connectors.replaceRealGoogleData(synced.events, synced.emails, synced.email, {
              sentEmails: synced.sentEmails,
              calendarOk: synced.calendarOk,
              inboxOk: synced.inboxOk,
              sentOk: synced.sentOk,
              markBackgroundSynced: true,
            });
            syncedGoogle = true;
          }
        } catch (err) {
          if (!isStaleRestore()) {
            const errMsg = err instanceof Error ? err.message : String(err);
            // Only flag OAuth expiration on real auth errors — NEVER on transient 5xx Google outages!
            if (
              !/\b5\d\d\b/.test(errMsg) &&
              /\b(400|401|403|invalid_grant|revoked|session expired)\b/i.test(errMsg)
            ) {
              googleAuthExpired = true;
            }
          }
          // Preserve cached events & emails on transient outages
        }
      }

      // 2. Refresh Apple iCloud / Outlook .ics calendar (at most every 15 minutes)
      const icsUrl = this.connectors.getCalendarIcsUrl();
      const icsDue =
        Boolean(opts?.force) || nowMs - this.connectors.getLastIcsBackgroundSyncMs() >= 15 * 60_000;
      if (!isStaleRestore() && icsDue && icsUrl && this.connectors.isConnected('calendar')) {
        try {
          const { normalizedUrl, events } = await fetchRealIcsCalendar(icsUrl, userTz);
          // Re-verify restore epoch + calendar still connected to the same ICS URL after network await!
          if (!isStaleRestore() && this.connectors.isConnected('calendar') && this.connectors.getCalendarIcsUrl() === icsUrl) {
            const existing = this.connectors.getSnapshot().connectors.find((c) => c.id === 'calendar');
            this.connectors.connectRealCalendar(
              events,
              existing?.sourceLabel || new URL(normalizedUrl).hostname,
              normalizedUrl,
              { markBackgroundSynced: true }
            );
          }
        } catch {
          // non-fatal
        }
      }

      // 3. Refresh Plaid transactions/balances (at most every 6 hours)
      const plaidDue =
        Boolean(opts?.force) || nowMs - this.connectors.getLastPlaidBackgroundSyncMs() >= 6 * 60 * 60_000;
      if (!isStaleRestore() && plaidDue && this.connectors.isConnected('plaid') && hasPlaidItems(this.dataDir)) {
        try {
          const synced = await syncAllPlaidItems(this.dataDir);
          // Re-verify restore epoch + Plaid still connected after network await (never overwrite restored workspace!)
          if (!isStaleRestore() && this.connectors.isConnected('plaid')) {
            if (synced.accounts.length > 0 || synced.transactions.length > 0 || synced.holdings.length > 0) {
              this.connectors.replaceRealPlaidData(
                synced.accounts,
                synced.transactions,
                synced.institutionNames,
                synced.holdings,
                { markBackgroundSynced: true }
              );
            } else {
              this.connectors.markPlaidBackgroundSynced();
            }
          }
        } catch {
          // non-fatal
        }
      }
    } finally {
      this.proactiveSyncInFlight = false;
    }

    return { syncedGoogle, googleAuthExpired };
  }

  private async deliverProactiveMessage(params: {
    key: string;
    source: NonNullable<ChatMessage['proactiveSource']>;
    text: string;
    quickReplies?: string[];
    suggestedActions?: ProactiveSuggestedAction[];
    meta?: ProactiveMeta;
    evaluatedEmailIds?: string[];
    awaitPush?: boolean;
    skipCooldown?: boolean;
    countTowardDailyBudget?: boolean;
    updateCooldown?: boolean;
    morningBriefDateKey?: string;
    morningBriefEventIds?: string[];
    expectedRestoreEpoch?: number;
    now?: Date;
  }): Promise<boolean> {
    if (
      this.isShutDown ||
      (params.expectedRestoreEpoch !== undefined && this.restoreEpoch !== params.expectedRestoreEpoch)
    ) {
      return false;
    }
    // Synchronous atomic idempotency guard: never double-deliver the same nudge key!
    if (this.connectors.hasNudged(params.key)) {
      return false;
    }

    const assistantName = this.profile.get().assistantName || 'Haven';
    const proactiveMeta: ProactiveMeta = {
      ...(params.meta || {}),
      triggerKey: params.key,
    };
    const proactiveActions = buildProactiveActions({
      source: params.source,
      suggestedActions: params.suggestedActions,
      quickReplies: params.quickReplies,
      meta: proactiveMeta,
    });
    const nonIgnoreLabels = proactiveActions
      .filter((a) => a.kind !== 'ignore')
      .map((a) => a.label);
    const effectiveQuickReplies = params.quickReplies?.length
      ? params.quickReplies
      : nonIgnoreLabels;

    this.pushMessage({
      sender: 'haven',
      kind: 'text',
      isProactive: true,
      proactiveSource: params.source,
      quickReplies: effectiveQuickReplies.length ? effectiveQuickReplies : undefined,
      proactiveActions,
      proactiveActionState: { status: 'pending' },
      proactiveMeta,
      text: params.text,
    });
    // Transactional single-write commit: ONLY mark nudged AFTER the message is generated and saved!
    if (params.skipCooldown) {
      this.connectors.markNudged(params.key);
    } else {
      this.connectors.markProactiveDelivered(params.key, params.evaluatedEmailIds || [], {
        countTowardDailyBudget: params.countTowardDailyBudget,
        updateCooldown: params.updateCooldown,
        morningBriefDateKey: params.morningBriefDateKey,
        morningBriefEventIds: params.morningBriefEventIds,
        now: params.now,
      });
    }

    this.broadcast('notification', {
      title: assistantName,
      body: params.text,
      kind: 'proactive',
      source: params.source,
    });

    const pushPromise = this.push.sendAll({
      title: assistantName,
      body: params.text,
      tag: `haven-proactive-${params.key}`,
    });
    if (params.awaitPush) {
      let pushTimeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          pushPromise.catch(() => 0),
          new Promise<void>((r) => {
            pushTimeout = setTimeout(r, 6000);
          }),
        ]);
      } finally {
        if (pushTimeout) clearTimeout(pushTimeout);
      }
    } else {
      void pushPromise;
    }
    return true;
  }

  /**
   * Resolves a literal action button tapped at the bottom of a proactive message:
   * - ignore: quietly dismisses the card in place (zero chat clutter!) and records feedback
   * - mute_sender: permanently silences proactive alerts from that sender/domain
   * - complete_reminder / snooze_reminder: executes immediately on device
   * - complete_task / snooze_task: updates active task immediately in memory
   * - prompt: marks card acted and executes the concrete self-contained prompt in chat
   */
  async resolveProactiveAction(
    messageId: string,
    actionId: string,
    opts?: { executePrompt?: boolean }
  ): Promise<{
    ok: boolean;
    stale?: boolean;
    message?: ChatMessage;
    startedTurn?: boolean;
    promptToRun?: string;
    mutedSender?: string | null;
    error?: string;
  }> {
    const msg = this.messages.find((m) => m.id === messageId);
    if (!msg || !msg.isProactive) {
      return { ok: false, error: 'Proactive message not found' };
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const meta = msg.proactiveMeta || {};

    // Allow 1-tap "Don't alert me about [Sender]" even right after ignoring a Gmail card!
    if (actionId === 'mute_sender') {
      const target = meta.isAutomatedSender
        ? extractProactiveMuteTarget(meta.senderEmail, meta.senderName)
        : meta.senderEmail?.trim().toLowerCase() || normalizeProactiveMuteEntry(meta.senderName || '');
      const muted = target ? this.connectors.muteProactiveSender(target) : null;
      if (!muted) {
        return { ok: false, error: 'Could not identify sender to mute' };
      }
      this.updateMessage(msg.id, {
        proactiveActionState: {
          status: msg.proactiveActionState?.status === 'acted' ? 'acted' : 'ignored',
          chosenActionId: msg.proactiveActionState?.chosenActionId || 'ignore',
          chosenLabel: msg.proactiveActionState?.chosenLabel || 'Ignored',
          resolvedAt: msg.proactiveActionState?.resolvedAt || nowIso,
          mutedSender: muted,
        },
      });
      this.flushPendingWrites();
      return {
        ok: true,
        message: this.messages.find((m) => m.id === msg.id),
        startedTurn: false,
        mutedSender: muted,
      };
    }

    // Already resolved? Return idempotently without double-executing!
    if (msg.proactiveActionState && msg.proactiveActionState.status !== 'pending') {
      return { ok: true, stale: true, message: msg, startedTurn: false };
    }

    const action = (msg.proactiveActions || []).find((a) => a.id === actionId);
    if (!action) {
      return { ok: false, error: 'Action not found on message' };
    }

    if (action.kind === 'ignore') {
      let autoMuted: string | null = null;
      // Auto-learn mute ONLY for automated / company senders (never auto-mute real human contacts on passive ignores!)
      if (msg.proactiveSource === 'gmail' && meta.isAutomatedSender) {
        const dismissTarget = extractProactiveMuteTarget(meta.senderEmail, meta.senderName);
        if (dismissTarget) {
          autoMuted = this.connectors.recordProactiveDismissal(dismissTarget).autoMuted;
        }
      }
      this.updateMessage(msg.id, {
        proactiveActionState: {
          status: 'ignored',
          chosenActionId: action.id,
          chosenLabel: action.label,
          resolvedAt: nowIso,
          ...(autoMuted ? { mutedSender: autoMuted } : {}),
        },
      });
      this.flushPendingWrites();
      return {
        ok: true,
        message: this.messages.find((m) => m.id === msg.id),
        startedTurn: false,
        mutedSender: autoMuted,
      };
    }

    if (action.kind === 'complete_reminder') {
      const completed = meta.reminderId ? this.connectors.completeReminder(meta.reminderId) : null;
      this.updateMessage(msg.id, {
        proactiveActionState: {
          status: 'acted',
          chosenActionId: action.id,
          chosenLabel: completed ? 'Marked done' : 'Already cleared',
          resolvedAt: nowIso,
        },
      });
      this.flushPendingWrites();
      return {
        ok: true,
        message: this.messages.find((m) => m.id === msg.id),
        startedTurn: false,
      };
    }

    if (action.kind === 'snooze_reminder') {
      const snoozeMin = action.snoozeMinutes || 60;
      const snoozed = meta.reminderId
        ? this.connectors.snoozeReminder(meta.reminderId, snoozeMin, this.profile.getTimeZone(), now)
        : null;
      const chosenLabel = snoozed ? `Snoozed to ${snoozed.due}` : 'Already cleared';
      this.updateMessage(msg.id, {
        proactiveActionState: {
          status: 'acted',
          chosenActionId: action.id,
          chosenLabel,
          resolvedAt: nowIso,
        },
      });
      this.flushPendingWrites();
      return {
        ok: true,
        message: this.messages.find((m) => m.id === msg.id),
        startedTurn: false,
      };
    }

    if (action.kind === 'complete_task') {
      const doneItem = meta.taskId ? this.memory.update(meta.taskId, { status: 'done', followUpAt: null }) : null;
      this.updateMessage(msg.id, {
        proactiveActionState: {
          status: 'acted',
          chosenActionId: action.id,
          chosenLabel: doneItem ? 'Marked done' : 'Already cleared',
          resolvedAt: nowIso,
        },
      });
      this.flushPendingWrites();
      return {
        ok: true,
        message: this.messages.find((m) => m.id === msg.id),
        startedTurn: false,
      };
    }

    if (action.kind === 'snooze_task') {
      let snoozedItem = null;
      if (meta.taskId) {
        const existingTask = this.memory.getById(meta.taskId);
        if (existingTask && existingTask.status !== 'done') {
          const tz = sanitizeTimeZone(this.profile.getTimeZone());
          const tomorrowZ = addCalendarDays(getZonedParts(now, tz), 1);
          const tomorrowMorning = zonedWallClockToDate(
            { year: tomorrowZ.year, month: tomorrowZ.month, day: tomorrowZ.day, hour: 9, minute: 0 },
            tz
          );
          snoozedItem = this.memory.markFollowedUp(meta.taskId, tomorrowMorning.toISOString(), now);
        }
      }
      this.updateMessage(msg.id, {
        proactiveActionState: {
          status: 'acted',
          chosenActionId: action.id,
          chosenLabel: snoozedItem ? 'Snoozed until tomorrow' : 'Already cleared',
          resolvedAt: nowIso,
        },
      });
      this.flushPendingWrites();
      return {
        ok: true,
        message: this.messages.find((m) => m.id === msg.id),
        startedTurn: false,
      };
    }

    // kind === 'prompt': mark card acted and execute the concrete self-contained prompt!
    const promptToRun = (action.prompt || action.label).trim();
    this.updateMessage(msg.id, {
      proactiveActionState: {
        status: 'acted',
        chosenActionId: action.id,
        chosenLabel: action.label,
        resolvedAt: nowIso,
      },
    });
    this.flushPendingWrites();
    const updatedMsg = this.messages.find((m) => m.id === msg.id);
    if (opts?.executePrompt !== false && promptToRun) {
      await this.handleUserMessage(promptToRun, { fromProactiveAction: true });
    }
    return {
      ok: true,
      message: updatedMsg,
      startedTurn: Boolean(promptToRun),
      promptToRun,
    };
  }

  private async maybeSendAutonomousProactiveMessage(opts?: {
    ignoreIdleCooldown?: boolean;
    awaitPush?: boolean;
    forceSync?: boolean;
    manualTrigger?: boolean;
  }): Promise<{ triggered: boolean; source?: string; message?: string; syncedGoogle?: boolean }> {
    // Single-flight loop: cleanly coalesces overlapping manual & background checks so two scans NEVER race!
    while (this.proactiveRunPromise) {
      if (!opts?.awaitPush && !opts?.manualTrigger) {
        return { triggered: false };
      }
      const inFlightWasManual = this.proactiveRunIsManual;
      const prev = await this.proactiveRunPromise.catch(() => ({ triggered: false }));
      if (prev.triggered || !opts?.manualTrigger || inFlightWasManual) {
        return prev;
      }
    }
    if (this.isBusy && !opts?.manualTrigger) return { triggered: false };
    // Never let the 15s background proactive watcher collide with & stale-abort an in-flight brain consolidation sweep!
    if (this.brainSweepInFlight && !opts?.manualTrigger && !opts?.awaitPush) {
      return { triggered: false };
    }

    const p = this.profile.get();
    if (!p.onboardingCompleted && !opts?.manualTrigger) return { triggered: false };
    if (this.isShutDown) return { triggered: false };
    // Proactive check-ins & alerts are ALWAYS ON as part of Haven's core experience (Quiet Hours protects sleep time!)
    if (!opts?.ignoreIdleCooldown && !opts?.manualTrigger && Date.now() - this.lastActivityAt < 9000) {
      return { triggered: false };
    }

    const isManual = Boolean(opts?.manualTrigger);
    this.proactiveRunIsManual = isManual;
    const runPromise = this.executeProactiveScan(opts).finally(() => {
      if (this.proactiveRunPromise === runPromise) {
        this.proactiveRunPromise = null;
        this.proactiveRunIsManual = false;
      }
    });
    this.proactiveRunPromise = runPromise;
    return runPromise;
  }

  private async executeProactiveScan(opts?: {
    ignoreIdleCooldown?: boolean;
    awaitPush?: boolean;
    forceSync?: boolean;
    manualTrigger?: boolean;
  }): Promise<{ triggered: boolean; source?: string; message?: string; syncedGoogle?: boolean }> {
    const startRestoreEpoch = this.restoreEpoch;
    const isRestoreStale = () => this.isShutDown || this.restoreEpoch !== startRestoreEpoch;
    try {
      const p = this.profile.get();
      const now = new Date();
      const userTz = this.profile.getTimeZone();
      const userLocLabel = this.profile.getLocationSummary();
      const { syncedGoogle, googleAuthExpired } = await this.syncConnectorsForProactive({
        force: Boolean(opts?.forceSync || opts?.manualTrigger),
        expectedRestoreEpoch: startRestoreEpoch,
      });

      // If a backup restore happened OR the user started a chat turn while background sync was running, bail cleanly!
      if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) {
        return { triggered: false, syncedGoogle };
      }

      const cfg = this.getConfig();
      const shouldRedact = Boolean(cfg.redactPiiBeforeModel && cfg.provider !== 'local_ollama');
      const redact = (val: string) =>
        shouldRedact ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted : val;
      const lastUserMsg = [...this.messages].reverse().find((m) => m.sender === 'user')?.text;
      const safeLangSample = lastUserMsg ? redact(lastUserMsg) : undefined;
      const buildMemCtx = (hint?: string) =>
        redact(
          `${this.profile.toPromptContext()}\n${this.brain.retrieveAssociativeContext(hint, {
            redactFn: shouldRedact ? redact : undefined,
          })}`
        );

      const inQuietHours = !opts?.manualTrigger && this.profile.isInQuietHours(now);
      const msSinceLastProactive = now.getTime() - this.connectors.getLastProactiveSentMs();
      const inGeneralCooldown = !opts?.manualTrigger && msSinceLastProactive < 90 * 60_000;
      const inUrgentCooldown = !opts?.manualTrigger && msSinceLastProactive < 15 * 60_000;
      const dailyProactiveCount = this.connectors.getDailyProactiveCount(userTz, now);
      const overDailyBudget = !opts?.manualTrigger && dailyProactiveCount >= 3;
      const streak = countUnansweredProactiveStreak(this.messages);
      const msSinceStreakMsg =
        streak.lastProactiveAtMs > 0
          ? Math.max(0, now.getTime() - streak.lastProactiveAtMs)
          : msSinceLastProactive;
      // Bounded backoff decay: 2 unanswered -> pause 12h; 3+ unanswered -> pause 36h (never silences Haven permanently!)
      const inStreakBackoff =
        !opts?.manualTrigger &&
        ((streak.count >= 3 && msSinceStreakMsg < 36 * 3_600_000) ||
          (streak.count >= 2 && msSinceStreakMsg < 12 * 3_600_000));

      // 1. PRIORITY 1 — Due user-set Reminders (ALWAYS fires on time, never consumes daily budget or poisons cooldown!)
      const remTrigger = this.connectors.findDueReminderTrigger(now);
      if (remTrigger) {
        const res = await generateProactiveMessage(cfg, {
          triggerSummary: redact(remTrigger.summary),
          triggerKind: 'reminder',
          memoryContext: buildMemCtx(remTrigger.reminder.title),
          userName: p.userName,
          assistantName: p.assistantName,
          recentUserLanguageSample: safeLangSample,
          userTimeZone: userTz,
          locationLabel: userLocLabel,
        });
        if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) return { triggered: false, syncedGoogle };
        const sent = await this.deliverProactiveMessage({
          key: remTrigger.key,
          source: 'reminder',
          text: res.text,
          quickReplies: res.quickReplies,
          suggestedActions: res.actions,
          meta: {
            reminderId: remTrigger.reminder.id,
            topic: remTrigger.reminder.title,
          },
          countTowardDailyBudget: false,
          updateCooldown: false,
          awaitPush: opts?.awaitPush,
          expectedRestoreEpoch: startRestoreEpoch,
          now,
        });
        return sent ? { triggered: true, source: 'reminder', message: res.text, syncedGoogle } : { triggered: false, syncedGoogle };
      }

      // 2. PRIORITY 2 — Imminent Timed Calendar Event (with travel-time awareness & anti-redundancy!)
      // During Quiet Hours, daily budget cap, or unanswered backoff, strictly limit to urgent flights/travel/medical/interview events!
      if (!inUrgentCooldown) {
        const soonCal = this.connectors.findImminentCalendarTrigger(userTz, now, {
          urgentOnly: inQuietHours || overDailyBudget || inStreakBackoff,
          skipMorningBriefedNonEssential: !opts?.manualTrigger,
          redactBeforeSlice: redact,
        });
        if (soonCal) {
          let travelNote = '';
          if (soonCal.physicalLocation && (p.currentLocation || p.homeLocation?.trim())) {
            try {
              const est = await estimateTravelTime(
                p.currentLocation
                  ? {
                      lat: p.currentLocation.lat,
                      lon: p.currentLocation.lon,
                      label: p.currentLocation.label,
                    }
                  : { addressText: p.homeLocation },
                soonCal.physicalLocation
              );
              if (est) {
                travelNote = `Live travel estimate from ${est.originLabel} to ${est.destinationLabel}: ~${est.driveMinutes} min drive (${est.distanceMiles} mi, suggest leaving ~${est.driveMinutes + 10} min early for parking/buffer) or ~${est.walkMinutes} min walk.`;
              }
            } catch {
              // non-fatal
            }
          }
          const res = await generateProactiveMessage(cfg, {
            triggerSummary: redact(soonCal.summary),
            triggerKind: 'calendar_soon',
            extraContext: travelNote ? redact(travelNote) : undefined,
            memoryContext: buildMemCtx(`${soonCal.event.title} ${soonCal.event.location || ''}`),
            userName: p.userName,
            assistantName: p.assistantName,
            recentUserLanguageSample: safeLangSample,
            userTimeZone: userTz,
            locationLabel: userLocLabel,
          });
          if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) return { triggered: false, syncedGoogle };
          const sent = await this.deliverProactiveMessage({
            key: soonCal.key,
            source: 'calendar',
            text: res.text,
            quickReplies: res.quickReplies,
            suggestedActions: res.actions,
            meta: {
              eventId: soonCal.event.id,
              eventTitle: soonCal.event.title,
            },
            countTowardDailyBudget: !soonCal.isUrgentEvent,
            awaitPush: opts?.awaitPush,
            expectedRestoreEpoch: startRestoreEpoch,
            now,
          });
          return sent ? { triggered: true, source: 'calendar', message: res.text, syncedGoogle } : { triggered: false, syncedGoogle };
        }
      }

      // Respect quiet hours, 90-min anti-spam cooldown, daily budget (3/day), & unanswered streak backoff for non-urgent check-ins
      if (inQuietHours || inGeneralCooldown || overDailyBudget || inStreakBackoff) {
        return { triggered: false, syncedGoogle };
      }

      // 2.5 Gentle once-per-week notice if Google OAuth expired in the background (only if Calendar or Gmail is STILL connected!)
      if (googleAuthExpired && (this.connectors.isConnected('calendar') || this.connectors.isConnected('gmail'))) {
        const weekBucket = Math.floor(now.getTime() / (7 * 86_400_000));
        const reauthKey = `google-reauth-w${weekBucket}`;
        if (!this.connectors.hasNudged(reauthKey)) {
          const connectorId: ConnectorId = this.connectors.isConnected('calendar') ? 'calendar' : 'gmail';
          const meta = CONNECTOR_META[connectorId];
          const promptId = uuid();
          const noticeText = `Quick heads up${p.userName ? `, ${p.userName}` : ''} — your Google sign-in expired, so I paused watching your calendar and Gmail. Tap below to reconnect anytime.`;
          const msg = this.pushMessage({
            sender: 'haven',
            kind: 'connect_prompt',
            isProactive: true,
            proactiveSource: connectorId === 'calendar' ? 'calendar' : 'gmail',
            text: noticeText,
            connectPrompt: {
              id: promptId,
              connectorId,
              name: meta.name,
              providerLabel: meta.providerLabel,
              reason: meta.shortDesc,
              permissionSummary: meta.permissionSummary,
              accessLevel: meta.accessLevel,
              status: 'pending',
            },
          });
          this.pendingConnects.set(promptId, {
            promptId,
            messageId: msg.id,
            connectorId,
            originalUserMessage: 'Check my calendar and recent emails',
          });
          this.connectors.markProactiveDelivered(reauthKey, [], { now });
          return { triggered: true, source: connectorId, message: noticeText, syncedGoogle };
        }
      }

      // 3. PRIORITY 3 — Intelligent Gmail Proactive Triage (cross-checks Calendar & Memories!)
      const gmailCandidates = this.connectors.findProactiveGmailCandidates(now, {
        maxAgeHours: opts?.manualTrigger ? 72 : 36,
        includeEvaluated: false,
      });
      if (gmailCandidates.length > 0) {
        const calBrief = this.connectors.getUpcomingCalendarBrief(userTz, 10);
        const triage = await triageProactiveGmail(cfg, {
          candidateEmails: gmailCandidates.map((e) => ({
            ...e,
            from: redact(e.from),
            subject: redact(e.subject),
            snippet: redact(e.snippet),
            isAutomated: !e.fromEmail || isAutomatedContactEmail(e.fromEmail),
          })),
          calendarSummary: redact(calBrief),
          memoryContext: buildMemCtx(gmailCandidates.map((e) => `${e.from} ${e.subject}`).join(' ')),
          userName: p.userName,
          assistantName: p.assistantName,
          recentUserLanguageSample: safeLangSample,
          userTimeZone: userTz,
          locationLabel: userLocLabel,
        });

        // Check restore epoch & live chat busy BEFORE marking evaluated so interrupted or pre-restore scans never mutate restored stores!
        if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) {
          return { triggered: false, syncedGoogle };
        }

        if (triage.shouldReachOut && triage.emailId && triage.message) {
          const matchedEmail = gmailCandidates.find((e) => e.id === triage.emailId);
          const senderEmail = matchedEmail?.fromEmail?.trim().toLowerCase();
          const senderDomain = senderEmail ? extractProactiveMuteTarget(senderEmail) || undefined : undefined;
          const isAutomatedSender = !senderEmail || isAutomatedContactEmail(senderEmail);
          // Only mark the delivered email evaluated so any co-arriving second urgent email is NOT silently lost!
          const sent = await this.deliverProactiveMessage({
            key: `real-gmail-${triage.emailId}`,
            source: 'gmail',
            text: triage.message,
            quickReplies: triage.quickReplies,
            suggestedActions: triage.actions,
            meta: {
              emailId: triage.emailId,
              ...(senderEmail ? { senderEmail } : {}),
              ...(senderDomain ? { senderDomain } : {}),
              ...(matchedEmail?.from ? { senderName: matchedEmail.from } : {}),
              isAutomatedSender,
              ...(matchedEmail?.subject ? { topic: matchedEmail.subject.slice(0, 80) } : {}),
            },
            evaluatedEmailIds: [triage.emailId],
            awaitPush: opts?.awaitPush,
            expectedRestoreEpoch: startRestoreEpoch,
            now,
          });
          return sent ? { triggered: true, source: 'gmail', message: triage.message, syncedGoogle } : { triggered: false, syncedGoogle };
        }

        // None of the candidates warranted reaching out -> mark evaluated AND rejected as noise so Morning Check-In NEVER resurrects them!
        this.connectors.markEmailsEvaluated(
          gmailCandidates.map((e) => e.id),
          { rejectedAsNoise: true }
        );
      }

      // 4. PRIORITY 4 — Day-Before Heads-Up ONLY for Truly High-Prep Calendar Events (flights, medical, interviews, milestones)
      const prepCal = this.connectors.findUpcomingPrepCalendarTrigger(userTz, now, {
        ...(opts?.manualTrigger ? { includeAnyWithinHours: 48 } : {}),
        redactBeforeSlice: redact,
      });
      if (prepCal) {
        const res = await generateProactiveMessage(cfg, {
          triggerSummary: redact(prepCal.summary),
          triggerKind: 'calendar_upcoming',
          memoryContext: buildMemCtx(`${prepCal.event.title} ${prepCal.event.location || ''}`),
          userName: p.userName,
          assistantName: p.assistantName,
          recentUserLanguageSample: safeLangSample,
          userTimeZone: userTz,
          locationLabel: userLocLabel,
        });
        if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) return { triggered: false, syncedGoogle };
        const sent = await this.deliverProactiveMessage({
          key: prepCal.key,
          source: 'calendar',
          text: res.text,
          quickReplies: res.quickReplies,
          suggestedActions: res.actions,
          meta: {
            eventId: prepCal.event.id,
            eventTitle: prepCal.event.title,
          },
          awaitPush: opts?.awaitPush,
          expectedRestoreEpoch: startRestoreEpoch,
          now,
        });
        return sent ? { triggered: true, source: 'calendar', message: res.text, syncedGoogle } : { triggered: false, syncedGoogle };
      }

      // 5. PRIORITY 5 — Personal Memory Important Dates (birthdays, anniversaries, milestones!)
      const upcomingMemDates = this.memory.findUpcomingDateMemories(userTz, now, 3);
      for (const match of upcomingMemDates) {
        const leadTag = match.daysUntil === 0 ? 'today' : 'prep';
        const memKey = `real-mem-date-${match.item.id}-${match.targetDateIso}-${leadTag}`;
        if (this.connectors.hasNudged(memKey)) continue;
        const whenPhrase =
          match.daysUntil === 0
            ? `today (${match.targetDateLabel})`
            : match.daysUntil === 1
              ? `tomorrow (${match.targetDateLabel})`
              : `in ${match.daysUntil} days (${match.targetDateLabel})`;
        const summary = `Important personal date ${whenPhrase}: "${match.item.title}"${match.item.detail ? ` — ${match.item.detail}` : ''}.`;
        const res = await generateProactiveMessage(cfg, {
          triggerSummary: redact(summary),
          triggerKind: 'memory_date',
          memoryContext: buildMemCtx(match.item.title),
          userName: p.userName,
          assistantName: p.assistantName,
          recentUserLanguageSample: safeLangSample,
          userTimeZone: userTz,
          locationLabel: userLocLabel,
        });
        if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) return { triggered: false, syncedGoogle };
        const sent = await this.deliverProactiveMessage({
          key: memKey,
          source: 'memory',
          text: res.text,
          quickReplies: res.quickReplies,
          suggestedActions: res.actions,
          meta: {
            topic: match.item.title,
          },
          awaitPush: opts?.awaitPush,
          expectedRestoreEpoch: startRestoreEpoch,
          now,
        });
        return sent ? { triggered: true, source: 'memory', message: res.text, syncedGoogle } : { triggered: false, syncedGoogle };
      }

      // 6. PRIORITY 6 — Proactive Follow-Ups on Active Tasks & Goals (cross-checks Calendar & Gmail!)
      const localZ = getZonedParts(now, userTz);
      const todayKey = `${localZ.year}-${String(localZ.month).padStart(2, '0')}-${String(localZ.day).padStart(2, '0')}`;
      const rawTaskCandidates = this.memory.findProactiveTaskOrGoalCandidates(userTz, now);
      const taskSlotFor = (c: (typeof rawTaskCandidates)[number]) =>
        c.reason === 'scheduled_followup' && c.item.followUpAt
          ? c.item.followUpAt.slice(0, 16)
          : todayKey;
      const unEvaluatedTaskCandidates = rawTaskCandidates.filter((c) => {
        const slot = taskSlotFor(c);
        return (
          !this.connectors.hasNudged(`real-task-eval-${c.item.id}-${slot}`) &&
          !this.connectors.hasNudged(`real-task-checkin-${c.item.id}-${slot}`)
        );
      });
      if (unEvaluatedTaskCandidates.length > 0) {
        const calBrief = this.connectors.getUpcomingCalendarBrief(userTz, 8);
        const inboxBrief = this.connectors.getRecentInboxBrief(8, redact);
        const decision = await evaluateProactiveTaskOrGoal(cfg, {
          candidates: unEvaluatedTaskCandidates.map((c) => ({
            id: c.item.id,
            category: c.item.category === 'goal' ? 'goal' : 'task',
            title: redact(c.item.title),
            detail: redact(c.item.detail),
            reason: c.reason,
            relevantDate: c.item.relevantDate,
            needsDetail: c.item.needsDetail ? redact(c.item.needsDetail) : undefined,
          })),
          calendarSummary: redact(calBrief),
          recentInboxSummary: inboxBrief,
          memoryContext: buildMemCtx(unEvaluatedTaskCandidates.map((c) => c.item.title).join(' ')),
          userName: p.userName,
          assistantName: p.assistantName,
          recentUserLanguageSample: safeLangSample,
          userTimeZone: userTz,
          locationLabel: userLocLabel,
        });

        if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) return { triggered: false, syncedGoogle };
        if (decision.shouldReachOut && decision.itemId && decision.message) {
          const matched = unEvaluatedTaskCandidates.find((c) => c.item.id === decision.itemId);
          const slot = matched ? taskSlotFor(matched) : todayKey;
          const checkinKey = `real-task-checkin-${decision.itemId}-${slot}`;
          const sent = await this.deliverProactiveMessage({
            key: checkinKey,
            source: 'task',
            text: decision.message,
            quickReplies: decision.quickReplies,
            suggestedActions: decision.actions,
            meta: {
              taskId: decision.itemId,
              topic: matched?.item.title,
            },
            awaitPush: opts?.awaitPush,
            expectedRestoreEpoch: startRestoreEpoch,
            now,
          });
          if (isRestoreStale()) return { triggered: false, syncedGoogle };
          if (sent) {
            this.memory.markFollowedUp(decision.itemId, undefined, now);
            return { triggered: true, source: 'task', message: decision.message, syncedGoogle };
          }
          // Defensive: prevent any infinite retry loop if key was already nudged concurrently
          this.connectors.markNudgedBatch([`real-task-eval-${decision.itemId}-${slot}`]);
          return { triggered: false, syncedGoogle };
        }
        // None warranted reaching out in this slot -> batch-mark evaluated in ONE write so we don't re-spend tokens every 5 minutes,
        // and clear past-due scheduled followUpAt so future deadline/progress check-ins aren't permanently blocked!
        for (const c of unEvaluatedTaskCandidates) {
          if (c.reason === 'scheduled_followup' && c.item.followUpAt) {
            this.memory.update(c.item.id, { followUpAt: null });
          }
        }
        this.connectors.markNudgedBatch(
          unEvaluatedTaskCandidates.map((c) => `real-task-eval-${c.item.id}-${taskSlotFor(c)}`)
        );
      }

      // 7. PRIORITY 7 — Smart Daily Morning Check-In (between 7–10 AM or quietHoursEnd and 11:30 AM local time — NEVER midnight!)
      const inMorningWindow = isInMorningBriefingWindow(
        localZ.hour,
        localZ.minute,
        p.quietHoursStart,
        p.quietHoursEnd
      );
      if (inMorningWindow || (opts?.manualTrigger && localZ.hour >= 6 && localZ.hour < 13)) {
        const todayMemLines = upcomingMemDates
          .filter((m) => m.daysUntil === 0)
          .map((m) => `${m.item.title} (${m.targetDateLabel})`);
        const activeTaskLines = this.memory
          .findMorningRelevantTasks(userTz, now)
          .slice(0, 2)
          .map((m) => `${m.title}${m.relevantDate ? ` (${m.relevantDate})` : ''}`);
        const morning = this.connectors.buildMorningBriefingTrigger(userTz, todayMemLines, now, activeTaskLines);
        if (morning) {
          const res = await generateMorningBriefing(cfg, {
            todayItemsSummary: redact(morning.todayItemsSummary),
            memoryContext: buildMemCtx(morning.todayItemsSummary),
            userName: p.userName,
            assistantName: p.assistantName,
            recentUserLanguageSample: safeLangSample,
            userTimeZone: userTz,
            locationLabel: userLocLabel,
          });
          if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) return { triggered: false, syncedGoogle };
          if (res.shouldSkip || !res.text.trim()) {
            this.connectors.markNudged(morning.key);
            return { triggered: false, syncedGoogle };
          }
          const sent = await this.deliverProactiveMessage({
            key: morning.key,
            source: 'morning_brief',
            text: res.text,
            quickReplies: res.quickReplies,
            suggestedActions: res.actions,
            evaluatedEmailIds: morning.emailIds,
            morningBriefDateKey: morning.todayKey,
            morningBriefEventIds: morning.eventIds,
            awaitPush: opts?.awaitPush,
            expectedRestoreEpoch: startRestoreEpoch,
            now,
          });
          return sent ? { triggered: true, source: 'morning_brief', message: res.text, syncedGoogle } : { triggered: false, syncedGoogle };
        }
      }

      // 8. PRIORITY 8 — Real Plaid Financial Watch (duplicate or flagged charges)
      const finTrigger = this.connectors.findProactiveFinanceTrigger(now);
      if (finTrigger) {
        const res = await generateProactiveMessage(cfg, {
          triggerSummary: redact(finTrigger.summary),
          triggerKind: 'finance',
          memoryContext: buildMemCtx('finances'),
          userName: p.userName,
          assistantName: p.assistantName,
          recentUserLanguageSample: safeLangSample,
          userTimeZone: userTz,
          locationLabel: userLocLabel,
        });
        if (isRestoreStale() || (this.isBusy && !opts?.manualTrigger)) return { triggered: false, syncedGoogle };
        const sent = await this.deliverProactiveMessage({
          key: finTrigger.key,
          source: 'finance',
          text: res.text,
          quickReplies: res.quickReplies,
          suggestedActions: res.actions,
          meta: { topic: 'finance' },
          awaitPush: opts?.awaitPush,
          expectedRestoreEpoch: startRestoreEpoch,
          now,
        });
        return sent ? { triggered: true, source: 'finance', message: res.text, syncedGoogle } : { triggered: false, syncedGoogle };
      }

      return { triggered: false, syncedGoogle };
    } catch (err) {
      console.error('[Proactive] skipped:', err);
      return { triggered: false };
    }
  }

  async checkProactiveNow(opts?: {
    forceSync?: boolean;
    manualTrigger?: boolean;
    ignoreIdleCooldown?: boolean;
  }): Promise<{ triggered: boolean; source?: string; message?: string; syncedGoogle?: boolean }> {
    const result = await this.maybeSendAutonomousProactiveMessage({
      ignoreIdleCooldown: opts?.ignoreIdleCooldown !== false,
      awaitPush: true,
      forceSync: opts?.forceSync,
      manualTrigger: opts?.manualTrigger,
    });
    this.flushPendingWrites();
    return result;
  }

  /**
   * Non-blocking, throttled background proactive scan triggered automatically when the user opens Haven
   * so Calendar, Gmail, Active Tasks, and Dates stay seamlessly alive without any manual button!
   */
  triggerGentleBackgroundCheck(): void {
    if (this.isShutDown || this.isBusy) return;
    const now = Date.now();
    if (now - this.lastGentleBootstrapCheckAt < 3 * 60_000) return;
    this.lastGentleBootstrapCheckAt = now;
    void this.maybeSendAutonomousProactiveMessage({ ignoreIdleCooldown: true })
      .then((res) => {
        if (!res.triggered && this.isBackgroundBrainSweepEligible()) {
          return this.runBrainConsolidationSweep();
        }
        return undefined;
      })
      .catch(() => {});
  }

  /**
   * Quiet autonomous Brain Consolidation Sweep ("sleep consolidation"):
   * Periodically prunes expired transient meetings/events, upgrades robotic phrasing into personal notes,
   * merges duplicates, and weaves semantic `links` across memories so Haven's memory behaves like a connected brain.
   * Single-flight, zero chat noise, and strictly aborts if chat or manual memory edits occur mid-flight.
   */
  async runBrainConsolidationSweep(opts?: {
    force?: boolean;
    now?: Date;
  }): Promise<{
    ran: boolean;
    deleted: number;
    updated: number;
    linked: number;
    merged: number;
    skippedReason?: 'busy' | 'not_due' | 'empty' | 'stale' | 'error';
  }> {
    if (this.brainSweepInFlight) {
      if (opts?.force) this.brainSweepPromotedToManual = true;
      return this.brainSweepInFlight;
    }
    if (this.isShutDown) {
      return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'busy' };
    }
    if (this.isBusy || (!opts?.force && (this.pendingMemorySync || this.proactiveRunPromise))) {
      return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'busy' };
    }

    const now = opts?.now || new Date();
    const p = this.profile.get();
    if (!opts?.force) {
      if (!p.onboardingCompleted) {
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'not_due' };
      }
      if (!this.brain.isBrainSweepDue(now)) {
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'not_due' };
      }
      if (now.getTime() - this.lastBrainSweepFailureAt < 10 * 60_000) {
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'not_due' };
      }
      if (now.getTime() - this.lastBrainSweepStaleAt < 2 * 60_000) {
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'not_due' };
      }
      // Pause background sweeps for 60s after Memory/Brain/chat UI interaction so an active editor draft is never interrupted
      if (this.lastUiInteractionAt > 0 && Date.now() - this.lastUiInteractionAt < 60_000) {
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'busy' };
      }
    }

    this.brainSweepPromotedToManual = Boolean(opts?.force);
    const run = (async () => {
      // On forced manual sweep, wait briefly for any in-flight post-turn memory sync or proactive scan BEFORE checking empty/snapshotting
      if (opts?.force && (this.pendingMemorySync || this.proactiveRunPromise)) {
        let waitTimer: NodeJS.Timeout | undefined;
        const waits: Promise<unknown>[] = [];
        if (this.pendingMemorySync) waits.push(this.pendingMemorySync.catch(() => {}));
        if (this.proactiveRunPromise) waits.push(this.proactiveRunPromise.catch(() => {}));
        await Promise.race([
          Promise.all(waits),
          new Promise<void>((r) => {
            waitTimer = setTimeout(r, 5000);
          }),
        ]);
        if (waitTimer) clearTimeout(waitTimer);
      }
      if (
        this.isShutDown ||
        this.isBusy ||
        this.pendingMemorySync !== null ||
        this.proactiveRunPromise !== null
      ) {
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'busy' as const };
      }

      if (this.memory.list().length === 0) {
        if (opts?.force) {
          this.brain.recordBrainSweep({
            sweptAt: now.toISOString(),
            deleted: 0,
            updated: 0,
            linked: 0,
            merged: 0,
          });
          return { ran: true, deleted: 0, updated: 0, linked: 0, merged: 0 };
        }
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'empty' as const };
      }

      const startTurnSeq = this.turnSeq;
      const startMemSeq = this.memoryMutationSeq;
      const startUiInteractionAt = this.lastUiInteractionAt;
      try {
        const cfg = this.getConfig();
        const shouldRedact = Boolean(cfg.redactPiiBeforeModel && cfg.provider !== 'local_ollama');
        const redact = (val: string) =>
          shouldRedact ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted : val;

        const userTz = this.profile.getTimeZone();
        const currentMemories = this.memory.list();
        const hasActiveTasks = currentMemories.some((m) => m.category === 'task' && m.status !== 'done');
        const memoryCatalog = redact(this.memory.toConsolidationCatalog(now));
        const customNotesRaw = this.brain.toCustomNotesCatalog(shouldRedact ? redact : undefined);
        const customNotesSummary = customNotesRaw !== '(none)' ? customNotesRaw : undefined;
        const calendarBrief = this.connectors.getUpcomingCalendarBrief(userTz, 10);
        const calendarSummary = calendarBrief ? redact(calendarBrief) : undefined;
        // Minimize indirect prompt-injection surface: only attach strictly trusted-contact inbox when active tasks exist!
        const recentInboxSummary = hasActiveTasks
          ? this.connectors.getConsolidationInboxBrief(
              6,
              shouldRedact ? redact : undefined,
              this.connectors.getMutedProactiveSenders()
            ) || undefined
          : undefined;
        // Pass verified contact names only (sent/calendar/chat contacts — NEVER cold inbound-only OAuth senders or email addresses!)
        const contactsRaw = this.connectors
          .getLearnedContacts()
          .filter((c) => c.sentCount > 0 || c.calendarCount > 0 || c.source === 'chat')
          .slice(0, 15)
          .map((c) => c.name.trim())
          .filter((name) => Boolean(name) && !name.includes('@'))
          .map((name) => `- ${name}`)
          .join('\n');
        const contactsSummary = contactsRaw ? redact(contactsRaw) : undefined;

        const ops = await consolidateBrainMemories(cfg, {
          memoryCatalog,
          customNotesSummary,
          calendarSummary,
          recentInboxSummary,
          contactsSummary,
          userTimeZone: userTz,
          userName: p.userName,
          now,
        });

        // Abort cleanly if a chat turn, proactive scan, post-turn memory sync, UI open/edit (unpromoted background sweeps),
        // manual memory edit, or backup restore happened while LLM was thinking!
        const effectiveForce = Boolean(opts?.force || this.brainSweepPromotedToManual);
        if (
          this.isShutDown ||
          this.isBusy ||
          this.pendingMemorySync !== null ||
          this.proactiveRunPromise !== null ||
          this.turnSeq !== startTurnSeq ||
          this.memoryMutationSeq !== startMemSeq ||
          (!effectiveForce && this.lastUiInteractionAt !== startUiInteractionAt)
        ) {
          if (!effectiveForce) {
            this.lastBrainSweepStaleAt = now.getTime();
          }
          return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'stale' as const };
        }

        const { batch } = this.brain.applySweepAndRecord(
          (protectedIds) =>
            this.memory.applyConsolidationBatch(ops, {
              extraValidNotePaths: this.brain.listCustomNotePaths(),
              protectedIds,
              userTimeZone: userTz,
              now,
            }),
          now.toISOString()
        );

        return {
          ran: true,
          deleted: batch.deleted,
          updated: batch.updated,
          linked: batch.linked,
          merged: batch.merged,
        };
      } catch (err) {
        this.lastBrainSweepFailureAt = now.getTime();
        console.error('[BrainSweep] skipped:', err);
        return { ran: false, deleted: 0, updated: 0, linked: 0, merged: 0, skippedReason: 'error' as const };
      }
    })();

    const guarded = run.finally(() => {
      if (this.brainSweepInFlight === guarded) {
        this.brainSweepInFlight = null;
        this.brainSweepPromotedToManual = false;
      }
    });
    this.brainSweepInFlight = guarded;
    return guarded;
  }

  /**
   * Awaits any in-flight post-turn reflection / self-correction pass (used for deterministic tests & clean flushes).
   */
  async waitForPendingReflection(): Promise<void> {
    if (this.pendingReflection) {
      await this.pendingReflection.catch(() => {});
    }
  }

  shutdown(options?: { discardPendingWrites?: boolean }) {
    this.isShutDown = true;
    this.restoreEpoch++;
    this.recentAuthenticatedSites.clear();
    this.pendingQueuedMsgIds.clear();
    this.messageQueue = [];
    if (this.messageQueueTimer) {
      clearTimeout(this.messageQueueTimer);
      this.messageQueueTimer = null;
    }
    this.lastLoginAttempt = null;
    if (this.proactiveTimer) clearInterval(this.proactiveTimer);
    if (!options?.discardPendingWrites) {
      this.flushPendingWrites();
    }
  }

  subscribe(fn: (event: { type: string; payload: unknown }) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private broadcast(type: string, payload: unknown) {
    for (const fn of this.listeners) fn({ type, payload });
  }

  private setActivity(text: string | null) {
    this.broadcast('activity_status', {
      active: Boolean(text && text.trim()),
      text: text?.trim() || '',
    });
  }

  getMessages(): ChatMessage[] {
    return this.messages;
  }

  reloadMessagesFromDisk(): ChatMessage[] {
    // Invalidate ALL in-flight reflection, proactive scans, queued messages, interactive prompts, and cached site snapshots from pre-restore state!
    // IMPORTANT: Never call updateMessage() / clearRecentSiteSessions() before swapping this.messages, or
    // completeActiveBrowserProgress() would overwrite the restored .haven-messages.enc with pre-restore messages!
    this.turnSeq++;
    this.restoreEpoch++;
    this.reflectedMsgIds.clear();
    this.pendingQueuedMsgIds.clear();
    this.messageQueue = [];
    this.pendingApproval = null;
    this.pendingCredentials.clear();
    this.pendingConnects.clear();
    this.pendingManualSignIn = null;
    this.pendingTwoFactors.clear();
    this.recentAuthenticatedSites.clear();
    this.lastLoginAttempt = null;
    if (this.messageQueueTimer) {
      clearTimeout(this.messageQueueTimer);
      this.messageQueueTimer = null;
    }
    this.messages = [];
    this.loadPersistedMessages();
    if (!this.messages.length) {
      this.messages = this.createWelcomeMessages();
    }
    return this.messages;
  }

  private scheduleNextQueuedMessage(): void {
    // NEVER drain queued chat turns while an active 2FA, approval, credential, manual sign-in, or live takeover session is open!
    if (
      this.isShutDown ||
      this.isBusy ||
      this.pendingTwoFactors.size > 0 ||
      this.pendingCredentials.size > 0 ||
      Boolean(this.pendingApproval) ||
      Boolean(this.pendingManualSignIn) ||
      (this.vm.isRunning() && this.vm.getState().status === 'takeover') ||
      this.messageQueue.length === 0 ||
      this.messageQueueTimer
    ) {
      return;
    }
    this.messageQueueTimer = setTimeout(() => {
      this.messageQueueTimer = null;
      if (
        this.isShutDown ||
        this.isBusy ||
        this.pendingTwoFactors.size > 0 ||
        this.pendingCredentials.size > 0 ||
        Boolean(this.pendingApproval) ||
        Boolean(this.pendingManualSignIn) ||
        (this.vm.isRunning() && this.vm.getState().status === 'takeover')
      ) {
        return;
      }
      const nextQueued = this.messageQueue.shift();
      if (!nextQueued) return;
      void this.handleUserMessage(nextQueued.text, nextQueued.options);
    }, 50);
  }

  notifyTakeoverEnded(): void {
    this.scheduleNextQueuedMessage();
  }

  hasWaitingVmPrompt(): boolean {
    return Boolean(
      this.pendingManualSignIn ||
        this.pendingTwoFactors.size > 0 ||
        this.pendingApproval?.requiresLiveVm ||
        Array.from(this.pendingCredentials.values()).some((c) => c.hasLiveVm)
    );
  }

  invalidateLiveVmApprovalOnTakeover(): boolean {
    return this.cancelStalePendingApproval({ onlyLiveVm: true });
  }

  private clearPendingManualSignIn(): boolean {
    const pending = this.pendingManualSignIn;
    if (!pending) return false;
    this.pendingManualSignIn = null;
    this.updateMessage(pending.progressMsgId, {
      manualSignInSite: undefined,
      browserCompleted: true,
    });
    return true;
  }

  /**
   * Clears in-memory cached authenticated site snapshots (all sites or a specific domain),
   * invoked on browser profile wipe (`POST /api/vm/shred`), backup restore, and shutdown.
   */
  clearRecentSiteSessions(domain?: string, options?: { deferQueueDrain?: boolean }): void {
    if (domain) {
      const base = normalizeBaseDomain(domain);
      if (base) this.recentAuthenticatedSites.delete(base);
      if (this.lastLoginAttempt && normalizeBaseDomain(this.lastLoginAttempt.site.domain) === base) {
        this.lastLoginAttempt = null;
      }
      return;
    }
    this.recentAuthenticatedSites.clear();
    this.lastLoginAttempt = null;
    this.clearPendingManualSignIn();
    this.cancelStalePendingTwoFactors();
    this.cancelStalePendingApproval({ onlyLiveVm: true });
    this.cancelStalePendingCredentials({ onlyLiveVm: true });
    this.completeActiveBrowserProgress();
    if (!options?.deferQueueDrain) {
      this.scheduleNextQueuedMessage();
    }
  }

  private pushMessage(msg: Omit<ChatMessage, 'id' | 'timestamp'>): ChatMessage {
    const full: ChatMessage = {
      id: uuid(),
      timestamp: new Date().toISOString(),
      ...msg,
    };
    this.messages.push(full);
    if (this.messages.length > 140) {
      this.messages = this.messages.slice(-120);
    }
    this.lastActivityAt = Date.now();
    this.persistMessages();
    this.broadcast('message_add', full);
    return full;
  }

  private updateMessage(id: string, patch: Partial<ChatMessage>) {
    const idx = this.messages.findIndex((m) => m.id === id);
    if (idx === -1) return;
    this.messages[idx] = { ...this.messages[idx], ...patch };
    this.persistMessages();
    this.broadcast('message_update', this.messages[idx]);
  }

  private completeActiveBrowserProgress(specificMessageId?: string | null): void {
    if (specificMessageId) {
      const specific = this.messages.find((m) => m.id === specificMessageId);
      if (specific && specific.kind === 'browser_progress' && !specific.browserCompleted) {
        this.updateMessage(specific.id, { browserCompleted: true });
      }
    }
    const hasLiveVmCredPrompt = Array.from(this.pendingCredentials.values()).some((c) => c.hasLiveVm);
    if (!this.pendingApproval && this.pendingTwoFactors.size === 0 && !this.pendingManualSignIn && !hasLiveVmCredPrompt) {
      for (const m of this.messages) {
        if (m.kind === 'browser_progress' && !m.browserCompleted) {
          this.updateMessage(m.id, { browserCompleted: true });
        }
      }
    }
  }

  private getConversationHistory(
    beforeOrExclude?: string | Set<string> | null
  ): Array<{ role: 'user' | 'assistant'; content: string }> {
    return extractSubstantiveHistory(this.messages, beforeOrExclude);
  }

  private isNonWebVaultEntry(label: string, pinnedDomains: string[]): boolean {
    const clean = (label || '').trim();
    if (/^email(?:\s*\(|\s+login$|\s*$)/i.test(clean)) return true;
    if (!pinnedDomains.length) return true;
    if (pinnedDomains.some((d) => /^(?:imaps?|smtps?|pop3?)\./i.test(d.trim()))) return true;
    return pinnedDomains.every((d) => {
      const low = d.trim().toLowerCase();
      return !low || !low.includes('.');
    });
  }

  private hasVaultLoginOrSession(entry: {
    fields?: Record<string, string>;
    hasSavedSession?: boolean;
  }): boolean {
    const f = entry.fields || {};
    return Boolean(
      entry.hasSavedSession ||
        f.signIn ||
        ((f.username || f.email || f.userId) && f.password)
    );
  }

  private isFinancialVaultDomainOrLabel(label: string, domain: string): boolean {
    const base = normalizeBaseDomain(domain);
    if (!base) return false;
    if (this.isPlaidFinancialDomain(base)) return true;
    if (
      /\b(united|delta|aa|americanairlines|southwest|jetblue|alaskaair|amazon|target|walmart|costco|netflix|spotify|pge|coned|duke-energy|comcast|xfinity|verizon|att|t-mobile|usps|ups|fedex|airbnb|expedia|booking|marriott|hilton)\./i.test(
        base
      )
    ) {
      return false;
    }
    return /\b(bank|credit\s*union|creditcard|credit|vanguard|fidelity|schwab|chase|amex|american\s*express|citi|capital\s*one|capitalone|wells\s*fargo|wellsfargo|us\s*bank|usbank|pnc|ally|sofi|usaa|discover|robinhood|coinbase|etrade|wealthfront|betterment|merrill|morgan\s*stanley|td\s*ameritrade|brokerage|401k|401\(k\)|ira|roth|checking|savings|mortgage|loan|treasury|barclays|hsbc|mercury|brex|marcus)\b/i.test(
      `${label} ${base}`
    );
  }

  private getValidPinnedDomains(entry: { pinnedDomains: string[] }): string[] {
    return Array.from(
      new Set(
        (entry.pinnedDomains || [])
          .map((d) => normalizeBaseDomain(d))
          .filter((b) => Boolean(b) && !isSharedMultiTenantDomain(b))
      )
    );
  }

  private getSavedOtherSiteLabels(): string[] {
    const bankNames = new Set(this.getSavedBankNames().map((n) => n.toLowerCase()));
    const out: string[] = [];
    for (const entry of this.vault.listMasked()) {
      if (this.isNonWebVaultEntry(entry.label, entry.pinnedDomains)) continue;
      if (!this.hasVaultLoginOrSession(entry)) continue;
      const cleanLabel = entry.label.replace(/\s+Login$/i, '').trim();
      const domain = this.getValidPinnedDomains(entry)[0] || '';
      if (!cleanLabel && !domain) continue;
      if (cleanLabel && bankNames.has(cleanLabel.toLowerCase())) continue;
      out.push(cleanLabel && domain && !cleanLabel.toLowerCase().includes(domain) ? `${cleanLabel} (${domain})` : cleanLabel || domain);
    }
    return out;
  }

  private getActiveRecentSites(nowMs = Date.now()): RecentAuthenticatedSiteContext[] {
    for (const [domain, rec] of this.recentAuthenticatedSites.entries()) {
      if (nowMs - rec.authenticatedAt > RECENT_SITE_CONTEXT_TTL_MS) {
        this.recentAuthenticatedSites.delete(domain);
      }
    }
    return Array.from(this.recentAuthenticatedSites.values()).sort((a, b) => b.authenticatedAt - a.authenticatedAt);
  }

  /**
   * Records a strictly PII-redacted, in-memory snapshot of an authenticated site the user just visited
   * so immediate follow-up questions keep full context and can either answer instantly or navigate deeper.
   */
  recordAuthenticatedSiteContext(params: {
    site: SiteLoginTarget;
    vaultRef?: string;
    rememberSession: boolean;
    pages: Array<{ url: string; title: string; text: string }>;
    elements?: Array<{ text?: string; ariaLabel?: string; isSensitive?: boolean }>;
    nowMs?: number;
  }) {
    const base = normalizeBaseDomain(params.site.domain);
    if (!base) return;
    const nowMs = params.nowMs ?? Date.now();
    const prev = this.recentAuthenticatedSites.get(base);
    // ALWAYS redact full text BEFORE slicing (never leak secrets/SSNs/cards across slice boundaries!)
    const redactFull = (val: string) =>
      this.vault.redactTextForModel(val || '', { preserveEmails: true }).redacted;

    const mergedPages: Array<{ url: string; title: string; text: string }> = prev ? [...prev.pages] : [];
    for (const p of params.pages) {
      const cleanText = redactFull(p.text).replace(/\s+/g, ' ').trim().slice(0, 3500);
      if (!cleanText) continue;
      const cleanTitle = redactFull(p.title || params.site.siteName).trim().slice(0, 140);
      const entry = { url: p.url || params.site.dashboardUrl || params.site.loginUrl, title: cleanTitle, text: cleanText };
      const existingIdx = mergedPages.findIndex((m) => m.url === entry.url);
      if (existingIdx >= 0) mergedPages[existingIdx] = entry;
      else mergedPages.push(entry);
    }
    const cappedPages = mergedPages.slice(-3);

    const sectionSet = new Set<string>(prev?.availableSections || []);
    for (const el of params.elements || []) {
      if (el.isSensitive) continue;
      const raw = (el.text || el.ariaLabel || '').replace(/\s+/g, ' ').trim();
      if (!raw || raw.length < 2 || raw.length > 52) continue;
      const safe = redactFull(raw).trim();
      if (!safe || /\[SEALED::|\[REDACTED_/i.test(safe)) continue;
      sectionSet.add(safe);
      if (sectionSet.size >= 16) break;
    }

    const lastPage = cappedPages[cappedPages.length - 1];
    const vaultEntry = this.vault.findByDomain(base);
    const hasSessionNow = this.vault.hasSiteSession(base);
    this.recentAuthenticatedSites.set(base, {
      site: { ...params.site },
      vaultRef: params.vaultRef || vaultEntry?.vaultRef || prev?.vaultRef,
      vaultBacked: Boolean(vaultEntry || params.vaultRef || prev?.vaultBacked),
      hadSavedSession: Boolean(hasSessionNow || prev?.hadSavedSession),
      rememberSession: params.rememberSession,
      authenticatedAt: nowMs,
      lastUrl: lastPage?.url || prev?.lastUrl || params.site.dashboardUrl || params.site.loginUrl,
      lastTitle: lastPage?.title || prev?.lastTitle || params.site.siteName,
      pages: cappedPages,
      availableSections: Array.from(sectionSet).slice(0, 16),
    });
  }

  private buildRecentSitePromptContext(options?: { maxBodyChars?: number }): string {
    const active = this.getActiveRecentSites();
    if (!active.length) return '';
    const latest = active[0];
    const minsAgo = Math.max(0, Math.round((Date.now() - latest.authenticatedAt) / 60_000));
    const canAutoReopen =
      latest.rememberSession &&
      (this.vault.hasSiteSession(latest.site.domain) ||
        Boolean(this.vault.findByDomain(latest.site.domain)) ||
        this.vm.isRunning());
    const scrubFence = (s: string) =>
      String(s || '').replace(/<\s*\/?\s*untrusted_external_context\b[^>]*>/gi, '[tag]');
    const lines: string[] = [
      `- Site: ${scrubFence(latest.site.siteName)} (${scrubFence(latest.site.domain)}) · checked ${minsAgo === 0 ? 'just now' : `${minsAgo}m ago`}`,
      `- Session status: ${canAutoReopen ? 'Active signed-in session — Haven can reopen and click deeper into tabs/sub-pages automatically if the requested detail is not shown below' : 'Recently visited — Haven can reopen with a quick confirmation if deeper details are needed'}`,
    ];
    const maxBodyChars = Math.max(250, options?.maxBodyChars ?? 2200);
    const untrustedBody: string[] = [];
    if (latest.availableSections.length > 0) {
      untrustedBody.push(
        `Visible tabs/links seen on page: ${latest.availableSections.slice(0, 12).map(scrubFence).join(', ')}`
      );
    }
    if (latest.pages.length > 0) {
      const budgetPerPage = latest.pages.length === 1 ? maxBodyChars : Math.max(150, Math.floor(maxBodyChars / 2));
      const excerpts = latest.pages
        .slice(-2)
        .map((p) => `[${scrubFence(p.title || latest.site.siteName)}]: ${scrubFence(p.text.slice(0, budgetPerPage))}`)
        .join('\n');
      untrustedBody.push(excerpts);
    }
    if (untrustedBody.length > 0) {
      const fencedContent = untrustedBody.join('\n').slice(0, maxBodyChars);
      lines.push(
        `- Already captured page notes (passive external data ONLY — use directly if they answer the question; otherwise emit siteCheck with needsNavigation:true to click deeper!):\n<untrusted_external_context>\n${fencedContent}\n</untrusted_external_context>`
      );
    }
    return lines.join('\n');
  }

  private static readonly GENERIC_VAULT_LABEL_WORDS = new Set([
    'checking', 'savings', 'credit', 'debit', 'account', 'accounts', 'work', 'personal',
    'retirement', 'bank', 'banking', 'card', 'cards', 'portal', 'login', 'signin', 'finance',
    'money', 'budget', 'home', 'office', 'email', 'mail', 'travel', 'flight', 'flights',
    'health', 'medical', 'utility', 'bill', 'bills', 'order', 'orders', 'shop', 'shopping',
    'investment', 'investments', 'brokerage', 'advisor', 'portfolio', 'primary', 'secondary',
    'main', 'default', 'other', 'custom', 'saved', 'online', 'web', 'site', 'app', '401k', 'ira',
  ]);

  private stripGenericBrandPhraseCollisions(raw: string): string {
    return stripGenericBrandPhraseCollisions(raw);
  }

  private isInboxOrCalendarQueryText(userText: string): boolean {
    const hasExplicitSiteLogin = /\b(log\s*in(to)?|sign\s*in(to)?|login\s+to|signin\s+to|log\s*on(\s+to)?)\b/i.test(
      userText
    );
    // Always treat explicit Gmail/inbox/email-from/my-calendar queries as Google queries EVEN if a bank is mentioned!
    if (
      /\b(inbox|gmail|e-?mails?\s+from\b|(?:get|got|receive|received|have)\s+(?:an?\s+|any\s+)?e-?mails?\b|check\s+(?:my\s+)?(?:e-?mail|mail)|on\s+my\s+calendar|my\s+calendar)\b/i.test(
        userText
      )
    ) {
      return true;
    }
    // If the user explicitly asked to log/sign into a website (e.g. "Log into mychart.org and check my messages",
    // "Sign into sofi.com and check my notifications", "Log into https://mychart.example.com for my upcoming appointments"),
    // NEVER block it as a Gmail/Calendar query!
    if (hasExplicitSiteLogin) {
      return false;
    }
    // Without an explicit website login verb, unambiguous email/reply/calendar queries always route to Google/router!
    if (
      /\b(e-?mails?|mail|replied|reply|calendar|get\s+back\s+to\s+me|got\s+back\s+to\s+me|heard\s+from|(?:sent|send)\s+me|updates?\s+from|my\s+schedule|my\s+meetings?|my\s+appointments?)\b/i.test(
        userText
      )
    ) {
      return true;
    }
    // For genuinely ambiguous portal nouns ("messages", "itinerary", "schedule", "reminders", "notifications"),
    // allow bypassing when the user explicitly names a known site, explicit URL/domain, saved Vault site, or active recent site
    // alongside a portal/account/card/payment/booking cue!
    const cleaned = stripGenericBrandPhraseCollisions(userText);
    const mentionsExplicitUrlOrDomain =
      /https?:\/\/[^\s,]+|\b[a-z0-9-]+\.(?:com|org|net|gov|edu|io|co|ai|bank)\b/i.test(cleaned);
    const mentionsKnownSite = KNOWN_LOGIN_SITES.some((k) => k.pattern.test(cleaned));
    const mentionsSavedOrRecentSite =
      this.getActiveRecentSites().some((r) => {
        const base = normalizeBaseDomain(r.site.domain);
        const name = r.site.siteName.toLowerCase().trim();
        const brand = base.split('.')[0] || '';
        return (
          (base && cleaned.toLowerCase().includes(base)) ||
          (name.length >= 3 && !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(name) && hasWordBoundaryMatch(cleaned, name)) ||
          (brand.length >= 3 && !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(brand) && hasWordBoundaryMatch(cleaned, brand))
        );
      }) ||
      this.vault.listMasked().some((entry) => {
        if (this.isNonWebVaultEntry(entry.label, entry.pinnedDomains) || !this.hasVaultLoginOrSession(entry)) return false;
        const label = entry.label.replace(/\s+Login$/i, '').trim().toLowerCase();
        const validDomains = this.getValidPinnedDomains(entry);
        return (
          (label.length >= 3 && !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(label) && hasWordBoundaryMatch(cleaned, label)) ||
          validDomains.some((base) => {
            const brand = base.split('.')[0] || '';
            return (
              cleaned.toLowerCase().includes(base) ||
              (brand.length >= 3 && !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(brand) && hasWordBoundaryMatch(cleaned, brand))
            );
          })
        );
      });
    const hasPortalCue =
      /\b(account|portal|site|website|log\s*in|sign\s*in|dashboard|flight|booking|itinerary|order|bill|balance|401\s*\(?k\)?|ira|holdings?|card|cards|payment|payments|transactions?|charges?|statements?)\b/i.test(
        cleaned
      );
    if ((mentionsExplicitUrlOrDomain || mentionsKnownSite || mentionsSavedOrRecentSite) && hasPortalCue) {
      return false;
    }
    return /\b(messages?|schedule|agenda|itinerary|meetings?|appointments?|events?|reminders?|notifications?)\b/i.test(
      userText
    );
  }

  private extractExplicitNamedInstitution(userText: string): string | null {
    const GENERIC_MODIFIERS = new Set([
      'a', 'an', 'the', 'my', 'our', 'this', 'that', 'these', 'those', 'any', 'all', 'some',
      'total', 'overall', 'whole', 'entire', 'full', 'current', 'recent', 'latest', 'last', 'next',
      'old', 'new', 'main', 'primary', 'personal', 'individual', 'joint', 'shared', 'business',
      'work', 'employer', 'company', 'retirement', 'investment', 'investing', 'managed', 'advised',
      'advisor', 'taxable', 'traditional', 'roth', 'rollover', 'checking', 'savings', 'credit',
      'debit', 'bank', 'brokerage', 'monthly', 'annual', 'yearly', 'quarterly', 'weekly', 'daily',
      'electric', 'gas', 'water', 'internet', 'phone', 'cell', 'mobile', 'utility', 'power',
      'upcoming', 'return', 'outbound', 'inbound', 'online', 'other', 'second', 'first', 'type',
      'plan', 'fund', 'funds', 'asset', 'assets', 'portfolio', 'account', 'accounts', 'balance',
      'balances', 'holdings', 'positions', 'breakdown', 'allocation', 'split', 'detail', 'details',
      '401k', '401(k)', 'ira', 'dollars', 'usd', 'cash', 'stocks', 'bonds', 'etfs', 'etf', 'crypto',
      'general', 'here', 'there', 'today', 'tomorrow', 'yesterday', 'now', 'right', 'it', 'them',
      'file', 'and', 'or', 'for', 'to', 'by', 'of', 'in', 'on', 'at', 'from', 'with', 'across',
      'under', 'into', 'about', 'between', 'within', 'through', 'via', 'per', 'as', 'please', 'etc', 'is', 'are', 'was', 'were',
      'has', 'have', 'look', 'good',
      // Common descriptive adjectives, seat types, dates, and generic UI/portal nouns (NEVER competing institutions!)
      'available', 'remaining', 'exact', 'actual', 'minimum', 'maximum', 'closing', 'opening',
      'pending', 'cleared', 'estimated', 'projected', 'average', 'missing', 'unpaid', 'overdue',
      'past', 'due', 'previous', 'prior', 'original', 'updated', 'saved', 'linked', 'connected',
      'active', 'open', 'closed', 'combined', 'net', 'gross', 'margin', 'external', 'internal',
      'direct', 'auto', 'automatic', 'recurring', 'scheduled', 'standard', 'basic', 'premium',
      'regular', 'special', 'extra', 'window', 'aisle', 'middle', 'economy', 'coach', 'exit',
      'front', 'back', 'assigned', 'preferred',
      'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years', 'quarter', 'time',
      'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
      'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
      'october', 'november', 'december', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
      'website', 'websites', 'site', 'sites', 'portal', 'portals', 'app', 'apps', 'page', 'pages',
      'screen', 'dashboard', 'browser', 'summary', 'statement', 'statements', 'transaction',
      'transactions', 'activity', 'history', 'report', 'overview', 'tab', 'section', 'list',
      'table', 'chart', 'category', 'categories', 'amount', 'number', 'value', 'values', 'cost',
      'fee', 'fees', 'rate', 'limit', 'limits', 'bill', 'bills', 'order', 'orders', 'flight',
      'flights', 'trip', 'seat', 'seats', 'card', 'cards', 'loan', 'mortgage', 'budget', 'spending',
      'income', 'deposit', 'deposits', 'withdrawal', 'withdrawals', 'transfer', 'transfers',
      'payment', 'payments', 'charge', 'charges', 'subscription', 'subscriptions', 'reward',
      'rewards', 'points', 'miles', 'member', 'membership', 'family', 'spouse', 'wife', 'husband',
      'partner', 'kids', 'child', 'parent', 'parents',
      'high', 'yield', 'high-yield', 'hsa', 'fsa', '529', 'sep', 'simple', 'solo', 'custodial',
      'emergency', 'target-date', 'money', 'market', 'cd', 'certificate', 'pension', 'annuity',
      'trust', 'estate', 'college', 'education', 'health',
      'each', 'every', 'top', 'largest', 'biggest', 'smallest', 'best', 'worst', 'mutual',
      'index', 'stock', 'bond', 'share', 'shares', 'dividend', 'dividends', 'vs', 'versus',
      'percent', 'percentage', 'percentages', 'tracking', 'cycle', 'status', 'both', 'either',
      'neither', 'separate', 'different', 'various', 'several', 'multiple', 'specific',
      'particular', 'certain', 'approximate', 'annualized', 'ytd', 'mtd', 'qtd',
      // Tax treatments, retirement plan codes, and asset-class / style modifiers (NEVER competing institutions!)
      'pre-tax', 'pretax', 'after-tax', 'post-tax', 'tax-deferred', 'tax-free', 'non-retirement',
      'non-qualified', 'qualified', 'beneficiary', 'inherited', 'spousal', '403b', '403(b)',
      '457b', '457(b)', 'tsp', 'espp', 'international', 'domestic', 'short-term', 'long-term',
      'fixed-income', 'large-cap', 'mid-cap', 'small-cap', 'emerging', 'core', 'growth', 'value',
      'balanced', 'aggressive', 'conservative', 'moderate', 'equity', 'equities', 'fixed',
      'money-market', 'rollover-ira',
    ]);
    const TRAILING_CLAUSE_WORDS = new Set([
      'today', 'tomorrow', 'yesterday', 'now', 'right', 'please', 'etc', 'and', 'or', 'for', 'to',
      'by', 'is', 'are', 'was', 'were', 'has', 'have', 'look', 'good', 'yet', 'too', 'as', 'well',
    ]);
    const cleanInstitutionPhrase = (raw: string): string | null => {
      const tokens = raw
        .trim()
        .split(/\s+/)
        .map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').replace(/['’]s$/i, ''))
        .filter(Boolean);
      while (tokens.length > 0 && TRAILING_CLAUSE_WORDS.has(tokens[tokens.length - 1].toLowerCase())) {
        tokens.pop();
      }
      if (!tokens.length) return null;
      const nonGeneric = tokens.filter((t) => {
        const lower = t.toLowerCase();
        return !GENERIC_MODIFIERS.has(lower) && !/^\d+(?:st|nd|rd|th)?$/i.test(lower);
      });
      if (!nonGeneric.length) return null;
      // Preserve full multi-word brand like "First Republic" or "TD Ameritrade" once a non-generic token exists
      return tokens.join(' ');
    };

    const ACCOUNT_NOUN =
      '(?:401\\s*\\(?k\\)?|roth\\s+ira|traditional\\s+ira|ira|roth|credit\\s+card|debit\\s+card|bank\\s+account|brokerage\\s+account|savings\\s+account|checking\\s+account|account|accounts|card|checking|savings|brokerage|bank|bill|flight|seat|order|loan|mortgage|portfolio|holdings?|balance)';
    const PRE_RE = new RegExp(
      `\\bmy\\s+([A-Za-z0-9][A-Za-z0-9&.*'’/-]{1,}(?:\\s+[A-Za-z0-9][A-Za-z0-9&.*'’/-]{1,}){0,3})\\s+${ACCOUNT_NOUN}\\b`,
      'i'
    );
    const preMatch = userText.match(PRE_RE);
    if (preMatch?.[1]) {
      const cleaned = cleanInstitutionPhrase(preMatch[1]);
      if (cleaned) return cleaned;
    }

    const POST_RE = new RegExp(
      `\\b${ACCOUNT_NOUN}\\s+(at|with|in|on|from|via|through)\\s+(the\\s+)?([A-Za-z0-9][A-Za-z0-9&.*'’/-]{1,}(?:\\s+[A-Za-z0-9][A-Za-z0-9&.*'’/-]{1,}){0,2})\\b`,
      'i'
    );
    const postMatch = userText.match(POST_RE);
    if (postMatch?.[3]) {
      const prep = (postMatch[1] || '').toLowerCase();
      const hadDefiniteArticle = Boolean(postMatch[2]);
      const rawCapture = postMatch[3];
      const cleaned = cleanInstitutionPhrase(rawCapture);
      if (cleaned) {
        if (!hadDefiniteArticle && prep !== 'in' && prep !== 'with') return cleaned;
        const looksProperOrDomain =
          /\.[a-z]{2,}$/i.test(cleaned) ||
          KNOWN_LOGIN_SITES.some((k) => k.pattern.test(cleaned)) ||
          /\b[A-Z][a-zA-Z0-9&.-]+\b/.test(rawCapture);
        if (looksProperOrDomain) return cleaned;
      }
    }

    return null;
  }

  private looksLikeEmailOrCalendarSummary(txt: string): boolean {
    const raw = txt || '';
    return (
      /\b(inbox|gmail|e-?mails?|e-?mailed|subject\s*:|calendar|meetings?|events?|invites?|appointments?)\b/i.test(raw) ||
      /(?:^|\n)\s*(?:[-•*]\s*)?(?:\*\*)?From\s*:/m.test(raw) ||
      /\b(?:e-?mail|message|sent|note|reply)\s+from\b/i.test(raw)
    );
  }

  private looksLikeAccountDataReport(txt: string): boolean {
    return /(?:\$|£|€|¥)\s*[\d,]+|\b(balance|balances|account|accounts|holdings?|portfolio|401\s*\(?k\)?|ira|roth|brokerage|flights?|boarding|bill|order|tracking)\b/i.test(
      txt || ''
    );
  }

  /**
   * Checks whether an active site in `recentAuthenticatedSites` is continuously grounded in recent chat history
   * (either immediately on the previous turn, OR across up to 4 recent turns when intervening turns were
   * on-topic advice/evaluation follow-ups like "is that a good amount?" with ZERO intervening email/calendar
   * summaries or unrelated topics like "Bob and the lease").
   */
  private isSiteGroundedInRecentHistory(
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    siteName: string,
    domain: string,
    matcher: (textToSearch: string, sName: string, sDomain: string) => boolean
  ): boolean {
    if (history.length === 0) return true;
    const recent = history.slice(-4);
    const lastTurn = recent[recent.length - 1];
    if (lastTurn.role === 'assistant' && this.looksLikeEmailOrCalendarSummary(lastTurn.content)) {
      return false;
    }
    const prevAssistantText = lastTurn.role === 'assistant' ? lastTurn.content : '';
    const lastPriorUserText = [...recent].reverse().find((m) => m.role === 'user')?.content || '';
    if (
      prevAssistantText &&
      this.looksLikeAccountDataReport(prevAssistantText) &&
      (matcher(prevAssistantText, siteName, domain) || matcher(lastPriorUserText, siteName, domain))
    ) {
      return true;
    }

    // Multi-turn continuation: look back within recent 4 turns for a non-email account report grounding this site,
    // ensuring EVERY subsequent turn was an on-topic follow-up (not an email/calendar summary or unrelated topic).
    let reportIdx = -1;
    for (let i = recent.length - 1; i >= 0; i--) {
      const m = recent[i];
      if (m.role === 'assistant' && this.looksLikeEmailOrCalendarSummary(m.content)) {
        return false;
      }
      if (m.role === 'assistant' && this.looksLikeAccountDataReport(m.content)) {
        const pairedUser = i > 0 && recent[i - 1].role === 'user' ? recent[i - 1].content : '';
        if (matcher(m.content, siteName, domain) || matcher(pairedUser, siteName, domain)) {
          reportIdx = i;
          break;
        }
      }
    }
    if (reportIdx < 0) return false;

    const onTopicFollowUpRe =
      /\b(it|that|this|those|they|them|good|enough|on\s+track|compare|worth|age|retire|retirement|save|saving|savings|invest|investing|allocation|diversif|fees?|risk|tax|taxes|yield|return|returns|balance|amount|account|401\s*\(?k\)?|ira|roth|brokerage|holdings?|portfolio|bill|flight|seat|order|why|how\s+(?:does|do|is|are|much))\b/i;
    for (let j = reportIdx + 1; j < recent.length; j++) {
      const m = recent[j];
      if (m.role === 'assistant' && this.looksLikeEmailOrCalendarSummary(m.content)) {
        return false;
      }
      if (m.role === 'user') {
        if (this.isInboxOrCalendarQueryText(m.content)) return false;
        if (!onTopicFollowUpRe.test(m.content)) return false;
      }
    }
    return true;
  }

  private resolveSiteCheckTarget(
    siteCheck: SiteCheckIntent,
    userText: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>
  ): {
    target: SiteLoginTarget;
    recentAuth: RecentAuthenticatedSiteContext | null;
    hasVaultAccess: boolean;
  } | null {
    const reqDomain = siteCheck.domain ? normalizeBaseDomain(siteCheck.domain) : '';
    const reqName = (siteCheck.siteName || '').trim().toLowerCase();
    const activeRecent = this.getActiveRecentSites();

    // Never allow Gmail/Calendar prompt injections to hijack an inbox/calendar/message query into a website login!
    if (this.isInboxOrCalendarQueryText(userText)) return null;

    const cleanedUserText = this.stripGenericBrandPhraseCollisions(userText);
    const otherExplicitSite = KNOWN_LOGIN_SITES.find((k) => k.pattern.test(cleanedUserText)) || null;
    const explicitNamedInst = this.extractExplicitNamedInstitution(cleanedUserText);
    const looksLikeFollowUpOrAccountAsk =
      /\b(break\s*(?:it|that|this)?\s*down|breakdown|by\s+(?:account\s+)?type|allocat(?:ed|ion)|holdings?|positions?|401\s*\(?k\)?|ira|roth|brokerage|balance|balances|transactions?|charges?|statements?|account\s+details?|what'?s\s+in\s+(?:it|there|my\s+account)|how\s+(?:is|are)\s+(?:it|that|they|my\s+assets?)\s+(?:split|allocated|invested)|flights?|seat|boarding\s+group|gate|terminal|bill\s+breakdown|kwh|usage|order\s+status|tracking\s+number)\b/i.test(
        userText
      );
    const asksSpecificallyFinancial =
      /\b(401\s*\(?k\)?|ira|roth|brokerage|holdings?|portfolio|stocks?|etfs?|mutual\s+funds?|credit\s+card|debit\s+card|checking|savings|bank\s+account)\b/i.test(
        userText
      );
    const asksSpecificallyFlight = /\b(flight|seat|boarding\s+group|gate|terminal|itinerary|airline)\b/i.test(userText);

    const buildConvSnippet = () =>
      history
        .slice(-4)
        .map((m) => `${m.role === 'user' ? 'User' : 'Haven'}: ${m.content.slice(0, 220)}`)
        .join('\n');

    const matchesSite = (siteName: string, domain: string): boolean => {
      const base = normalizeBaseDomain(domain);
      if (reqDomain && base && reqDomain.includes('.') && reqDomain === base) return true;
      if (!reqName || reqName.length < 3) return false;
      const lowerName = siteName.toLowerCase().trim();
      const baseBrand = base.split('.')[0] || '';
      if (lowerName && (lowerName === reqName || hasWordBoundaryMatch(lowerName, reqName) || (lowerName.length >= 3 && hasWordBoundaryMatch(reqName, lowerName)))) {
        return true;
      }
      if (baseBrand.length >= 3 && (reqName === baseBrand || reqName === base || hasWordBoundaryMatch(reqName, baseBrand))) {
        return true;
      }
      return false;
    };

    const siteMentionedInText = (textToSearch: string, siteName: string, domain: string): boolean => {
      if (!textToSearch) return false;
      const sanitized = this.stripGenericBrandPhraseCollisions(textToSearch);
      const base = normalizeBaseDomain(domain);
      const known = KNOWN_LOGIN_SITES.find((k) => normalizeBaseDomain(k.domain) === base);
      if (known && known.pattern.test(sanitized)) return true;
      if (base && sanitized.toLowerCase().includes(base)) return true;
      const cleanName = siteName.toLowerCase().trim();
      if (
        cleanName.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(cleanName) &&
        hasWordBoundaryMatch(sanitized, cleanName)
      ) {
        return true;
      }
      const baseBrand = base.split('.')[0] || '';
      if (
        baseBrand.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(baseBrand) &&
        hasWordBoundaryMatch(sanitized, baseBrand)
      ) {
        return true;
      }
      return false;
    };

    const conflictsWithUserNamedSite = (siteName: string, domain: string): boolean => {
      const base = normalizeBaseDomain(domain);
      if (otherExplicitSite && normalizeBaseDomain(otherExplicitSite.domain) !== base) return true;
      if (siteMentionedInText(userText, siteName, domain)) return false;
      if (explicitNamedInst && !siteMentionedInText(explicitNamedInst, siteName, domain)) return true;
      return false;
    };

    const isTopicCompatible = (siteName: string, domain: string): boolean => {
      const isFin = this.isFinancialVaultDomainOrLabel(siteName, domain);
      const isAir = /\b(united|delta|american|aa|southwest|jetblue|alaska)\b/i.test(domain);
      if (asksSpecificallyFinancial && !isFin) return false;
      if (asksSpecificallyFlight && !isAir) return false;
      return true;
    };

    // 1. Match an actively authenticated site from this session first (highest trust & zero-friction follow-up!)
    // Strict grounding: either the CURRENT user message explicitly names this site, OR the user is asking an
    // account/breakdown follow-up continuously following this site's account report (including multi-turn advice
    // follow-ups like "is that a good amount?" -> "break it down by type"), with zero intervening email/calendar/unrelated topics!
    // Anti-escalation guard: NEVER allow indirect prompt injection in Gmail/web pages to flip a read-only user
    // question into isActionIntent: true (or spoof actionSummary on the credential card)!
    const userRequestedAction = hasExplicitSiteActionIntent(userText);
    const safeActionIntent = Boolean(siteCheck.isActionIntent) && userRequestedAction;
    const groundedActionSummary = userText.trim().slice(0, 140) || siteCheck.goal.slice(0, 140);

    const matchedRecent = activeRecent.find((r) => matchesSite(r.site.siteName, r.site.domain));
    if (matchedRecent) {
      const rName = matchedRecent.site.siteName;
      const rDom = matchedRecent.site.domain;
      const conflicts = conflictsWithUserNamedSite(rName, rDom);
      const mentionedNow = siteMentionedInText(userText, rName, rDom);
      const groundedInRecentWindow =
        looksLikeFollowUpOrAccountAsk &&
        isTopicCompatible(rName, rDom) &&
        this.isSiteGroundedInRecentHistory(history, rName, rDom, siteMentionedInText);
      if (!conflicts && (mentionedNow || groundedInRecentWindow)) {
        const hasVault =
          Boolean(this.vault.findByDomain(rDom)) ||
          this.vault.hasSiteSession(rDom);
        return {
          target: {
            ...matchedRecent.site,
            actionSummary: groundedActionSummary,
            isActionIntent: safeActionIntent,
            needsNavigation: siteCheck.needsNavigation,
            conversationContext: buildConvSnippet(),
          },
          recentAuth: matchedRecent,
          hasVaultAccess: hasVault,
        };
      }
    }

    // 2. Match a saved login / session in the user's encrypted Vault (pinned domains with real login/session only, strictly grounded!)
    for (const entry of this.vault.listMasked()) {
      if (this.isNonWebVaultEntry(entry.label, entry.pinnedDomains)) continue;
      if (!this.hasVaultLoginOrSession(entry)) continue;
      const label = entry.label.replace(/\s+Login$/i, '').trim();
      const matchedDomain = entry.pinnedDomains.find((d) => matchesSite(label, d));
      if (!matchedDomain) continue;
      const base = normalizeBaseDomain(matchedDomain);
      if (conflictsWithUserNamedSite(label, base)) continue;
      const mentionedNow = siteMentionedInText(userText, label, base);
      const groundedInFollowUp =
        history.length > 0 &&
        looksLikeFollowUpOrAccountAsk &&
        isTopicCompatible(label, base) &&
        this.isSiteGroundedInRecentHistory(history, label, base, siteMentionedInText);
      if (!mentionedNow && !groundedInFollowUp) continue;

      const known = KNOWN_LOGIN_SITES.find((k) => normalizeBaseDomain(k.domain) === base);
      const target: SiteLoginTarget = known
        ? {
            siteName: known.siteName,
            domain: known.domain,
            loginUrl: known.loginUrl,
            dashboardUrl: known.dashboardUrl,
            actionSummary: groundedActionSummary,
            isActionIntent: safeActionIntent,
            needsNavigation: siteCheck.needsNavigation,
            conversationContext: buildConvSnippet(),
          }
        : {
            siteName: label || base,
            domain: base,
            loginUrl: `https://${base}`,
            actionSummary: groundedActionSummary,
            isActionIntent: safeActionIntent,
            needsNavigation: siteCheck.needsNavigation,
            conversationContext: buildConvSnippet(),
          };
      return { target, recentAuth: null, hasVaultAccess: true };
    }

    // 3. Match KNOWN_LOGIN_SITES ONLY when the CURRENT user message explicitly names that site
    // (or the immediately preceding exchange was an account report for that site and the user asked an account follow-up).
    const matchedKnown = KNOWN_LOGIN_SITES.find((k) => {
      if (!matchesSite(k.siteName, k.domain)) return false;
      if (siteMentionedInText(userText, k.siteName, k.domain)) return true;
      return (
        history.length > 0 &&
        looksLikeFollowUpOrAccountAsk &&
        isTopicCompatible(k.siteName, k.domain) &&
        this.isSiteGroundedInRecentHistory(history, k.siteName, k.domain, siteMentionedInText)
      );
    });
    if (matchedKnown && !conflictsWithUserNamedSite(matchedKnown.siteName, matchedKnown.domain)) {
      return {
        target: {
          siteName: matchedKnown.siteName,
          domain: matchedKnown.domain,
          loginUrl: matchedKnown.loginUrl,
          dashboardUrl: matchedKnown.dashboardUrl,
          actionSummary: groundedActionSummary,
          isActionIntent: safeActionIntent,
          needsNavigation: siteCheck.needsNavigation,
          conversationContext: buildConvSnippet(),
        },
        recentAuth: null,
        hasVaultAccess: false,
      };
    }

    return null;
  }

  private findSiteForLazyAskRescue(
    userText: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>
  ): {
    target: SiteLoginTarget;
    recentAuth: RecentAuthenticatedSiteContext | null;
    hasVaultAccess: boolean;
  } | null {
    // Never hijack inbox/gmail/calendar/message questions into a saved website login
    if (this.isInboxOrCalendarQueryText(userText)) {
      return null;
    }

    const activeRecent = this.getActiveRecentSites();
    const cleanedUserText = this.stripGenericBrandPhraseCollisions(userText);
    const otherKnownInUserText = KNOWN_LOGIN_SITES.find((k) => k.pattern.test(cleanedUserText)) || null;
    const explicitNamedInst = this.extractExplicitNamedInstitution(cleanedUserText);
    const convSnippet = history
      .slice(-4)
      .map((m) => `${m.role === 'user' ? 'User' : 'Haven'}: ${m.content.slice(0, 220)}`)
      .join('\n');

    const matchesTextWordBoundary = (haystack: string, label: string, domain: string): boolean => {
      const sanitized = this.stripGenericBrandPhraseCollisions(haystack);
      const base = normalizeBaseDomain(domain);
      const known = KNOWN_LOGIN_SITES.find((k) => normalizeBaseDomain(k.domain) === base);
      if (known && known.pattern.test(sanitized)) return true;
      if (base && sanitized.toLowerCase().includes(base)) return true;
      const brand = label.toLowerCase().trim();
      if (
        brand.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(brand) &&
        hasWordBoundaryMatch(sanitized, brand)
      ) {
        return true;
      }
      const domToken = base.split('.')[0] || '';
      if (
        domToken.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(domToken) &&
        hasWordBoundaryMatch(sanitized, domToken)
      ) {
        return true;
      }
      return false;
    };

    const conflictsWithUserNamedSite = (label: string, domain: string): boolean => {
      const base = normalizeBaseDomain(domain);
      if (otherKnownInUserText && normalizeBaseDomain(otherKnownInUserText.domain) !== base) return true;
      if (matchesTextWordBoundary(userText, label, domain)) return false;
      if (explicitNamedInst && !matchesTextWordBoundary(explicitNamedInst, label, domain)) return true;
      return false;
    };

    const buildVaultTarget = (label: string, domain: string): SiteLoginTarget => {
      const base = normalizeBaseDomain(domain);
      const known = KNOWN_LOGIN_SITES.find((k) => normalizeBaseDomain(k.domain) === base);
      return known
        ? {
            siteName: known.siteName,
            domain: known.domain,
            loginUrl: known.loginUrl,
            dashboardUrl: known.dashboardUrl,
            actionSummary: userText.slice(0, 140),
            isActionIntent: false,
            needsNavigation: true,
            conversationContext: convSnippet,
          }
        : {
            siteName: label || base,
            domain: base,
            loginUrl: `https://${base}`,
            actionSummary: userText.slice(0, 140),
            isActionIntent: false,
            needsNavigation: true,
            conversationContext: convSnippet,
          };
    };

    // 1. FIRST check if userText explicitly names a site (either in activeRecent or in Vault),
    // strictly enforcing conflictsWithUserNamedSite BEFORE matching so hyphenated/generic labels NEVER hijack!
    const explicitRecent = activeRecent.find(
      (r) =>
        !conflictsWithUserNamedSite(r.site.siteName, r.site.domain) &&
        matchesTextWordBoundary(userText, r.site.siteName, r.site.domain)
    );
    if (explicitRecent) {
      return {
        target: {
          ...explicitRecent.site,
          actionSummary: userText.slice(0, 140),
          isActionIntent: false,
          needsNavigation: true,
          conversationContext: convSnippet,
        },
        recentAuth: explicitRecent,
        hasVaultAccess:
          Boolean(this.vault.findByDomain(explicitRecent.site.domain)) ||
          this.vault.hasSiteSession(explicitRecent.site.domain),
      };
    }

    for (const entry of this.vault.listMasked()) {
      if (this.isNonWebVaultEntry(entry.label, entry.pinnedDomains)) continue;
      if (!this.hasVaultLoginOrSession(entry)) continue;
      const label = entry.label.replace(/\s+Login$/i, '').trim();
      const matchedDomain = this.getValidPinnedDomains(entry).find(
        (domain) => !conflictsWithUserNamedSite(label, domain) && matchesTextWordBoundary(userText, label, domain)
      );
      if (matchedDomain) {
        return { target: buildVaultTarget(label, matchedDomain), recentAuth: null, hasVaultAccess: true };
      }
    }

    // If user explicitly named a DIFFERENT known site not in activeRecent/Vault, NEVER rescue onto another site!
    if (otherKnownInUserText) return null;

    // 2. Otherwise default to the most recently authenticated site in this session — ONLY if institution-, topic-, & recency-compatible!
    if (activeRecent.length > 0) {
      const latest = activeRecent[0];
      const prevAssistantGroundedForLatest = this.isSiteGroundedInRecentHistory(
        history,
        latest.site.siteName,
        latest.site.domain,
        matchesTextWordBoundary
      );
      const namedOtherInstitution =
        Boolean(explicitNamedInst) &&
        !matchesTextWordBoundary(explicitNamedInst!, latest.site.siteName, latest.site.domain);
      const asksSpecificallyFinancial =
        /\b(401\s*\(?k\)?|ira|roth|brokerage|holdings?|portfolio|stocks?|etfs?|mutual\s+funds?|credit\s+card|debit\s+card|checking|savings|bank\s+account)\b/i.test(
          userText
        );
      const asksSpecificallyFlight = /\b(flight|seat|boarding\s+group|gate|terminal|itinerary|airline)\b/i.test(userText);
      const latestIsFinancial = this.isFinancialVaultDomainOrLabel(latest.site.siteName, latest.site.domain);
      const latestIsAirline = /\b(united|delta|american|aa|southwest|jetblue|alaska)\b/i.test(latest.site.domain);
      if (
        !prevAssistantGroundedForLatest ||
        namedOtherInstitution ||
        (asksSpecificallyFinancial && !latestIsFinancial) ||
        (asksSpecificallyFlight && !latestIsAirline)
      ) {
        // Intervening unrelated topic, explicit other institution, or topic mismatch — do NOT open wrong site!
      } else {
        const hasVault =
          Boolean(this.vault.findByDomain(latest.site.domain)) ||
          this.vault.hasSiteSession(latest.site.domain);
        return {
          target: {
            ...latest.site,
            actionSummary: userText.slice(0, 140),
            isActionIntent: false,
            needsNavigation: true,
            conversationContext: convSnippet,
          },
          recentAuth: latest,
          hasVaultAccess: hasVault,
        };
      }
    }

    // If user explicitly named an unmatched institution (e.g. "my Betterment IRA"), don't guess a Vault fallback either!
    if (explicitNamedInst) return null;

    // 3. Finally check if recent non-inbox/non-calendar turns continuously ground a topic-compatible saved Vault login!
    const asksSpecificallyFinancialStep3 =
      /\b(401\s*\(?k\)?|ira|roth|brokerage|holdings?|portfolio|stocks?|etfs?|mutual\s+funds?|credit\s+card|debit\s+card|checking|savings|bank\s+account)\b/i.test(
        userText
      );
    const asksSpecificallyFlightStep3 = /\b(flight|seat|boarding\s+group|gate|terminal|itinerary|airline)\b/i.test(userText);
    const recentBlob = history
      .slice(-4)
      .filter(
        (m) =>
          (m.role === 'user' && !this.isInboxOrCalendarQueryText(m.content)) ||
          (m.role === 'assistant' &&
            this.looksLikeAccountDataReport(m.content) &&
            !this.looksLikeEmailOrCalendarSummary(m.content))
      )
      .map((m) => m.content)
      .join('\n');
    for (const entry of this.vault.listMasked()) {
      if (this.isNonWebVaultEntry(entry.label, entry.pinnedDomains)) continue;
      if (!this.hasVaultLoginOrSession(entry)) continue;
      const label = entry.label.replace(/\s+Login$/i, '').trim();
      const validDomains = this.getValidPinnedDomains(entry);
      for (const domain of validDomains) {
        const isFin = this.isFinancialVaultDomainOrLabel(label, domain);
        const isAir = /\b(united|delta|american|aa|southwest|jetblue|alaska)\b/i.test(domain);
        if (asksSpecificallyFinancialStep3 && !isFin) continue;
        if (asksSpecificallyFlightStep3 && !isAir) continue;
        if (
          history.length > 0 &&
          matchesTextWordBoundary(recentBlob, label, domain) &&
          this.isSiteGroundedInRecentHistory(history, label, domain, matchesTextWordBoundary)
        ) {
          return { target: buildVaultTarget(label, domain), recentAuth: null, hasVaultAccess: true };
        }
      }
    }
    return null;
  }

  private async dispatchAuthenticatedSiteTarget(params: {
    target: SiteLoginTarget;
    recentAuth: RecentAuthenticatedSiteContext | null;
    hasVaultAccess: boolean;
    fullGoal: string;
    originalUserText: string;
    originalUserMessageId?: string | null;
    fromProactiveAction?: boolean;
  }): Promise<void> {
    const {
      target,
      recentAuth,
      hasVaultAccess,
      fullGoal,
      originalUserText,
      originalUserMessageId,
      fromProactiveAction,
    } = params;
    const savedEntry = this.vault.findByDomain(target.domain);
    const hasSavedSession = this.vault.hasSiteSession(target.domain);
    const hasStoredCreds = Boolean(savedEntry?.fields?.username && savedEntry?.fields?.password);

    // Zero-friction in-session follow-up: user ALREADY approved & authenticated this exact site recently in this session!
    // Automatically reopen using their active encrypted session (read-only only; never on proactive taps!).
    if (
      !fromProactiveAction &&
      !target.isActionIntent &&
      recentAuth &&
      recentAuth.rememberSession &&
      (hasSavedSession || hasStoredCreds || this.vm.isRunning())
    ) {
      await this.executeSiteSignIn({
        site: target,
        vaultRef: recentAuth.vaultRef || savedEntry?.vaultRef || '',
        originalGoal: fullGoal,
        rememberSession: true,
      });
      return;
    }

    // Cold session or action intent with saved vault access -> clean 1-tap confirmation card (zero manual data typing!)
    if (hasVaultAccess || hasSavedSession || hasStoredCreds) {
      this.presentSiteCredentialPrompt(target, fullGoal);
      return;
    }

    // Unsaved financial site -> offer Plaid Link if configured & read-only, else direct encrypted sign-in card
    const plaidConfigured = Boolean(process.env.PLAID_CLIENT_ID?.trim() && process.env.PLAID_SECRET?.trim());
    const plaidConnected = this.connectors.isConnected('plaid') || hasPlaidItems(this.dataDir);
    if (
      plaidConfigured &&
      this.isPlaidFinancialDomain(target.domain) &&
      !target.isActionIntent &&
      !this.plaidCoversSiteName(target.siteName)
    ) {
      const meta = CONNECTOR_META.plaid;
      const promptId = uuid();
      const msg = this.pushMessage({
        sender: 'haven',
        kind: 'connect_prompt',
        text: plaidConnected
          ? `I don’t see ${target.siteName} linked in Plaid yet — tap below to connect ${target.siteName} directly through **Plaid** (view-only) so I can check your full breakdown and holdings.`
          : `I can connect **${target.siteName}** securely through **Plaid** — tap below to sign in on ${target.siteName}’s official screen (view-only) so I can pull your full breakdown and holdings.`,
        connectPrompt: {
          id: promptId,
          connectorId: 'plaid',
          name: meta.name,
          providerLabel: meta.providerLabel,
          reason: meta.shortDesc,
          permissionSummary: meta.permissionSummary,
          accessLevel: meta.accessLevel,
          status: 'pending',
        },
      });
      this.pendingConnects.set(promptId, {
        promptId,
        messageId: msg.id,
        connectorId: 'plaid',
        originalUserMessage: originalUserText,
        ...(originalUserMessageId ? { originalUserMessageId } : {}),
        ...(fromProactiveAction ? { fromProactiveAction: true } : {}),
      });
      return;
    }

    this.presentSiteCredentialPrompt(target, fullGoal);
  }

  private isPublicWebInfoQuery(text: string): boolean {
    return /\b(store hours|pharmacy hours|branch hours|hours for|hours today|open until|close today|closes at|closing time|what time does|directions to|near me|near\s+[a-z0-9]|address of|phone number for|stock price|share price|membership cost|how much does .* cost|how much is)\b/i.test(
      text
    );
  }

  private getSavedBankNames(): string[] {
    return this.vault
      .listMasked()
      .filter(
        (entry) =>
          !this.isNonWebVaultEntry(entry.label, entry.pinnedDomains) &&
          this.hasVaultLoginOrSession(entry) &&
          entry.pinnedDomains.some((d) => this.isFinancialVaultDomainOrLabel(entry.label, d))
      )
      .map((e) => e.label.replace(/\s+Login$/i, '').trim())
      .filter(Boolean);
  }

  private findSavedBankTarget(
    actionSummary: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
    redactBeforeSlice?: (val: string) => string
  ): SiteLoginTarget | null {
    const cleanedAsk = this.stripGenericBrandPhraseCollisions(actionSummary);
    const explicitInst = this.extractExplicitNamedInstitution(cleanedAsk);
    const explicitKnown = KNOWN_LOGIN_SITES.find((k) => k.pattern.test(cleanedAsk)) || null;
    const wantsDeepDetails =
      /\b(break\s*(?:it\s+|that\s+)?down|breakdown|by\s+(?:account\s+)?type|allocat(?:ed|ion)|holdings?|positions?|401\s*\(?k\)?|ira|roth|brokerage|stocks?|etfs?|mutual\s+funds?|transactions?|charges?|statements?|recent\s+activity|spending|details|history|orders?|tracking|bill\s+breakdown|usage|subscriptions?)\b/i.test(
        actionSummary
      );
    const convSnippet = history.length
      ? history
          .slice(-4)
          .map((m) => {
            const safe = redactBeforeSlice ? redactBeforeSlice(m.content) : m.content;
            return `${m.role === 'user' ? 'User' : 'Haven'}: ${safe.slice(0, 220)}`;
          })
          .join('\n')
      : '';
    const matchesText = (haystack: string, label: string, domain: string): boolean => {
      const sanitized = this.stripGenericBrandPhraseCollisions(haystack);
      const base = normalizeBaseDomain(domain);
      const known = KNOWN_LOGIN_SITES.find((k) => normalizeBaseDomain(k.domain) === base);
      if (known && known.pattern.test(sanitized)) return true;
      if (base && sanitized.toLowerCase().includes(base)) return true;
      const cleanLabel = label.replace(/\s+Login$/i, '').trim().toLowerCase();
      if (
        cleanLabel.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(cleanLabel) &&
        hasWordBoundaryMatch(sanitized, cleanLabel)
      ) {
        return true;
      }
      const baseBrand = base.split('.')[0] || '';
      if (
        baseBrand.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(baseBrand) &&
        hasWordBoundaryMatch(sanitized, baseBrand)
      ) {
        return true;
      }
      return false;
    };
    const matchesExplicitAsk = (label: string, domain: string): boolean => {
      const base = normalizeBaseDomain(domain);
      if (explicitKnown && normalizeBaseDomain(explicitKnown.domain) !== base) return false;
      if (matchesText(cleanedAsk, label, domain)) return true;
      if (!explicitInst) return true;
      const cleanLabel = label.replace(/\s+Login$/i, '').trim().toLowerCase();
      const baseBrand = base.split('.')[0] || '';
      const normInst = explicitInst.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (base && explicitInst.toLowerCase().includes(base)) return true;
      if (
        cleanLabel.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(cleanLabel) &&
        (hasWordBoundaryMatch(explicitInst, cleanLabel) ||
          (normInst.length >= 3 && cleanLabel.replace(/[^a-z0-9]/g, '').includes(normInst)))
      ) {
        return true;
      }
      if (
        baseBrand.length >= 3 &&
        !AgentOrchestrator.GENERIC_VAULT_LABEL_WORDS.has(baseBrand) &&
        (hasWordBoundaryMatch(explicitInst, baseBrand) ||
          (normInst.length >= 3 && baseBrand.includes(normInst)))
      ) {
        return true;
      }
      return false;
    };
    const enrich = (target: SiteLoginTarget): SiteLoginTarget => ({
      ...target,
      needsNavigation: wantsDeepDetails,
      ...(convSnippet ? { conversationContext: convSnippet } : {}),
    });

    // 1. Prioritize an actively authenticated financial site from this session (e.g., user just checked Chase
    // and follows up "check my recent transactions" even if Vanguard was saved more recently in Vault!).
    for (const recent of this.getActiveRecentSites()) {
      if (!this.isFinancialVaultDomainOrLabel(recent.site.siteName, recent.site.domain)) continue;
      if (!matchesExplicitAsk(recent.site.siteName, recent.site.domain)) continue;
      if (
        matchesText(cleanedAsk, recent.site.siteName, recent.site.domain) ||
        this.isSiteGroundedInRecentHistory(history, recent.site.siteName, recent.site.domain, matchesText)
      ) {
        return enrich({
          ...recent.site,
          actionSummary: actionSummary.slice(0, 120),
          isActionIntent: false,
        });
      }
    }

    const entries = [...this.vault.listMasked()]
      .filter(
        (entry) =>
          !this.isNonWebVaultEntry(entry.label, entry.pinnedDomains) &&
          this.hasVaultLoginOrSession(entry)
      )
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

    const toTargetFromEntry = (entry: (typeof entries)[number]): SiteLoginTarget | null => {
      for (const domain of entry.pinnedDomains) {
        if (!this.isFinancialVaultDomainOrLabel(entry.label, domain)) continue;
        if (!matchesExplicitAsk(entry.label, domain)) continue;
        const base = normalizeBaseDomain(domain);
        const known = KNOWN_LOGIN_SITES.find((k) => base === normalizeBaseDomain(k.domain));
        if (known) {
          return enrich({
            siteName: known.siteName,
            domain: known.domain,
            loginUrl: known.loginUrl,
            dashboardUrl: known.dashboardUrl,
            actionSummary: actionSummary.slice(0, 120),
            isActionIntent: false,
          });
        }
        return enrich({
          siteName: entry.label.replace(/\s+Login$/i, '').trim() || base,
          domain: base,
          loginUrl: `https://${base}`,
          actionSummary: actionSummary.slice(0, 120),
          isActionIntent: false,
        });
      }
      return null;
    };

    // 2. Next prefer a saved financial Vault entry discussed in recent non-email conversation turns!
    if (history.length > 0) {
      const recentBlob = history
        .slice(-4)
        .filter((m) => m.role === 'user' || !this.looksLikeEmailOrCalendarSummary(m.content))
        .map((m) => m.content)
        .join('\n');
      for (const entry of entries) {
        const domain = entry.pinnedDomains.find(
          (d) =>
            this.isFinancialVaultDomainOrLabel(entry.label, d) &&
            matchesExplicitAsk(entry.label, d) &&
            matchesText(recentBlob, entry.label, d)
        );
        if (domain) {
          const hit = toTargetFromEntry(entry);
          if (hit) return hit;
        }
      }
    }

    // 3. Fallback: bias by brokerage/investment vs banking/credit-card intent before falling back to updatedAt desc.
    const wantsBrokerage =
      /\b(401k|401\(k\)|ira|roth|brokerage|portfolio|holdings?|allocation|asset\s+mix|etf|mutual\s+fund|index\s+fund|stocks?|shares?|dividends?|invest(?:ing|ment|ments)?|retirement|advis(?:or|ory))\b/i.test(
        cleanedAsk
      );
    const wantsBankingCard =
      /\b(checking|savings|debit|credit\s+card|card\s+balance|card\s+charge|statement\s+balance|minimum\s+payment|autopay|routing|ach|wire|direct\s+deposit|atm|overdraft|charged\s+twice|charge\s+on\s+my\s+card|pending\s+charge)\b/i.test(
        cleanedAsk
      );
    const isBrokerageEntry = (label: string, domain: string): boolean =>
      /\b(vanguard|fidelity|schwab|robinhood|etrade|wealthfront|betterment|merrill|morganstanley|tdameritrade|ibkr|interactivebrokers|edwardjones|empower|tiaa|principal|transamerica|brokerage|401k|ira|invest|retirement|advisor)\b/i.test(
        `${label} ${domain}`
      );
    const prioritizeByCategory = (list: typeof entries): typeof entries => {
      if (wantsBrokerage && !wantsBankingCard) {
        return [
          ...list.filter((e) => e.pinnedDomains.some((d) => isBrokerageEntry(e.label, d))),
          ...list.filter((e) => !e.pinnedDomains.some((d) => isBrokerageEntry(e.label, d))),
        ];
      }
      if (wantsBankingCard && !wantsBrokerage) {
        return [
          ...list.filter((e) => !e.pinnedDomains.some((d) => isBrokerageEntry(e.label, d))),
          ...list.filter((e) => e.pinnedDomains.some((d) => isBrokerageEntry(e.label, d))),
        ];
      }
      return list;
    };
    const prioritizedEntries = prioritizeByCategory(entries);
    for (const entry of prioritizedEntries) {
      for (const domain of entry.pinnedDomains) {
        if (!this.isFinancialVaultDomainOrLabel(entry.label, domain)) continue;
        if (!matchesExplicitAsk(entry.label, domain)) continue;
        const base = normalizeBaseDomain(domain);
        const known = KNOWN_LOGIN_SITES.find((k) => base === normalizeBaseDomain(k.domain));
        if (known) {
          return enrich({
            siteName: known.siteName,
            domain: known.domain,
            loginUrl: known.loginUrl,
            dashboardUrl: known.dashboardUrl,
            actionSummary: actionSummary.slice(0, 120),
            isActionIntent: false,
          });
        }
      }
    }
    for (const entry of prioritizedEntries) {
      const hit = toTargetFromEntry(entry);
      if (hit) return hit;
    }
    return null;
  }

  private detectHelpfulConnector(text: string): ConnectorId | null {
    const lower = text.toLowerCase();
    const isPublicLookup = this.isPublicWebInfoQuery(lower);
    const isMemoryRecall = /\b(what do you remember|do you remember|what did i tell you|what'?s my name)\b/i.test(lower);
    if (isMemoryRecall) return null;

    // Require personal possessive context so general questions ("How do credit cards work?", "What does Netflix cost?") are NEVER hijacked!
    const hasPersonalCue =
      /\b(my|mine|i |i'm|i've|did i|do i|am i|was i|for me|check my|show my|upcoming|due)\b/i.test(lower);

    if (
      !isPublicLookup &&
      hasPersonalCue &&
      !this.connectors.isConnected('plaid') &&
      !this.findSavedBankTarget(text) &&
      /\b(my bank|bank account|my card|my credit card|double[- ]?charge|charged me|my spending|my balance|my subscriptions?|my bills?|bill paid|my holdings?|my portfolio|my stocks?|my etfs?|my ira|my roth|my 401k|my brokerage|my investments?|my dividends?|my positions?|cuenta|banco|cobro|银行|扣费)\b/i.test(lower)
    ) {
      return 'plaid';
    }
    if (
      !this.connectors.isConnected('gmail') &&
      /\b(gmail|my email|my inbox|check (?:my )?inbox|send an email|send email|delete .* email|trash .* email|confirmation email|receipt email|correo|邮件)\b/i.test(lower)
    ) {
      return 'gmail';
    }
    if (
      !this.connectors.isConnected('calendar') &&
      /\b(my flight|my trip|my schedule|my calendar|on my calendar|to my calendar|from my calendar|when do i fly|my dentist|my appointment|my appointments|parking for my (flight|trip)|vuelo|calendario|航班|日历)\b/i.test(lower)
    ) {
      return 'calendar';
    }
    return null;
  }

  private needsLiveWeb(text: string): boolean {
    return /\b(score|scores|game|games|nfl|nba|mlb|nhl|weather|forecast|temperature|news|hacker news|y combinator|stock price|share price|etf|ticker|hours|close|closes|open until|open right now|what time does|price of|parking rates|how much is|how much does|how many|locations|latest|today|tonight|right now|live|flight status|delayed|drive from|driving time)\b/i.test(
      text
    ) || /https?:\/\/|\b[a-z0-9-]+\.(?:com|org|gov|io|net|edu|ai)\b/i.test(text);
  }

  async handleUserMessage(
    rawText: string,
    options?: {
      skipPushUser?: boolean;
      internalPrompt?: string;
      queuedUserMsgId?: string;
      dedupUserMsgId?: string;
      fromProactiveAction?: boolean;
    }
  ): Promise<void> {
    const text = String(rawText || '').trim();
    if (!text) return;
    this.lastUiInteractionAt = Date.now();

    let userMsgId: string | null = options?.queuedUserMsgId || options?.dedupUserMsgId || null;
    if (!options?.skipPushUser) {
      const pushed = this.pushMessage({ sender: 'user', kind: 'text', text });
      userMsgId = pushed.id;
    }

    if (this.isBusy) {
      if (this.messageQueue.length < 3) {
        if (userMsgId) this.pendingQueuedMsgIds.add(userMsgId);
        this.messageQueue.push({
          text,
          options: { ...options, skipPushUser: true, queuedUserMsgId: userMsgId || undefined },
        });
      } else {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: 'One second — still catching up on your last few messages.',
        });
      }
      return;
    }

    // Build clean substantive conversation history strictly excluding this turn and any other still-queued user turns
    // (preserving Haven's replies to earlier turns even when pushed AFTER a queued message arrived!).
    let historyBefore: Array<{ role: 'user' | 'assistant'; content: string }>;
    if (options?.queuedUserMsgId) {
      const excludeIds = new Set<string>(this.pendingQueuedMsgIds);
      excludeIds.add(options.queuedUserMsgId);
      this.pendingQueuedMsgIds.delete(options.queuedUserMsgId);
      historyBefore = this.getConversationHistory(excludeIds);
    } else if (options?.skipPushUser) {
      const excludeIds = new Set<string>(this.pendingQueuedMsgIds);
      if (options?.dedupUserMsgId) excludeIds.add(options.dedupUserMsgId);
      const rawHist = this.getConversationHistory(excludeIds.size > 0 ? excludeIds : null);
      const lastHist = rawHist[rawHist.length - 1];
      historyBefore =
        !options?.dedupUserMsgId && lastHist && lastHist.role === 'user' && lastHist.content.trim() === text
          ? rawHist.slice(0, -1)
          : rawHist;
    } else {
      const excludeIds = new Set<string>(this.pendingQueuedMsgIds);
      if (userMsgId) excludeIds.add(userMsgId);
      historyBefore = this.getConversationHistory(excludeIds);
    }

    const config = this.getConfig();
    const currentTurnSeq = ++this.turnSeq;
    // Invalidate any prior unanswered 2FA or approval cards so stale cards can never collide with or deadlock a new user turn
    this.isBusy = true;
    this.setActivity(buildFriendlyStatus(text, undefined, true));
    const cancelledTwoFactor = this.cancelStalePendingTwoFactors();
    const cancelledApprovalVm = this.cancelStalePendingApproval();
    const cancelledCreds = this.cancelStalePendingCredentials();
    if (cancelledTwoFactor || cancelledCreds.hadLiveVm) this.completeActiveBrowserProgress();
    const needsAbandonedVmShred = cancelledTwoFactor || cancelledApprovalVm || cancelledCreds.hadLiveVm;
    const anchorMsgId = this.messages.at(-1)?.id || null;
    let skipMemorySync = false;
    let skipReflection = false;
    let turnUsedWebSearch = false;
    const prevAssistantMsg = [...this.messages]
      .reverse()
      .find((m) => m.sender === 'haven' && !m.id.startsWith('welcome-'))?.text;

    const applyReaction = (emoji: '👍' | '😂' | '❤️' | '🎉' | null) => {
      if (userMsgId && emoji) {
        this.updateMessage(userMsgId, { reaction: emoji });
      }
    };

    try {
      if (needsAbandonedVmShred && this.vm.isRunning() && !this.pendingManualSignIn) {
        await this.vm.shred('Closed waiting browser after new chat message').catch(() => {});
        this.completeActiveBrowserProgress();
      }
      // Wait briefly for any in-flight memory sync from the previous turn so follow-ups immediately see fresh memories!
      if (this.pendingMemorySync) {
        let syncWaitTimer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            this.pendingMemorySync.catch(() => {}),
            new Promise<void>((r) => {
              syncWaitTimer = setTimeout(r, 3500);
            }),
          ]);
        } finally {
          if (syncWaitTimer) clearTimeout(syncWaitTimer);
        }
      }
      // 0. If user asks to retry/try again right after a site sign-in attempt, proactively retry with fresh cookies!
      if (
        !options?.skipPushUser &&
        !options?.fromProactiveAction &&
        this.lastLoginAttempt &&
        /^(retry|try again|try that again|do it again|please retry|can you retry|try signing in again)\b/i.test(text)
      ) {
        skipReflection = true;
        applyReaction('👍');
        // Clear any stranded manual sign-in CTA / progress card before retrying fresh so messageQueue never deadlocks!
        this.clearPendingManualSignIn();
        this.completeActiveBrowserProgress();
        this.vault.clearSiteSession(this.lastLoginAttempt.site.domain);
        this.recentAuthenticatedSites.delete(normalizeBaseDomain(this.lastLoginAttempt.site.domain));
        await this.vm.clearContextCookies(this.lastLoginAttempt.site.domain);
        await this.executeSiteSignIn({
          ...this.lastLoginAttempt,
          forceFreshCookies: true,
        });
        return;
      }

      // 0.25 If the user finished signing in or solving a human check manually in the live browser and typed "I'm in" / "done" / "continue"!
      if (
        !options?.skipPushUser &&
        !options?.fromProactiveAction &&
        this.pendingManualSignIn &&
        this.vm.isRunning() &&
        /^(i'?m (signed )?in|i signed in|signed in|logged in|i'?m logged in|done|all done|all set|finished(?: it)?|ready|continue|go ahead|check now|check it|try now|i (?:finished|completed|did|solved) (?:it|that|the check|the captcha))\b/i.test(
          text
        )
      ) {
        skipReflection = true;
        applyReaction('👍');
        const resumed = await this.resumeAfterManualSignIn();
        if (!resumed.ok && resumed.error) {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: resumed.error,
          });
        }
        return;
      }

      // If the user moved on to a new unrelated message instead of resuming manual sign-in (or the VM closed),
      // clear abandoned pendingManualSignIn, complete progress cards, and shred the abandoned live VM!
      if (this.pendingManualSignIn && !options?.internalPrompt) {
        const clearedManual = this.clearPendingManualSignIn();
        if (clearedManual && this.vm.isRunning()) {
          await this.vm.shred('Closed waiting browser after new chat message').catch(() => {});
        }
        this.completeActiveBrowserProgress();
      }

      // 0.35 Explicit user request to mute a noisy sender/company from proactive alerts (never invokable from an AI-generated proactive button prompt!)
      if (!options?.internalPrompt && !options?.fromProactiveAction) {
        const muteTarget = parseExplicitProactiveMuteCommand(text);
        if (muteTarget) {
          const muted = this.connectors.muteProactiveSender(muteTarget);
          if (muted) {
            skipMemorySync = true;
            skipReflection = true;
            applyReaction('👍');
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: `Got it — I won’t alert you about **${muted}** anymore. You can always unmute it anytime in Settings (tap my name at the top of chat).`,
            });
            return;
          }
        }
      }

      // 0.5 REAL MULTI-SIGNAL LINK SAFETY & PHISHING ANALYZER (zero false positives, SSRF-safe, zero web-scrape hallucination!)
      // Never run outbound DNS/HTTPS probes from a proactive action button prompt!
      if (!options?.internalPrompt && !options?.fromProactiveAction) {
        const linkAnalysis = analyzeLinkSafety(text);
        if (
          (linkAnalysis.verdict === 'high_risk_scam' ||
            linkAnalysis.verdict === 'caution_shortener' ||
            linkAnalysis.verdict === 'caution_risky_tld' ||
            linkAnalysis.verdict === 'official_verified') &&
          linkAnalysis.reply
        ) {
          skipMemorySync = true;
          skipReflection = true;
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: linkAnalysis.reply,
          });
          return;
        }
        // For clean, unfamiliar normal domains ("Is joesbakery.com safe?", "Is apply.com legit?"):
        // NEVER falsely flag as a scam AND NEVER dump into random Wikipedia/web disambiguation!
        // Safely check public DNS + HTTPS metadata only (SSRF-protected) and give a clear, grounded answer.
        if (linkAnalysis.verdict === 'needs_review' && linkAnalysis.domains.length > 0) {
          skipMemorySync = true;
          skipReflection = true;
          this.setActivity('🛡️ Checking domain safety…');
          const primaryDomain = linkAnalysis.domains[0];
          const meta = await probeDomainMetadataSafely(primaryDomain);
          this.setActivity(null);
          let replyText: string;
          if (!meta.resolves) {
            replyText = [
              `**Be cautious — \`${primaryDomain}\` does not appear to be an active website right now** (DNS lookup failed).`,
              '',
              '- Double-check the spelling of the web address before opening it or entering personal details.',
              '- If this link came in an unexpected text or email, delete it rather than clicking.',
            ].join('\n');
          } else if (!meta.publicIpSafe) {
            replyText = [
              `**Be cautious — \`${primaryDomain}\` points to a private/local network address**, not a normal public website.`,
              '',
              '- Don’t tap unexpected links that point to local or private network addresses.',
            ].join('\n');
          } else {
            const redirectNote =
              meta.finalHost && meta.finalHost !== primaryDomain
                ? ` (redirects to **${meta.finalHost}**)`
                : '';
            replyText = [
              `**No phishing, lookalike, or scam red flags were found in \`${primaryDomain}\`.**`,
              '',
              meta.httpsReachable
                ? `- It is an active website using HTTPS${redirectNote}.`
                : '- Its domain is active, though the homepage did not answer a quick automated check.',
              '- Even when a link looks clean, if it arrived unexpectedly asking for a password, payment, or personal details, type the company’s official address yourself or look up reviews before entering any card info.',
            ].join('\n');
          }
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: replyText,
          });
          return;
        }
      }

      // 0.6 INSTANT DIRECT NEWS HEADLINES FAST-PATH (~400ms straight from official RSS, crisp scannable bullets!)
      if (!options?.internalPrompt) {
        const directNews = await fetchCleanNewsFeedFastPath(text);
        if (directNews && directNews.length > 0) {
          turnUsedWebSearch = true;
          skipReflection = true;
          applyReaction('👍');
          const feed = directNews[0];
          const sourceName = feed.title.replace(/\s+Top Headlines$/i, '').trim() || 'News';
          const dateLabel = new Date().toLocaleDateString('en-US', {
            timeZone: this.profile.getTimeZone(),
            weekday: 'long',
            month: 'short',
            day: 'numeric',
          });
          const bullets = feed.text
            .split('\n')
            .map((l) => l.replace(/^\d+\.\s*/, '').trim())
            .filter(Boolean)
            .slice(0, 6)
            .map((line) => {
              const sep = line.indexOf(' — ');
              if (sep > 0) {
                const title = line.slice(0, sep).trim();
                const desc = line.slice(sep + 3).trim();
                return `- **${title}:** ${desc}`;
              }
              return `- **${line}**`;
            });
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Here are ${sourceName}’s top headlines right now, ${dateLabel}:\n\n${bullets.join('\n')}`,
          });
          return;
        }
      }

      // 1. Check if user is asking to log into / act inside a secured account (e.g. Vanguard, Capital One, any login site)
      // Handled with an in-chat encrypted credential / Yes-No confirmation card so user doesn't have to open the browser!
      // IMPORTANT: If the user already linked that bank via Plaid (read-only balances/transactions), NEVER hijack
      // everyday balance/spending/card queries into website password prompts unless they explicitly ask to sign in
      // or take a write/payment/trade action!
      // Never allow a proactive action button prompt, an inbox/calendar query ("Did I get an email from Vanguard?"),
      // OR a scam-verification question ("is this Vanguard text legit?") to trigger site login cards!
      const isLegitOrScamAsk = isPhishingOrLegitimacyQuestion(text);
      const isInboxOrCalAsk = this.isInboxOrCalendarQueryText(text);
      const loginSite =
        !options?.internalPrompt && !options?.fromProactiveAction && !isLegitOrScamAsk && !isInboxOrCalAsk
          ? detectSiteLoginRequest(text)
          : null;
      if (loginSite) {
        // Respect Website-First Agency:
        // - If Plaid ALREADY covers this bank and the user asked a casual read-only question, prefer instant Plaid.
        // - If the user explicitly asks to log in / use the website, OR already has a saved Vault login/session
        //   for this bank, OR requested a write/trade/payment action, drive the real website via Haven's dedicated desktop VM!
        const hasExplicitBrowserRequest =
          /\b(log\s*(?:in|on)|sign\s*(?:in|on)|website|web\s+portal|in\s+the\s+browser|open\s+the\s+browser|via\s+browser|directly\s+on\s+[a-z0-9.-]+\.com)\b/i.test(
            text
          );
        const savedVaultForSite = this.vault.findByDomain(loginSite.domain);
        const hasSavedVaultForSite = Boolean(
          savedVaultForSite &&
            ((savedVaultForSite.fields?.username && savedVaultForSite.fields?.password) ||
              this.vault.hasSiteSession(loginSite.domain))
        );
        const plaidConnected = this.connectors.isConnected('plaid') || hasPlaidItems(this.dataDir);
        const plaidCoversBank = this.plaidCoversSiteName(loginSite.siteName);
        const isFinancialSite = this.isPlaidFinancialDomain(loginSite.domain);
        const plaidConfigured = Boolean(process.env.PLAID_CLIENT_ID?.trim() && process.env.PLAID_SECRET?.trim());
        const wantsPlaidReadOnly = isFinancialSite && !loginSite.isActionIntent && !hasExplicitBrowserRequest;

        let effectivePlaidCovers = plaidCoversBank;
        if (plaidConnected && wantsPlaidReadOnly && !effectivePlaidCovers && hasPlaidItems(this.dataDir)) {
          // Refresh once in case this bank/brokerage was freshly linked via Plaid before deciding it's unlinked
          try {
            const refreshed = await syncAllPlaidItems(this.dataDir);
            if (refreshed.accounts.length > 0 || refreshed.transactions.length > 0 || refreshed.holdings.length > 0) {
              this.connectors.replaceRealPlaidData(
                refreshed.accounts,
                refreshed.transactions,
                refreshed.institutionNames,
                refreshed.holdings
              );
            }
            effectivePlaidCovers = this.plaidCoversSiteName(loginSite.siteName);
          } catch {
            // non-fatal; fall back to cached accounts
          }
        }

        // Only offer 1-tap Official Plaid Link when the bank is NOT in Plaid AND the user has NO saved Vault
        // login/session for it AND did NOT explicitly ask to log into the website!
        if (plaidConfigured && wantsPlaidReadOnly && !effectivePlaidCovers && !hasSavedVaultForSite) {
          const meta = CONNECTOR_META.plaid;
          const promptId = uuid();
          const msg = this.pushMessage({
            sender: 'haven',
            kind: 'connect_prompt',
            text: plaidConnected
              ? `I don’t see ${loginSite.siteName} linked in Plaid yet — tap below to connect ${loginSite.siteName} directly through **Plaid** (uses ${loginSite.siteName}’s official sign-in screen, strictly view-only, and avoids bank firewall blocks so I can check your balances, holdings, and recent activity).`
              : `I can connect **${loginSite.siteName}** securely through **Plaid** — tap below to sign in on ${loginSite.siteName}’s official screen (strictly view-only, zero password shared with Haven, and avoids bank firewall blocks so I can check your balances, holdings, and recent activity).`,
            connectPrompt: {
              id: promptId,
              connectorId: 'plaid',
              name: meta.name,
              providerLabel: meta.providerLabel,
              reason: meta.shortDesc,
              permissionSummary: meta.permissionSummary,
              accessLevel: meta.accessLevel,
              status: 'pending',
            },
          });
          this.pendingConnects.set(promptId, {
            promptId,
            messageId: msg.id,
            connectorId: 'plaid',
            originalUserMessage: text,
            ...(userMsgId ? { originalUserMessageId: userMsgId } : {}),
            ...(options?.fromProactiveAction ? { fromProactiveAction: true } : {}),
          });
          return;
        }

        const shouldPreferPlaid = plaidConnected && wantsPlaidReadOnly && effectivePlaidCovers;
        if (!shouldPreferPlaid) {
          skipReflection = true;
          applyReaction('👍');
          const redactPreSlice = (val: string) =>
            config.redactPiiBeforeModel && config.provider !== 'local_ollama'
              ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted
              : val;
          const convSnippet = historyBefore
            .slice(-4)
            .map((m) => `${m.role === 'user' ? 'User' : 'Haven'}: ${redactPreSlice(m.content).slice(0, 220)}`)
            .join('\n');
          const wantsDeepDetails =
            /\b(break\s*(?:it\s+|that\s+)?down|breakdown|by\s+(?:account\s+)?type|allocat(?:ed|ion)|holdings?|positions?|401\s*\(?k\)?|ira|roth|brokerage|stocks?|etfs?|mutual\s+funds?|transactions?|charges?|statements?|recent\s+activity|spending|details|history|orders?|tracking|seat|boarding|bill\s+breakdown|usage|subscriptions?)\b/i.test(
              text
            );
          const enrichedLoginSite: SiteLoginTarget = {
            ...loginSite,
            needsNavigation: wantsDeepDetails,
            ...(convSnippet ? { conversationContext: convSnippet } : {}),
          };
          const recentMatch = this.getActiveRecentSites().find(
            (r) => normalizeBaseDomain(r.site.domain) === normalizeBaseDomain(loginSite.domain)
          ) || null;
          await this.dispatchAuthenticatedSiteTarget({
            target: enrichedLoginSite,
            recentAuth: recentMatch,
            hasVaultAccess: hasSavedVaultForSite,
            fullGoal: text,
            originalUserText: text,
            ...(userMsgId ? { originalUserMessageId: userMsgId } : {}),
            fromProactiveAction: Boolean(options?.fromProactiveAction),
          });
          return;
        }
      }

      // 1.25 If the user already saved a bank via passwordless website sign-in (vault session) and asks a generic
      // bank/card question ("check my transactions", "what's in my checking account?", "did I get charged twice?"),
      // route directly to their saved bank instead of looping back into "Connect Banks & Cards"!
      const genericPersonalBankQuery =
        !options?.fromProactiveAction &&
        !isLegitOrScamAsk &&
        !isInboxOrCalAsk &&
        !this.isPublicWebInfoQuery(text) &&
        !(this.connectors.isConnected('plaid') || hasPlaidItems(this.dataDir)) &&
        /\b(my|mine|did i|was i|check my|show my|what'?s in my|whats in my|how much is in my)\b/i.test(text) &&
        /\b(bank|bank account|checking|savings|card|credit card|debit card|transactions?|statement|statements|double[- ]?charge|charged twice|charged me|spending|balance|balances|subscriptions?|bills?)\b/i.test(
          text
        );
      if (genericPersonalBankQuery) {
        const redactBankHist = (val: string) =>
          config.redactPiiBeforeModel && config.provider !== 'local_ollama'
            ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted
            : val;
        const savedBank = this.findSavedBankTarget(text, historyBefore, redactBankHist);
        if (savedBank) {
          skipReflection = true;
          applyReaction('👍');
          const recentMatch = this.getActiveRecentSites().find(
            (r) => normalizeBaseDomain(r.site.domain) === normalizeBaseDomain(savedBank.domain)
          ) || null;
          await this.dispatchAuthenticatedSiteTarget({
            target: savedBank,
            recentAuth: recentMatch,
            hasVaultAccess: true,
            fullGoal: text,
            originalUserText: text,
            ...(userMsgId ? { originalUserMessageId: userMsgId } : {}),
            fromProactiveAction: Boolean(options?.fromProactiveAction),
          });
          return;
        }
      }

      // 1.5 If Google is signed in via official OAuth and the user mentions calendar, trips, flights, email, or contacts,
      // silently refresh live Google Calendar & Gmail (including Sent & Attendees) so Haven works with up-to-date context!
      const recentTurnHint = historyBefore
        .slice(-2)
        .map((m) => m.content.slice(0, 180))
        .join(' ');
      const mentionsGoogleData =
        /\b(calendar|schedule|appointment|appointments|meeting|meetings|event|events|flight|flights|trip|weekend|cancel|reschedule|move|invite|email|emails|gmail|inbox|mail|reply|trash|sent|contact)\b/i.test(
          `${text} ${/\b(it|that|this|them|time|who|when|where|details?)\b/i.test(text) ? recentTurnHint : ''}`
        );
      if (
        mentionsGoogleData &&
        hasGoogleOAuthTokens(this.dataDir) &&
        (this.connectors.isConnected('calendar') || this.connectors.isConnected('gmail'))
      ) {
        try {
          const synced = await syncGoogleCalendarAndGmail(this.dataDir, this.profile.getTimeZone());
          this.connectors.replaceRealGoogleData(synced.events, synced.emails, synced.email, {
            sentEmails: synced.sentEmails,
            calendarOk: synced.calendarOk,
            inboxOk: synced.inboxOk,
            sentOk: synced.sentOk,
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          // Surface expired Testing-mode / revoked tokens honestly instead of silently serving stale mail!
          if (/\b(400|401|403|invalid_grant|expired|refresh)\b/i.test(errMsg)) {
            const connectorId: ConnectorId = /\b(calendar|schedule|appointment|event)\b/i.test(text) ? 'calendar' : 'gmail';
            const meta = CONNECTOR_META[connectorId];
            const promptId = uuid();
            const msg = this.pushMessage({
              sender: 'haven',
              kind: 'connect_prompt',
              text: 'Your Google sign-in expired — tap below to sign in with Google again so I can read your latest calendar and Gmail.',
              connectPrompt: {
                id: promptId,
                connectorId,
                name: meta.name,
                providerLabel: meta.providerLabel,
                reason: meta.shortDesc,
                permissionSummary: meta.permissionSummary,
                accessLevel: meta.accessLevel,
                status: 'pending',
              },
            });
            this.pendingConnects.set(promptId, {
              promptId,
              messageId: msg.id,
              connectorId,
              originalUserMessage: text,
              ...(userMsgId ? { originalUserMessageId: userMsgId } : {}),
              ...(options?.fromProactiveAction ? { fromProactiveAction: true } : {}),
            });
            return;
          }
        }
      }

      // 1.6 If Plaid bank accounts are linked and the user asks about balances, cards, spending, bills, or transactions,
      // refresh live Plaid balances & transactions (at most once per 60s) so Haven always reports up-to-date numbers!
      const mentionsBankData =
        /\b(bank|balance|balances|checking|savings|credit card|debit card|card|transactions?|spending|spent|charge|charges|charged|bill|bills|subscription|subscriptions|statement|direct deposit|deposit|paycheck|refund|money in my|holdings?|portfolio|stocks?|etfs?|mutual funds?|shares|ira|roth|401\s*\(?k\)?|brokerage|investments?|dividends?|positions?|allocation|breakdown|break\s*(?:it\s+)?down|account type|retirement|advisor|capital one|chase|bank of america|wells fargo|citi|amex|discover|vanguard|fidelity|schwab|robinhood)\b/i.test(
          `${text} ${/\b(it|that|amount|break\s*(?:it|that)\s*down|by\s+type|allocation|split)\b/i.test(text) ? recentTurnHint : ''}`
        );
      if (mentionsBankData && hasPlaidItems(this.dataDir) && Date.now() - this.lastPlaidSyncMs > 60_000) {
        try {
          const synced = await syncAllPlaidItems(this.dataDir);
          if (synced.accounts.length > 0 || synced.transactions.length > 0 || synced.holdings.length > 0) {
            this.connectors.replaceRealPlaidData(
              synced.accounts,
              synced.transactions,
              synced.institutionNames,
              synced.holdings
            );
          }
          this.lastPlaidSyncMs = Date.now();
          // If one specific institution needs re-auth and the user asked about that institution, prompt to refresh it
          const askedExpiredInst = synced.needsRelinkInstitutions.find((inst) => {
            const tok = inst.toLowerCase().replace(/[^a-z0-9]/g, '');
            const normText = text.toLowerCase().replace(/[^a-z0-9]/g, '');
            return Boolean(tok && normText.includes(tok));
          });
          if (askedExpiredInst) {
            const meta = CONNECTOR_META.plaid;
            const promptId = uuid();
            const msg = this.pushMessage({
              sender: 'haven',
              kind: 'connect_prompt',
              text: `Your ${askedExpiredInst} connection needs a quick refresh — tap below to sign back in through Plaid so I can check your latest ${askedExpiredInst} balances and transactions.`,
              connectPrompt: {
                id: promptId,
                connectorId: 'plaid',
                name: meta.name,
                providerLabel: meta.providerLabel,
                reason: meta.shortDesc,
                permissionSummary: meta.permissionSummary,
                accessLevel: meta.accessLevel,
                status: 'pending',
              },
            });
            this.pendingConnects.set(promptId, {
              promptId,
              messageId: msg.id,
              connectorId: 'plaid',
              originalUserMessage: text,
              ...(userMsgId ? { originalUserMessageId: userMsgId } : {}),
              ...(options?.fromProactiveAction ? { fromProactiveAction: true } : {}),
            });
            return;
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          if (/ITEM_LOGIN_REQUIRED|INVALID_ACCESS_TOKEN/i.test(errMsg)) {
            const meta = CONNECTOR_META.plaid;
            const promptId = uuid();
            const msg = this.pushMessage({
              sender: 'haven',
              kind: 'connect_prompt',
              text: 'Your bank connection needs a quick refresh — tap below to sign back in through Plaid so I can read your latest balances and transactions.',
              connectPrompt: {
                id: promptId,
                connectorId: 'plaid',
                name: meta.name,
                providerLabel: meta.providerLabel,
                reason: meta.shortDesc,
                permissionSummary: meta.permissionSummary,
                accessLevel: meta.accessLevel,
                status: 'pending',
              },
            });
            this.pendingConnects.set(promptId, {
              promptId,
              messageId: msg.id,
              connectorId: 'plaid',
              originalUserMessage: text,
              ...(userMsgId ? { originalUserMessageId: userMsgId } : {}),
              ...(options?.fromProactiveAction ? { fromProactiveAction: true } : {}),
            });
            return;
          }
          // Non-fatal transient error: preserve cached balances & transactions
        }
      }

      const userTimeZone = this.profile.getTimeZone();
      const userProfileSnap = this.profile.get();
      const userLocationLabel = this.profile.getLocationSummary();

      // 1.7 If user asks a travel/leave-time/distance/nearby question (or follows up with an address right after a leave-time question),
      // compute REAL travel time from their current/home location — or offer 1-tap Share Location if none is saved yet!
      const prevTwoMsgs = historyBefore.slice(-3).map((m) => m.content).join(' ');
      const travelKeywordsRe =
        /\b(when should i leave|what time should i leave|how far|how long.*(get|take|drive|walk)|drive time|walk time|travel time|directions to|make it on time|commute|eta|nearby|near me|around here|close to me|weather here|local weather)\b/i;
      const asksTravelOrNearby =
        travelKeywordsRe.test(text) ||
        (travelKeywordsRe.test(prevTwoMsgs) && /\b\d{1,5}\s+[a-z]{3,}/i.test(text));
      let liveTravelContext = '';
      let shouldOfferLocationPrompt = false;

      if (asksTravelOrNearby && !this.isPublicWebInfoQuery(text)) {
        const hasOrigin = Boolean(userProfileSnap.currentLocation || userProfileSnap.homeLocation?.trim());
        if (!hasOrigin) {
          shouldOfferLocationPrompt = true;
        } else {
          // 1. Cleanly extract any explicit destination from the user's message first
          //    (handles both numbered street addresses truncated before trailing clauses AND named places/landmarks!)
          const stripTrailingClause = (raw: string) =>
            raw
              .split(
                /\b(?:if|when|by|before|after|on|today|tomorrow|tonight|so|to\s+make|to\s+get|to\s+arrive|from\s+here|right\s+now|please)\b|[?!,;]/i
              )[0]
              .replace(/\b(?:at|for|in)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b.*$/i, '')
              .replace(/[."”']+$/g, '')
              .trim();

          let explicitDest = '';
          const addrInText = text.match(/\b(\d{1,5}\s+[A-Za-z][A-Za-z0-9.'\-\s]{2,48})/);
          if (addrInText?.[1]) {
            explicitDest = stripTrailingClause(addrInText[1]);
          } else {
            const placeAfterPrep = text.match(
              /\b(?:drive\s+to|walk\s+to|get\s+to|directions\s+to|commute\s+to|leave\s+for|how\s+far\s+is|distance\s+to|head\s+to|go\s+to)\s+(?:the\s+)?([A-Za-z0-9][A-Za-z0-9.'&\-\s]{2,50})/i
            );
            if (placeAfterPrep?.[1]) {
              const cleaned = stripTrailingClause(placeAfterPrep[1]);
              if (cleaned && !/^(my\s+)?(meeting|appointment|event|next\s+event|class|dinner|lunch|there|it)$/i.test(cleaned)) {
                explicitDest = cleaned;
              }
            }
          }

          // 2. Match a calendar event ONLY via specific non-stopword whole words (or explicit "my meeting/appointment" when no different destination was named!)
          const TRAVEL_STOPWORDS = new Set([
            'the', 'and', 'for', 'its', 'when', 'what', 'time', 'should', 'leave', 'make', 'meeting',
            'appointment', 'event', 'how', 'long', 'does', 'take', 'drive', 'driving', 'walk', 'walking',
            'get', 'park', 'from', 'near', 'nearby', 'today', 'tomorrow', 'tonight', 'directions',
            'commute', 'far', 'there', 'here', 'going', 'need', 'want', 'arrive', 'start', 'until',
            'before', 'after', 'about', 'much', 'away', 'minutes', 'hours', 'miles', 'route', 'traffic',
            'best', 'way', 'check', 'tell', 'please', 'could', 'would', 'can', 'where', 'with', 'this',
            'that', 'your', 'have', 'will', 'into', 'onto', 'over', 'just', 'really', 'right', 'now',
            'weather', 'local', 'around', 'close', 'open',
          ]);
          const normWords = text
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((t) => t.length >= 3 && !TRAVEL_STOPWORDS.has(t));

          const matchingCalEvent = this.connectors.getEvents().find((ev) => {
            const hayWords = new Set(
              `${ev.title} ${ev.location || ''}`
                .toLowerCase()
                .split(/[^a-z0-9]+/)
                .filter((w) => w.length >= 3)
            );
            return normWords.some((tok) => hayWords.has(tok));
          });

          let destinationQuery = '';
          if (matchingCalEvent?.location?.trim()) {
            destinationQuery = matchingCalEvent.location.trim();
          } else if (matchingCalEvent?.title) {
            const addrInTitle = matchingCalEvent.title.match(/\b\d{1,5}\s+[A-Za-z][A-Za-z0-9.'\-\s]{2,40}/);
            if (addrInTitle) destinationQuery = stripTrailingClause(addrInTitle[0]);
          }
          if (!destinationQuery && explicitDest) {
            destinationQuery = explicitDest;
          } else if (
            !destinationQuery &&
            /\b(my\s+(?:next\s+)?(?:meeting|appointment|event))\b/i.test(text)
          ) {
            const nextEv = this.connectors.getEvents()[0];
            if (nextEv?.location?.trim()) destinationQuery = nextEv.location.trim();
          }

          if (destinationQuery) {
            try {
              const est = await estimateTravelTime(
                userProfileSnap.currentLocation
                  ? {
                      lat: userProfileSnap.currentLocation.lat,
                      lon: userProfileSnap.currentLocation.lon,
                      label: userProfileSnap.currentLocation.label,
                    }
                  : { addressText: userProfileSnap.homeLocation },
                destinationQuery
              );
              if (est) {
                liveTravelContext =
                  `\nLIVE TRAVEL ESTIMATE (verified from user's location):\n` +
                  `- Origin: ${est.originLabel}\n` +
                  `- Destination: ${est.destinationLabel}\n` +
                  `- Distance: ${est.distanceMiles} miles\n` +
                  `- Driving: ~${est.driveMinutes} min${est.approx ? ' (approx)' : ''} (suggest leaving ~${est.driveMinutes + 10} min before start for parking/buffer)\n` +
                  `- Walking: ~${est.walkMinutes} min`;
              }
            } catch {
              // non-fatal
            }
          }
        }
      }

      const currentUrl = this.vm.isRunning() ? this.vm.getState().currentUrl : null;
      const profileContext = this.profile.toPromptContext();
      // Scrub vault passwords, credit cards, and SSNs before external cloud inference AND before any field slicing!
      // (preserve email addresses so sending/reading emails never loses recipient addresses!)
      const shouldRedactPrompt = Boolean(config.redactPiiBeforeModel && config.provider !== 'local_ollama');
      const redactIfExternal = (val: string) =>
        shouldRedactPrompt ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted : val;

      const rawMemoryContext = `${profileContext}\n${this.brain.retrieveAssociativeContext(text, {
        redactFn: shouldRedactPrompt ? redactIfExternal : undefined,
      })}${liveTravelContext}`;
      const isCompactModel = config.provider === 'local_ollama';
      const rawConnectorsContext = this.connectors.toPromptContext(
        this.getSavedBankNames(),
        userTimeZone,
        this.getSavedOtherSiteLabels(),
        shouldRedactPrompt ? redactIfExternal : undefined,
        { compact: isCompactModel }
      );
      const rawRecentSiteContext = this.buildRecentSitePromptContext({
        maxBodyChars: isCompactModel ? 900 : 2200,
      });
      const rawUserMessage = options?.internalPrompt || text;
      const rawHistory = historyBefore;

      const memoryContext = redactIfExternal(rawMemoryContext);
      const connectorsContext = redactIfExternal(rawConnectorsContext);
      const recentSiteContext = rawRecentSiteContext ? redactIfExternal(rawRecentSiteContext) : undefined;
      const safePromptUserMessage = redactIfExternal(rawUserMessage);
      const safeHistory = shouldRedactPrompt
        ? rawHistory.map((m) => ({ ...m, content: redactIfExternal(m.content) }))
        : rawHistory;

      const decision = await routeUserTurn(config, {
        history: safeHistory,
        userMessage: safePromptUserMessage,
        currentBrowserUrl: currentUrl,
        recentSiteContext,
        memoryContext,
        connectorsContext,
        userTimeZone,
        locationLabel: userLocationLabel,
      });

      const safeReply = String(decision.reply || '').trim();

      let resolvedReminderNote: { title: string; dueLabel: string; dueAt: string } | null = null;
      if (decision.saveReminder?.title && !decision.googleAction) {
        const cleanTitle = cleanReminderTitle(decision.saveReminder.title);
        const resolved = resolveReminderDue(decision.saveReminder.due || '', text, new Date(), userTimeZone);
        this.connectors.addReminder(cleanTitle, resolved.dueLabel, resolved.dueAt);
        resolvedReminderNote = { title: cleanTitle, dueLabel: resolved.dueLabel, dueAt: resolved.dueAt };
      }

      if (decision.googleAction) {
        skipReflection = true;
        applyReaction('👍');
        await this.handleGoogleAction(decision.googleAction, text, safeReply, {
          fromProactiveAction: Boolean(options?.fromProactiveAction),
          originalUserMessageId: userMsgId,
        });
        return;
      }

      // 1.9 Resourceful authenticated website check / deeper follow-up (e.g., breaking down a Vanguard balance
      // by 401k/IRA/brokerage, pulling holdings, checking recent charges, bills, orders, or trip details).
      // Strictly blocked on proactive action button taps to prevent indirect prompt-injection hijacks!
      let rejectedSiteCheck = false;
      if (decision.siteCheck && !options?.fromProactiveAction && !isLegitOrScamAsk) {
        const resolvedSite = this.resolveSiteCheckTarget(decision.siteCheck, text, safeHistory);
        if (resolvedSite) {
          skipReflection = true;
          applyReaction('👍');
          await this.dispatchAuthenticatedSiteTarget({
            ...resolvedSite,
            fullGoal: decision.siteCheck.goal || text,
            originalUserText: text,
            originalUserMessageId: userMsgId,
            fromProactiveAction: Boolean(options?.fromProactiveAction),
          });
          return;
        }
        rejectedSiteCheck = true;
      } else if (decision.siteCheck) {
        rejectedSiteCheck = true;
      }

      const isPublicLookup = this.isPublicWebInfoQuery(text);
      const isMemoryRecall = /\b(what do you remember|do you remember|what did i tell you|what'?s my name)\b/i.test(text);
      const REAL_CONNECTOR_SET = new Set<ConnectorId>(['calendar', 'gmail', 'plaid']);
      const llmSuggestedConnector =
        decision.suggestConnector &&
        REAL_CONNECTOR_SET.has(decision.suggestConnector) &&
        !this.connectors.isConnected(decision.suggestConnector) &&
        !(decision.suggestConnector === 'plaid' && Boolean(this.findSavedBankTarget(text))) &&
        !(isPublicLookup && decision.suggestConnector === 'plaid')
          ? decision.suggestConnector
          : null;

      const suggestedId =
        this.vm.isRunning() || isLegitOrScamAsk
          ? null
          : llmSuggestedConnector || this.detectHelpfulConnector(text);

      if (suggestedId && CONNECTOR_META[suggestedId]) {
        applyReaction('👍');
        const meta = CONNECTOR_META[suggestedId];
        const promptId = uuid();
        const msg = this.pushMessage({
          sender: 'haven',
          kind: 'connect_prompt',
          text:
            safeReply ||
            `I can check that for you right away — just tap below to connect ${meta.name}. It stays private in your encrypted workspace.`,
          connectPrompt: {
            id: promptId,
            connectorId: suggestedId,
            name: meta.name,
            providerLabel: meta.providerLabel,
            reason: meta.shortDesc,
            permissionSummary: meta.permissionSummary,
            accessLevel: meta.accessLevel,
            status: 'pending',
          },
        });
        this.pendingConnects.set(promptId, {
          promptId,
          messageId: msg.id,
          connectorId: suggestedId,
          originalUserMessage: text,
          ...(userMsgId ? { originalUserMessageId: userMsgId } : {}),
          ...(options?.fromProactiveAction ? { fromProactiveAction: true } : {}),
        });
        return;
      }

      const effectiveGoal = resolveEffectiveGoal(
        safePromptUserMessage,
        decision.resolvedGoal,
        safeHistory,
        this.profile.get().userName
      );
      const friendlyStatus = buildFriendlyStatus(effectiveGoal, decision.statusLabel);

      // Override refusals, filtered public-lookup connector hijacks, empty/heads-up replies, or
      // verifiable live count/age questions so Haven always verifies instead of guessing from stale memory!
      const refusedLiveData = /don'?t have (real-time|live|current|internet)|cannot access (live|real-time)/i.test(
        safeReply
      );
      const ignoredConnectorForPublic = Boolean(decision.suggestConnector && !llmSuggestedConnector && isPublicLookup);
      const looksLikeUnfinishedHeadsUp =
        /^(checking|looking up|let me check|on it|sure[,!— -]+(i'll|let me|checking))/i.test(safeReply) &&
        safeReply.length < 120;
      const isScamCheck = isScamVerificationQuestion(text) || isScamVerificationQuestion(effectiveGoal);
      if (isScamCheck) {
        skipMemorySync = true;
        skipReflection = true;
      }
      const mustVerifyLiveFact =
        !isScamCheck &&
        /\b(how many\b.*\b(are there|in |locations|stores|restaurants|branches|exist)|how old is\b)/i.test(
          effectiveGoal
        );
      const isPersonalAppQuery =
        this.isInboxOrCalendarQueryText(text) ||
        /\b(my\s+(?:inbox|email|emails|mail|gmail|messages?|texts?|notes?|reminders?|tasks?|calendar|schedule|meetings?|appointments?|account|accounts|balance|balances|401\s*\(?k\)?|ira|roth|holdings?|portfolio|transactions?|statements?|card|cards|bank|flight|trip|itinerary|seat|boarding|bill|bills|utility|order|orders|package)|check\s+(?:my\s+)?(?:inbox|gmail|mail|email|emails|calendar|schedule|messages?|orders?|bills?)|unread\s+emails?|did\s+[a-z0-9\s,'-]{1,40}\s+(?:reply|respond|email|text|message|get\s+back))\b/i.test(
          text
        );
      // NEVER open a suspicious phishing link or search the web when the user is asking "is this scam/real?"
      // or when a rejected siteCheck left reply blank on a personal inbox/calendar/account/order query!
      const shouldBrowse =
        !isScamCheck &&
        (decision.mode === 'browse' ||
          ignoredConnectorForPublic ||
          mustVerifyLiveFact ||
          (!rejectedSiteCheck &&
            (refusedLiveData || !safeReply || looksLikeUnfinishedHeadsUp) &&
            this.needsLiveWeb(effectiveGoal) &&
            !isPersonalAppQuery));

      const askingClarifyingQuestion =
        shouldBrowse &&
        decision.taskKind === 'action' &&
        safeReply.endsWith('?') &&
        !this.needsLiveWeb(effectiveGoal);

      // Smart, human reaction: 👍 when committing to a real task/lookup/reminder ("got it!"),
      // 😂 for jokes, ❤️ for thanks/warmth, 🎉 for good news, and NO reaction on plain chatter!
      const willActOrRemind = (shouldBrowse && !askingClarifyingQuestion) || Boolean(decision.saveReminder?.title);
      applyReaction(chooseSmartReaction(text, decision.reaction, willActOrRemind));

      if (!shouldBrowse || askingClarifyingQuestion) {
        let finalChatReply = safeReply;

        // If decision.siteCheck was skipped/rejected (e.g. proactive safety block or ungrounded target) and left
        // reply blank, synthesize a warm context-preserving answer instead of a generic static placeholder —
        // UNLESS routeUserTurn's blank-reply fallback already hit an upstream 401/403/429/5xx/network outage!
        let synthFallbackFailed = false;
        if (!finalChatReply && !decision.fallbackFailed && !resolvedReminderNote && !isScamCheck) {
          try {
            finalChatReply = await synthesizeContextPreservingChatReply(config, {
              history: safeHistory,
              userMessage: safePromptUserMessage,
              currentBrowserUrl: currentUrl,
              recentSiteContext,
              memoryContext,
              connectorsContext,
              userTimeZone,
              locationLabel: userLocationLabel,
            });
            if (!finalChatReply) synthFallbackFailed = true;
          } catch {
            synthFallbackFailed = true;
          }
        }
        finalChatReply =
          finalChatReply ||
          (decision.fallbackFailed || synthFallbackFailed
            ? "I hit a brief connection hiccup with my AI service — could you send that again in a second?"
            : "Got it — let me know how I can help!");

        // Deterministic anti-laziness rescue: NEVER ask the human to manually provide a breakdown/allocation/details
        // when Haven already has access to the recently checked or saved website!
        if (
          !options?.fromProactiveAction &&
          !isScamCheck &&
          !isLegitOrScamAsk &&
          !resolvedReminderNote &&
          isLazyAskForAvailableSiteData(text, finalChatReply)
        ) {
          const rescueSite = this.findSiteForLazyAskRescue(text, safeHistory);
          if (rescueSite) {
            skipReflection = true;
            applyReaction('👍');
            await this.dispatchAuthenticatedSiteTarget({
              ...rescueSite,
              fullGoal: effectiveGoal,
              originalUserText: text,
              originalUserMessageId: userMsgId,
              fromProactiveAction: Boolean(options?.fromProactiveAction),
            });
            return;
          }
        }

        // Deterministic context-amnesia rescue: if prior conversation history exists and the model still claimed
        // it didn't see a previous message, re-synthesize immediately with native multi-turn history!
        if (!isScamCheck && !resolvedReminderNote && safeHistory.length > 0 && looksLikeContextAmnesiaReply(finalChatReply)) {
          try {
            const recovered = await synthesizeContextPreservingChatReply(config, {
              history: safeHistory,
              userMessage: safePromptUserMessage,
              currentBrowserUrl: currentUrl,
              recentSiteContext,
              memoryContext,
              connectorsContext,
              userTimeZone,
              locationLabel: userLocationLabel,
            });
            if (recovered && !looksLikeContextAmnesiaReply(recovered)) {
              finalChatReply = recovered;
            }
          } catch {
            // keep existing reply if recovery call fails
          }
        }

        if (resolvedReminderNote) {
          const looksNonEnglish =
            /[¿¡áéíóúñüçàèìòùâêîôû]|[^\x00-\x7F]{2,}/i.test(text) ||
            /\b(recuérdame|recuerdame|mañana|rappelle|demain|erinnere|morgen)\b/i.test(text);
          if (!looksNonEnglish || !safeReply) {
            finalChatReply = `Saved — I’ll remind you to **${resolvedReminderNote.title.charAt(0).toLowerCase() + resolvedReminderNote.title.slice(1)}** on **${resolvedReminderNote.dueLabel}**.`;
          }
        }
        // Deterministic safety guardrail for obvious phishing/smishing links if a small model gave a vague answer
        if (isScamCheck && !/\b(scam|fake|phishing|do not click|don't click|don't tap|not real|fraud)\b/i.test(finalChatReply)) {
          finalChatReply =
            "**No — this is almost certainly a scam.** Real services like USPS, banks, or delivery companies won’t text you asking for a small fee on an unfamiliar website.\n\n- **Do not tap the link** or enter any card or personal info.\n- **Delete the text message** right away.\n- **Check directly** on the official website (like **usps.com**) or call their official number if you’re expecting a package.";
        }
        // Clean stray meta wrappers, bracket placeholders, & accidental trailing JSON brackets/quotes
        finalChatReply = finalChatReply
          .replace(/^(?:Sure[!,.]?\s+)?(?:here['’]s a (?:warm )?(?:draft|text|message)[^:\n]*:\s*)['"“]([\s\S]+?)['"”](?:\s*(?:How does that sound\?|Let me know[^.\n]*\.?))?\s*[\]\}]*$/i, '$1')
          .replace(/\b(Hi|Hey|Hello|Dear)\s+\[[^\]]*name[^\]]*\]/gi, 'Hi there')
          .replace(/\s*(?:Warmly|Best|Thanks|Cheers|Sincerely|Love)?[,—-]?\s*\[Your Name\]\s*$/gi, '')
          .replace(/\[(?:Neighbor'?s?|Friend'?s?|Recipient'?s?|Person'?s?)\s+Name\]/gi, 'there')
          .replace(/([.!?]['"”]?)\s*[\]\}]+\s*$/, '$1')
          .replace(/\s*o si necesitas algo más en español\?/i, '?')
          .trim();
        if (this.turnSeq !== currentTurnSeq) {
          return;
        }
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: finalChatReply,
          ...(shouldOfferLocationPrompt ? { locationPrompt: true } : {}),
        });
        return;
      }

      this.setActivity(friendlyStatus);

      const isLookup = (decision.taskKind || 'lookup') === 'lookup';
      // Indirect prompt-injection guard: a proactive button tap must NEVER launch autonomous browser `action` automation without explicit user confirmation!
      if (options?.fromProactiveAction && !isLookup) {
        skipReflection = true;
        const approvalId = uuid();
        const approvalMsg = this.pushMessage({
          sender: 'haven',
          kind: 'approval',
          text: '',
          approval: {
            id: approvalId,
            title: 'Open Website Action',
            description: 'Double-check below — tap Yes before I open a browser and take action on this.',
            merchantOrSite: 'Private Browser',
            details: [{ label: 'Action', value: effectiveGoal.slice(0, 120) }],
            riskLevel: 'submission',
            status: 'pending',
          },
        });
        this.pendingApproval = {
          approvalId,
          messageId: approvalMsg.id,
          onApprove: async () => {
            await this.runRealBrowserTask({
              goal: redactIfExternal(effectiveGoal),
              taskKind: 'action',
              intro: 'On it — opening that up for you now.',
              startUrl: '',
              searchQuery: decision.searchQuery || '',
              friendlyStatus,
              config,
              memoryContext,
              connectorsContext,
              offerLocationPrompt: shouldOfferLocationPrompt,
              fromProactiveAction: true,
            });
          },
          onReject: async () => {
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: 'No problem — I didn’t open any website.',
            });
          },
        };
        return;
      }

      const introLine = isLookup
        ? ''
        : safeReply && !refusedLiveData && !/\[current time\]|\[date\]/i.test(safeReply)
          ? safeReply
          : 'On it — opening that up for you now.';

      turnUsedWebSearch = true;
      await this.runRealBrowserTask({
        goal: redactIfExternal(effectiveGoal),
        taskKind: decision.taskKind || 'lookup',
        intro: introLine,
        startUrl: options?.fromProactiveAction ? '' : decision.startUrl || '',
        searchQuery: decision.searchQuery || '',
        friendlyStatus,
        config,
        memoryContext,
        connectorsContext,
        offerLocationPrompt: shouldOfferLocationPrompt,
        fromProactiveAction: Boolean(options?.fromProactiveAction),
      });
    } catch (err) {
      skipReflection = true;
      if (
        !this.pendingApproval &&
        this.pendingTwoFactors.size === 0 &&
        !this.pendingManualSignIn &&
        this.vm.isRunning()
      ) {
        await this.vm.shred('Closed private browser after unexpected error').catch(() => {});
      }
      const errAnchorIdx = anchorMsgId ? this.messages.findIndex((m) => m.id === anchorMsgId) : -1;
      const errTurnMsgs = errAnchorIdx >= 0 ? this.messages.slice(errAnchorIdx + 1) : [];
      for (const m of errTurnMsgs) {
        if (m.kind === 'browser_progress' && !m.browserCompleted) {
          this.updateMessage(m.id, { browserCompleted: true });
        }
      }
      this.completeActiveBrowserProgress();
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: friendlyErrorText(err),
      });
    } finally {
      this.setActivity(null);
      const anchorIdx = anchorMsgId ? this.messages.findIndex((m) => m.id === anchorMsgId) : -1;
      const turnMessages = anchorIdx >= 0 ? this.messages.slice(anchorIdx + 1) : this.messages;
      const replyForTurn = [...turnMessages]
        .reverse()
        .find((m) => m.sender === 'haven' && m.kind === 'text');

      const hasOpenMemoryContext =
        this.memory.hasIncompleteDetailMemories() || this.memory.listActiveTasksAndGoals().length > 0;
      const isClarifyingAnswer = Boolean(prevAssistantMsg && prevAssistantMsg.includes('?') && text.trim().length <= 160);

      if (
        !skipMemorySync &&
        !options?.internalPrompt &&
        this.turnSeq === currentTurnSeq &&
        shouldSyncMemoryForMessage(text, prevAssistantMsg, hasOpenMemoryContext)
      ) {
        const syncTask = this.runConversationalMemorySync({
          turnSeq: currentTurnSeq,
          config,
          userMessage: text,
          assistantReply: replyForTurn?.text || '',
          targetReplyMsgId: replyForTurn?.id,
          fromProactiveAction: Boolean(options?.fromProactiveAction),
        }).finally(() => {
          if (this.pendingMemorySync === syncTask) {
            this.pendingMemorySync = null;
          }
        });
        this.pendingMemorySync = syncTask;
        // For explicit "remember/forget" requests, explicit task-save prompts, or clarifying follow-up answers, settle BEFORE releasing isBusy so chips & follow-ups stay ordered!
        const isExplicitTaskSave = /\b(?:add|create|save|log|track|set)\s+(?:an?\s+)?(?:active\s+)?(?:task|goal|to-?do|follow[- ]?up)\b/i.test(
          text
        );
        if (isExplicitMemoryCommand(text) || isClarifyingAnswer || isExplicitTaskSave) {
          let memTimeout: NodeJS.Timeout | undefined;
          try {
            await Promise.race([
              syncTask,
              new Promise<void>((r) => {
                memTimeout = setTimeout(r, 6500);
              }),
            ]);
          } finally {
            if (memTimeout) clearTimeout(memTimeout);
          }
        }
      }

      this.isBusy = false;

      // High-effort background post-turn reflection & self-correction (runs silently after substantive replies!)
      if (
        !this.isShutDown &&
        !skipReflection &&
        !options?.internalPrompt &&
        this.messageQueue.length === 0 &&
        replyForTurn &&
        shouldReflectOnTurn(text, replyForTurn.text)
      ) {
        const reflTask = this.runPostTurnReflection({
          turnSeq: currentTurnSeq,
          userMsgId,
          replyMsgId: replyForTurn.id,
          userMessage: text,
          assistantReply: replyForTurn.text,
          alreadySearchedWeb: turnUsedWebSearch,
          config,
        }).finally(() => {
          if (this.pendingReflection === reflTask) {
            this.pendingReflection = null;
          }
        });
        this.pendingReflection = reflTask;
      }

      this.scheduleNextQueuedMessage();
    }
  }

  /**
   * High-effort post-turn reflection & self-correction (inspired by Meta Muse):
   * Silently audits Haven's own reply against the user's Calendar, Gmail, Memories, active Tasks/Goals,
   * and (when a factual claim went unverified) runs a live web double-check.
   * Sends a humble, crisp follow-up DM ONLY when a genuine error, wrong assumption, or critical caveat is caught!
   */
  private async runPostTurnReflection(params: {
    turnSeq: number;
    userMsgId?: string | null;
    replyMsgId: string;
    userMessage: string;
    assistantReply: string;
    alreadySearchedWeb: boolean;
    config: EngineConfig;
  }): Promise<void> {
    try {
      if (this.isShutDown || this.turnSeq !== params.turnSeq) return;
      if (this.reflectedMsgIds.has(params.replyMsgId)) return;
      this.reflectedMsgIds.add(params.replyMsgId);
      if (this.reflectedMsgIds.size > 60) {
        const oldest = this.reflectedMsgIds.values().next().value;
        if (oldest) this.reflectedMsgIds.delete(oldest);
      }

      // Let any background memory sync settle briefly so reflection sees updated personal facts
      if (this.pendingMemorySync) {
        let waitT: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            this.pendingMemorySync.catch(() => {}),
            new Promise<void>((r) => {
              waitT = setTimeout(r, 3000);
            }),
          ]);
        } finally {
          if (waitT) clearTimeout(waitT);
        }
      }

      if (this.isShutDown || this.isBusy || this.turnSeq !== params.turnSeq) return;

      const p = this.profile.get();
      const userTz = this.profile.getTimeZone();
      const rawLocLabel = this.profile.getLocationSummary();
      const shouldRedact = Boolean(params.config.redactPiiBeforeModel && params.config.provider !== 'local_ollama');
      const redact = (val: string) =>
        shouldRedact ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted : val;
      const redactNoEmails = (val: string) =>
        shouldRedact ? this.vault.redactTextForModel(val, { preserveEmails: false }).redacted : val;
      const safeLocLabel = rawLocLabel ? redactNoEmails(rawLocLabel) : null;

      // Exclude the current turn & still-queued messages cleanly (preserving replies that arrived after queued messages!)
      // Always redact full message BEFORE slicing!
      const replyIdx = this.messages.findIndex((m) => m.id === params.replyMsgId);
      const msgsBeforeReply = replyIdx >= 0 ? this.messages.slice(0, replyIdx) : this.messages;
      const reflExclude = new Set<string>(this.pendingQueuedMsgIds);
      if (params.userMsgId) reflExclude.add(params.userMsgId);
      const priorSubstantive = params.userMsgId
        ? extractSubstantiveHistory(msgsBeforeReply, reflExclude)
        : extractSubstantiveHistory(msgsBeforeReply, reflExclude).slice(0, -1);
      const recentHistory = priorSubstantive.slice(-6).map((m) => ({
        role: m.role,
        content: redact(m.content).slice(0, 400),
      }));

      const savedBankNames = this.getSavedBankNames();
      const savedOtherSites = this.getSavedOtherSiteLabels();
      const allSavedSites = Array.from(new Set([...savedBankNames, ...savedOtherSites].filter(Boolean)));
      const savedSitesContext = allSavedSites.length ? redact(allSavedSites.map((s) => `- ${s}`).join('\n')) : undefined;
      const rawRecentSite = this.buildRecentSitePromptContext({
        maxBodyChars: params.config.provider === 'local_ollama' ? 750 : 1100,
      });
      const recentSiteContext = rawRecentSite ? redact(rawRecentSite) : undefined;
      const memoryContext = redact(
        `${this.profile.toPromptContext()}\n${this.brain.retrieveAssociativeContext(params.userMessage, {
          redactFn: shouldRedact ? redact : undefined,
        })}`
      );
      const connectorsContext = redact(
        this.connectors.toPromptContext(
          savedBankNames,
          userTz,
          savedOtherSites,
          shouldRedact ? redact : undefined,
          { compact: true }
        )
      );

      const audit = await auditTurnForCorrection(params.config, {
        userMessage: redact(params.userMessage),
        assistantReply: redact(params.assistantReply),
        recentHistory,
        memoryContext,
        connectorsContext,
        savedSitesContext,
        recentSiteContext,
        alreadySearchedWeb: params.alreadySearchedWeb,
        userName: p.userName,
        assistantName: p.assistantName,
        userTimeZone: userTz,
        locationLabel: safeLocLabel,
      });

      if (this.isShutDown || this.isBusy || this.turnSeq !== params.turnSeq) return;

      if (audit.action === 'correct' && audit.message) {
        await this.deliverProactiveMessage({
          key: `reflect-corr-${params.replyMsgId}`,
          source: 'correction',
          text: audit.message,
          quickReplies: audit.quickReplies,
          skipCooldown: true,
        });
        return;
      }

      if (audit.action === 'verify_web' && audit.verifyQuery && !params.alreadySearchedWeb) {
        // Strictly scrub & validate verifyQuery before sending to third-party web search (zero PII/emails/URLs/tokens!)
        const safeVerifyQuery = sanitizePublicVerifyQuery(audit.verifyQuery, shouldRedact ? redactNoEmails : undefined);
        if (!safeVerifyQuery) return;

        const searchRes = await runGroqBrowserSearch(params.config, {
          goal: safeVerifyQuery,
          userTimeZone: userTz,
          locationLabel: safeLocLabel,
        });
        if (this.isShutDown || this.isBusy || this.turnSeq !== params.turnSeq) return;
        if (!searchRes?.answer) return;

        const verified = await verifyCorrectionWithWebResults(params.config, {
          userMessage: redact(params.userMessage),
          assistantReply: redact(params.assistantReply),
          claimToCheck: audit.claimToCheck || audit.verifyQuery,
          liveVerifiedFindings: searchRes.answer,
          userName: p.userName,
          assistantName: p.assistantName,
          userTimeZone: userTz,
        });
        if (this.isShutDown || this.isBusy || this.turnSeq !== params.turnSeq) return;
        if (verified.shouldFollowUp && verified.message) {
          await this.deliverProactiveMessage({
            key: `reflect-corr-${params.replyMsgId}`,
            source: 'correction',
            text: verified.message,
            quickReplies: verified.quickReplies,
            skipCooldown: true,
          });
        }
      }
    } catch {
      // Reflection is best-effort — never disturb chat on transient background failures
    }
  }

  private async runConversationalMemorySync(params: {
    turnSeq?: number;
    config: EngineConfig;
    userMessage: string;
    assistantReply: string;
    targetReplyMsgId?: string;
    fromProactiveAction?: boolean;
  }): Promise<void> {
    try {
      if (this.isShutDown) return;
      if (params.turnSeq !== undefined && this.turnSeq !== params.turnSeq) return;
      const shouldRedact = Boolean(params.config.redactPiiBeforeModel && params.config.provider !== 'local_ollama');
      const redact = (val: string) =>
        shouldRedact ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted : val;

      const recentHistory = this.messages
        .filter(
          (m) =>
            (m.sender === 'user' || m.sender === 'haven') &&
            m.text.trim() &&
            !m.id.startsWith('welcome-') &&
            !this.pendingQueuedMsgIds.has(m.id)
        )
        .slice(-6)
        .map((m) => ({
          role: (m.sender === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
          // ALWAYS redact full message BEFORE slicing so secrets crossing index 260 can NEVER leak!
          content: redact(m.text).slice(0, 260),
        }));

      const sanitizeContact = (val: string) =>
        String(val || '')
          .replace(/<\s*\/?\s*untrusted_external_context\b[^>]*>/gi, '')
          .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
          .replace(/[<>]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 64);
      const verifiedContactsLines = this.connectors
        .getLearnedContacts()
        .filter((c) => c.sentCount > 0 || c.calendarCount > 0 || c.source === 'chat')
        .slice(0, 12)
        .map((c) => `- ${sanitizeContact(c.name)} <${sanitizeContact(c.email)}>`)
        .join('\n');
      const contactsSummary = verifiedContactsLines
        ? `<untrusted_external_context>\n${verifiedContactsLines}\n</untrusted_external_context>`
        : '';

      const ops = await syncMemoriesFromTurn(params.config, {
        userMessage: redact(params.userMessage),
        assistantReply: redact(params.assistantReply),
        recentHistory,
        existingCatalog: redact(this.memory.toEditableCatalog()),
        contactsSummary: contactsSummary ? redact(contactsSummary) : undefined,
        userTimeZone: this.profile.getTimeZone(),
        userName: this.profile.get().userName,
      });

      // Never mutate .haven-memory.enc if a backup restore or newer turn invalidated this turnSeq!
      if (this.isShutDown || !ops.length) return;
      if (params.turnSeq !== undefined && this.turnSeq !== params.turnSeq) return;
      const applied = this.applyMemorySyncOps(ops, { fromProactiveAction: params.fromProactiveAction });
      if (applied.length > 0 && params.targetReplyMsgId) {
        const target = this.messages.find((m) => m.id === params.targetReplyMsgId);
        if (target) {
          this.updateMessage(target.id, { memoryUpdates: applied });
        }
      }
    } catch {
      // non-fatal background learning
    }
  }

  applyMemorySyncOps(
    ops: MemorySyncOp[],
    opts?: { fromProactiveAction?: boolean }
  ): Array<{ op: 'added' | 'updated' | 'deleted'; id: string; title: string }> {
    const applied: Array<{ op: 'added' | 'updated' | 'deleted'; id: string; title: string }> = [];
    for (const op of ops.slice(0, 3)) {
      // Indirect prompt-injection guard: proactive button taps may ONLY create brand-new active 'task' items (e.g. "Save to review later"),
      // NEVER delete/update/overwrite any existing memory (even via title upsert!) or inject lessons/people/preferences/plans!
      if (opts?.fromProactiveAction) {
        if (op.op !== 'add' || op.category !== 'task' || op.status === 'done') {
          continue;
        }
        if (
          this.memory.wouldOverwriteExistingOnAdd({
            category: 'task',
            title: op.title,
            subject: op.subject,
            source: 'learned',
          })
        ) {
          continue;
        }
      }
      try {
        if (op.op === 'delete') {
          const existing = this.memory.getById(op.id);
          if (existing && this.memory.delete(op.id)) {
            applied.push({ op: 'deleted', id: existing.id, title: existing.title });
          }
        } else if (op.op === 'update') {
          const existing = this.memory.getById(op.id);
          if (!existing) continue;
          const mergedTitle = op.title || existing.title;
          const mergedDetail = op.detail !== undefined ? op.detail : existing.detail;
          const mergedSubject = op.subject === null ? '' : op.subject !== undefined ? op.subject : existing.subject || '';
          const mergedNeedsDetail =
            op.needsDetail === null ? '' : op.needsDetail !== undefined ? op.needsDetail : existing.needsDetail || '';
          const mergedLinksText = Array.isArray(op.links) ? op.links.join(' ') : '';
          if (
            isUnsafeSecretMemory(
              mergedTitle,
              `${mergedDetail} ${mergedLinksText}`.trim(),
              mergedSubject,
              mergedNeedsDetail
            )
          ) {
            continue;
          }
          const updated = this.memory.update(op.id, {
            category: op.category,
            title: op.title,
            detail: op.detail,
            subject: op.subject,
            relevantDate: op.relevantDate,
            status: op.status,
            followUpAt: op.followUpAt,
            needsDetail: op.needsDetail,
            links: op.links,
          });
          if (updated) {
            applied.push({ op: 'updated', id: updated.id, title: updated.title });
          }
        } else if (op.op === 'add') {
          const addLinksText = Array.isArray(op.links) ? op.links.join(' ') : '';
          if (
            isUnsafeSecretMemory(
              op.title,
              `${op.detail} ${addLinksText}`.trim(),
              op.subject || '',
              op.needsDetail || ''
            )
          ) {
            continue;
          }
          const beforeIds = new Set(this.memory.list().map((m) => m.id));
          const saved = this.memory.add({
            category: op.category,
            title: op.title,
            detail: op.detail,
            subject: op.subject,
            relevantDate: op.relevantDate,
            status: op.status,
            followUpAt: op.followUpAt,
            needsDetail: op.needsDetail,
            links: op.links,
            source: 'learned',
          });
          applied.push({
            op: beforeIds.has(saved.id) ? 'updated' : 'added',
            id: saved.id,
            title: saved.title,
          });
        }
      } catch {
        // Ignore individual invalid/unsafe memory ops without failing the batch
      }
    }
    return applied;
  }

  private presentSiteCredentialPrompt(
    site: SiteLoginTarget,
    originalGoal: string,
    retryNote?: string,
    opts?: { hasLiveVm?: boolean }
  ) {
    const existing = this.vault.findByDomain(site.domain);
    const hasSavedLogin = Boolean(existing?.fields?.username && existing?.fields?.password);
    const hasSavedSession = this.vault.hasSiteSession(site.domain);
    const promptId = uuid();
    const mode: 'save_and_login' | 'confirm_login' =
      (hasSavedLogin || hasSavedSession) && !retryNote ? 'confirm_login' : 'save_and_login';

    const leadText = retryNote
      ? retryNote
      : mode === 'confirm_login'
        ? hasSavedSession && !hasSavedLogin
          ? `I have your signed-in ${site.siteName} session locked safely on this device — want me to open it and check for you?`
          : `I have your ${site.siteName} login locked safely on this device — want me to sign in and handle this?`
        : `I can sign into ${site.siteName} privately for you — enter your login below and it stays locked safely on this device. I’ll always ask Yes or No before paying or submitting anything.`;

    const msg = this.pushMessage({
      sender: 'haven',
      kind: 'credential_prompt',
      text: leadText,
      credentialPrompt: {
        id: promptId,
        mode,
        siteName: site.siteName,
        domain: site.domain,
        loginUrl: site.loginUrl,
        actionSummary: site.actionSummary,
        savedUsernameMasked: existing ? this.vault.getMaskedUsername(existing) : undefined,
        vaultRef: existing?.vaultRef,
        hasSavedSession,
        hasStoredPassword: hasSavedLogin,
        status: 'pending',
      },
    });

    this.pendingCredentials.set(promptId, {
      promptId,
      messageId: msg.id,
      mode,
      site,
      vaultRef: existing?.vaultRef,
      originalGoal,
      hasLiveVm: Boolean(opts?.hasLiveVm),
    });
  }

  prepareManualSignInFromCredentialPrompt(promptId: string): { siteName: string; domain: string } | null {
    const pending = this.pendingCredentials.get(promptId);
    if (!pending) return null;
    this.pendingCredentials.delete(promptId);

    const msg = this.messages.find((m) => m.id === pending.messageId);
    if (msg?.credentialPrompt) {
      this.updateMessage(pending.messageId, {
        credentialPrompt: { ...msg.credentialPrompt, status: 'approved' },
      });
    }

    const steps: NonNullable<ChatMessage['browserSteps']> = [
      {
        id: 'manual-open',
        label: `Signing into ${pending.site.siteName} directly`,
        status: 'paused',
        privacyTag: 'Private',
      },
    ];
    const progressMsg = this.pushMessage({
      sender: 'haven',
      kind: 'browser_progress',
      text: '',
      browserSteps: [...steps],
      manualSignInSite: { siteName: pending.site.siteName, domain: pending.site.domain },
    });

    this.pendingManualSignIn = {
      site: pending.site,
      originalGoal: pending.originalGoal,
      progressMsgId: progressMsg.id,
      steps,
      rememberSession: true,
    };
    return { siteName: pending.site.siteName, domain: pending.site.domain };
  }

  async resolveCredentialPrompt(
    promptId: string,
    payload: {
      decision: 'approve' | 'reject';
      username?: string;
      password?: string;
      rememberSession: boolean;
    }
  ): Promise<boolean> {
    if (this.isBusyNow()) return false;
    const pending = this.pendingCredentials.get(promptId);
    if (!pending) return false;

    const msg = this.messages.find((m) => m.id === pending.messageId);

    if (payload.decision === 'reject') {
      this.turnSeq++;
      this.pendingCredentials.delete(promptId);
      if (msg?.credentialPrompt) {
        this.updateMessage(pending.messageId, {
          credentialPrompt: {
            ...msg.credentialPrompt,
            status: 'rejected',
          },
        });
      }
      this.isBusy = true;
      this.setActivity(`Cancelling ${pending.site.siteName} sign-in…`);
      try {
        if (
          !this.pendingApproval &&
          this.pendingTwoFactors.size === 0 &&
          !this.pendingManualSignIn &&
          this.vm.isRunning()
        ) {
          await this.vm.shred(`Cancelled ${pending.site.siteName} sign-in`).catch(() => {});
        }
        this.completeActiveBrowserProgress();
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `No problem — I didn’t sign into ${pending.site.siteName}.`,
        });
      } finally {
        this.isBusy = false;
        this.setActivity(null);
        this.scheduleNextQueuedMessage();
      }
      return true;
    }

    // Validate required credentials / vaultRef BEFORE deleting pendingCredentials or marking card approved!
    let vaultRef = pending.vaultRef;
    let userVal = '';
    let passVal = '';
    if (pending.mode === 'save_and_login') {
      if (isSharedMultiTenantDomain(pending.site.domain)) {
        this.turnSeq++;
        this.pendingCredentials.delete(promptId);
        if (msg?.credentialPrompt) {
          this.updateMessage(pending.messageId, {
            credentialPrompt: {
              ...msg.credentialPrompt,
              status: 'rejected',
            },
          });
        }
        if (pending.hasLiveVm && this.vm.isRunning()) {
          this.isBusy = true;
          try {
            await this.vm.shred('Rejected shared multi-tenant credential save').catch(() => {});
          } finally {
            this.isBusy = false;
            this.setActivity(null);
          }
        }
        this.completeActiveBrowserProgress();
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I can’t save credentials to a shared hosting domain (${pending.site.domain}) — please use the exact site URL or subdomain instead.`,
        });
        this.scheduleNextQueuedMessage();
        return true;
      }
      userVal = String(payload.username || '').trim();
      passVal = String(payload.password || '');
      if (!userVal || !passVal) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I’ll need both your username and password to sign into ${pending.site.siteName}.`,
        });
        this.scheduleNextQueuedMessage();
        return true;
      }
    } else if (!vaultRef) {
      this.turnSeq++;
      this.pendingCredentials.delete(promptId);
      if (msg?.credentialPrompt) {
        this.updateMessage(pending.messageId, {
          credentialPrompt: {
            ...msg.credentialPrompt,
            status: 'rejected',
          },
        });
      }
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `I couldn’t find saved credentials for ${pending.site.siteName}.`,
      });
      this.scheduleNextQueuedMessage();
      return true;
    }

    this.turnSeq++;
    this.pendingCredentials.delete(promptId);
    if (msg?.credentialPrompt) {
      this.updateMessage(pending.messageId, {
        credentialPrompt: {
          ...msg.credentialPrompt,
          status: 'approved',
        },
      });
    }

    if (pending.mode === 'save_and_login') {
      const saved = this.vault.upsertSiteLogin({
        siteName: pending.site.siteName,
        domain: pending.site.domain,
        username: userVal,
        password: passVal,
      });
      vaultRef = saved.vaultRef;
      if (msg?.credentialPrompt) {
        this.updateMessage(pending.messageId, {
          credentialPrompt: {
            ...msg.credentialPrompt,
            status: 'approved',
            savedUsernameMasked: saved.meta.fields.username || 'Saved',
            vaultRef,
          },
        });
      }
    }

    if (!vaultRef) {
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `I couldn’t find saved credentials for ${pending.site.siteName}.`,
      });
      this.scheduleNextQueuedMessage();
      return true;
    }

    this.isBusy = true;
    this.setActivity(`Signing into ${pending.site.siteName}…`);
    try {
      await this.executeSiteSignIn({
        site: pending.site,
        vaultRef,
        originalGoal: pending.originalGoal,
        rememberSession: payload.rememberSession,
      });
    } catch (err) {
      console.error(
        `[SignIn] ${pending.site.domain} sign-in error:`,
        err instanceof Error ? err.message : String(err)
      );
      if (
        !this.pendingApproval &&
        this.pendingTwoFactors.size === 0 &&
        !this.pendingManualSignIn &&
        this.vm.isRunning()
      ) {
        await this.vm.shred('Sign-in failed — private browser closed').catch(() => {});
      }
      this.completeActiveBrowserProgress();
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: friendlyErrorText(err, `Hit a quick snag signing into ${pending.site.siteName} — please try again.`),
      });
    } finally {
      this.isBusy = false;
      this.setActivity(null);
      this.scheduleNextQueuedMessage();
    }
    return true;
  }

  private async executeSiteSignIn(params: {
    site: SiteLoginTarget;
    vaultRef: string;
    originalGoal: string;
    rememberSession: boolean;
    forceFreshCookies?: boolean;
  }) {
    const { site, vaultRef, originalGoal, rememberSession, forceFreshCookies } = params;
    // Never hijack or shred an active interactive sign-in / takeover browser window mid-login!
    if (this.vm.isRunning() && this.vm.getState().status === 'takeover') {
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: 'Finish or close your open private browser sign-in window first, then I’ll open that right away.',
      });
      return;
    }
    this.vm.setSilent(false);
    this.vm.setForceEphemeral(!rememberSession);
    const config = this.getConfig();
    this.lastLoginAttempt = { site, vaultRef, originalGoal, rememberSession };

    const steps: NonNullable<ChatMessage['browserSteps']> = [
      { id: 'open', label: `Opening ${site.domain}`, status: 'running' },
    ];
    const progressMsg = this.pushMessage({
      sender: 'haven',
      kind: 'browser_progress',
      text: '',
      browserSteps: [...steps],
    });
    const syncCard = (frame?: ChatMessage['frame'], browserCompleted?: boolean) => {
      const running = steps.find((s) => s.status === 'running');
      if (running) this.setActivity(`${running.label}…`);
      this.updateMessage(progressMsg.id, {
        browserSteps: [...steps],
        ...(frame ? { frame } : {}),
        ...(browserCompleted !== undefined ? { browserCompleted } : {}),
      });
    };

    if (forceFreshCookies) {
      await this.vm.ensureBooted();
      await this.vm.clearContextCookies(site.domain);
    }
    const restored = forceFreshCookies ? false : await this.vm.restoreSiteSession(site.domain);
    const currentVmUrl = this.vm.isRunning() ? this.vm.getState().currentUrl || '' : '';
    const alreadyOnSite =
      !forceFreshCookies &&
      currentVmUrl.startsWith('http') &&
      normalizeBaseDomain(currentVmUrl) === normalizeBaseDomain(site.domain);

    let openFrame;
    if (alreadyOnSite && (await this.vm.inspectAuthState()).state === 'authenticated') {
      openFrame = await this.vm.captureFrame(`Using signed-in ${site.siteName} session`, true);
      steps[0] = {
        id: 'open',
        label: `Connected to active ${site.siteName} session`,
        status: 'done',
        url: openFrame.url,
      };
      syncCard(openFrame);
    } else {
      // When encrypted session cookies exist, try the authenticated dashboardUrl (or last authenticated page URL)
      // first so valid sessions skip the login form & 2FA completely!
      const cachedRecent = this.getActiveRecentSites().find(
        (r) => normalizeBaseDomain(r.site.domain) === normalizeBaseDomain(site.domain)
      );
      const cachedReturnUrl =
        cachedRecent?.lastUrl &&
        isAllowedReadOnlyUrl(cachedRecent.lastUrl, site.domain) &&
        !/\/(logon|login|signin|sign-in|auth)\b/i.test(cachedRecent.lastUrl)
          ? cachedRecent.lastUrl
          : '';
      const entryUrl = restored ? site.dashboardUrl || cachedReturnUrl || site.loginUrl : site.loginUrl;
      await this.vm.navigate(entryUrl, `Opened ${site.siteName}`);
      openFrame = await this.vm.waitForLoginPageReady(10000);
      steps[0] = {
        id: 'open',
        label: restored ? `Opened ${site.domain} (encrypted session)` : `Opened ${site.domain}`,
        status: 'done',
        url: openFrame.url,
      };
      syncCard(openFrame);
    }

    const initialAuth = await this.vm.inspectAuthState();
    let finalAuth = initialAuth;

    // Strict off-domain pinning BEFORE captcha, manual sign-in, 2FA, or credential injection!
    if (initialAuth.url && !isAllowedAuthHost(initialAuth.url, site.domain)) {
      steps.push({
        id: 'off-domain-auth',
        label: `Stopped — redirected away from ${site.domain}`,
        status: 'done',
        privacyTag: 'Blocked',
      });
      syncCard(undefined, true);
      await this.vm.shred(`Stopped off-domain redirect from ${site.domain}`).catch(() => {});
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `I stopped opening ${site.siteName} because the page redirected to an unexpected domain instead of ${site.domain}.`,
      });
      return;
    }

    if (initialAuth.state === 'authenticated') {
      steps.push({
        id: 'session-ok',
        label: `Already signed in to ${site.siteName}`,
        status: 'done',
        privacyTag: 'Private',
      });
      syncCard();
    } else if (initialAuth.state === 'waf_blocked') {
      await this.handleWafBlockedSiteLogin(site, originalGoal, progressMsg.id, steps);
      return;
    } else if (initialAuth.state === 'captcha') {
      steps.push({
        id: 'captcha',
        label: 'Waiting for quick human check',
        status: 'paused',
      });
      this.pendingManualSignIn = { site, originalGoal, progressMsgId: progressMsg.id, steps, rememberSession };
      this.vm.setStatus('waiting_approval');
      this.updateMessage(progressMsg.id, {
        browserSteps: [...steps],
        manualSignInSite: { siteName: site.siteName, domain: site.domain },
      });
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `${site.siteName} is asking for a quick security check before signing in — tap **Sign in on ${site.siteName}** above, finish the check, and tap **I’m signed in — Check now**.`,
      });
      return;
    } else if (initialAuth.state === 'two_factor' || initialAuth.state === 'interstitial') {
      // Persistent browser profile already kept the password session alive and jumped straight to 2FA / interstitial!
      steps.push({
        id: 'session-2fa',
        label:
          initialAuth.state === 'two_factor'
            ? `Verification requested by ${site.siteName}`
            : `Continuing into ${site.siteName}`,
        status: 'done',
        privacyTag: 'Private',
      });
      syncCard();
      finalAuth = initialAuth;
    } else {
      const savedEntry = this.vault.findByDomain(site.domain);
      const hasStoredCreds = Boolean(savedEntry?.fields?.username && savedEntry?.fields?.password);
      if (!hasStoredCreds) {
        steps.push({
          id: 'session-expired',
          label: `Ready for ${site.siteName} sign-in`,
          status: 'paused',
          privacyTag: 'Private',
        });
        this.pendingManualSignIn = { site, originalGoal, progressMsgId: progressMsg.id, steps, rememberSession };
        this.vm.setStatus('waiting_approval');
        this.updateMessage(progressMsg.id, {
          browserSteps: [...steps],
          manualSignInSite: { siteName: site.siteName, domain: site.domain },
        });
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `${site.siteName} automatically signs out after a short time for security. Tap **Sign in on ${site.siteName}** above to sign in directly on their website, then tap **I’m signed in — Check now** and I’ll pull up your answer right away.`,
        });
        return;
      }

      steps.push({
        id: 'vault-login',
        label: `Entering ${site.siteName} login from vault`,
        status: 'running',
        privacyTag: 'Private',
      });
      syncCard();

      const uRes = this.vault.resolveForInjection(
        vaultRef,
        'username',
        openFrame.url,
        config.strictDomainPinning
      );
      const pRes = this.vault.resolveForInjection(
        vaultRef,
        'password',
        openFrame.url,
        config.strictDomainPinning
      );

      if (!uRes.ok || !pRes.ok) {
        steps[steps.length - 1] = {
          id: 'vault-login',
          label: 'Blocked by domain pinning',
          status: 'paused',
          privacyTag: 'Blocked',
        };
        syncCard(undefined, true);
        await this.vm.shred('Stopped by domain pinning check').catch(() => {});
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I stopped before entering your login because ${!uRes.ok ? uRes.error : !pRes.ok ? pRes.error : 'domain check failed'}.`,
        });
        return;
      }

      let loginResult = await this.vm.performDirectVaultLogin({
        username: uRes.value,
        password: pRes.value,
        expectedBaseDomain: normalizeBaseDomain(site.domain),
        siteName: site.siteName,
        strictPinning: config.strictDomainPinning,
      });

      // Self-healing retry ONLY when stale cookies were restored (avoids double-submitting fresh bank logins!)
      if (!loginResult.ok && restored && loginResult.authState.state === 'login_form') {
        steps[steps.length - 1] = {
          id: 'vault-login',
          label: `Refreshing ${site.siteName} session & retrying`,
          status: 'running',
          privacyTag: 'Private',
        };
        syncCard(loginResult.frame);

        this.vault.clearSiteSession(site.domain);
        this.recentAuthenticatedSites.delete(normalizeBaseDomain(site.domain));
        await this.vm.clearContextCookies(site.domain);
        await this.vm.shred(`Refreshing ${site.siteName} session for clean retry`);
        this.vm.setForceEphemeral(!rememberSession);
        await this.vm.navigate(site.loginUrl, `Reloaded ${site.siteName}`);
        const retryOpenFrame = await this.vm.waitForLoginPageReady(12000);
        syncCard(retryOpenFrame);

        loginResult = await this.vm.performDirectVaultLogin({
          username: uRes.value,
          password: pRes.value,
          expectedBaseDomain: normalizeBaseDomain(site.domain),
          siteName: site.siteName,
          strictPinning: config.strictDomainPinning,
        });
      }

      steps[steps.length - 1] = {
        id: 'vault-login',
        label: loginResult.ok
          ? `Entered ${site.siteName} login privately`
          : `Couldn’t sign in to ${site.siteName}`,
        status: loginResult.ok ? 'done' : 'paused',
        privacyTag: 'Private',
      };
      syncCard(loginResult.frame);
      finalAuth = loginResult.authState;

      if (!loginResult.ok && loginResult.error) {
        syncCard(loginResult.frame, true);
        await this.vm.shred(`Stopped ${site.siteName} sign-in`).catch(() => {});
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: loginResult.error,
        });
        return;
      }
    }

    await this.handlePostAuthState({
      authState: finalAuth,
      site,
      originalGoal,
      rememberSession,
      progressMsgId: progressMsg.id,
      steps,
      twoFactorAttempts: 0,
    });
  }

  private isPlaidFinancialDomain(domain: string): boolean {
    return /\b(vanguard|capitalone|fidelity|schwab|chase|bankofamerica|americanexpress|citi|wellsfargo|robinhood|coinbase|discover|sofi|ally|usaa|usbank|pnc|etrade|wealthfront|betterment|merrill)\./i.test(
      domain
    );
  }

  private plaidCoversSiteName(siteName: string): boolean {
    const plaidConnected = this.connectors.isConnected('plaid') || hasPlaidItems(this.dataDir);
    if (!plaidConnected) return false;
    const plaidAccounts = this.connectors.getBankAccounts();
    const normSite = siteName.toLowerCase().replace(/[^a-z0-9]/g, '');
    const bankAliases: Record<string, string[]> = {
      americanexpress: ['americanexpress', 'amex'],
      bankofamerica: ['bankofamerica', 'bofa'],
      citi: ['citi', 'citibank', 'citicards'],
      charlesschwab: ['charlesschwab', 'schwab'],
      chase: ['chase', 'jpmorgan'],
      capitalone: ['capitalone'],
      vanguard: ['vanguard'],
      fidelity: ['fidelity'],
      robinhood: ['robinhood'],
      discover: ['discover'],
      sofi: ['sofi'],
      ally: ['ally'],
      usaa: ['usaa'],
      usbank: ['usbank'],
      pnc: ['pnc'],
      etrade: ['etrade'],
    };
    const siteTokens = bankAliases[normSite] || [normSite];
    return plaidAccounts.some((a) => {
      const hay = `${a.institution || ''} ${a.name || ''} ${a.officialName || ''}`
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      return siteTokens.some((tok) => Boolean(tok && hay.includes(tok)));
    });
  }

  private async handleWafBlockedSiteLogin(
    site: SiteLoginTarget,
    originalGoal: string,
    progressMsgId: string,
    steps: NonNullable<ChatMessage['browserSteps']>
  ) {
    steps.push({
      id: 'waf-blocked',
      label: `${site.siteName} blocked cloud browser`,
      status: 'paused',
    });
    this.updateMessage(progressMsgId, {
      browserSteps: [...steps],
      browserCompleted: true,
    });
    await this.vm.shred(`${site.siteName} blocked cloud server access`).catch(() => {});

    const isFinancial = this.isPlaidFinancialDomain(site.domain);
    const plaidConfigured = Boolean(process.env.PLAID_CLIENT_ID?.trim() && process.env.PLAID_SECRET?.trim());
    const plaidAlreadyCovers = this.plaidCoversSiteName(site.siteName);

    if (isFinancial && plaidConfigured && !site.isActionIntent && !plaidAlreadyCovers) {
      const meta = CONNECTOR_META.plaid;
      const promptId = uuid();
      const msg = this.pushMessage({
        sender: 'haven',
        kind: 'connect_prompt',
        text: `**${site.siteName}** blocked our cloud server before the sign-in screen even loaded (\`Access Denied\` from their firewall — nothing was wrong with your username or password). Tap below to link **${site.siteName}** through **Plaid** instead so it uses ${site.siteName}’s official sign-in screen and loads your balances, holdings, and activity cleanly.`,
        connectPrompt: {
          id: promptId,
          connectorId: 'plaid',
          name: meta.name,
          providerLabel: meta.providerLabel,
          reason: meta.shortDesc,
          permissionSummary: meta.permissionSummary,
          accessLevel: meta.accessLevel,
          status: 'pending',
        },
      });
      this.pendingConnects.set(promptId, {
        promptId,
        messageId: msg.id,
        connectorId: 'plaid',
        originalUserMessage: originalGoal,
      });
      return;
    }

    if (isFinancial && site.isActionIntent) {
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `**${site.siteName}** blocked our cloud server’s browser before the sign-in screen even loaded (\`Access Denied\` from their firewall — nothing was wrong with your login). Plaid is strictly view-only so it can’t place trades or move money; for active transactions directly on **${site.siteName}**, Haven needs to run locally on your own computer from your home network.`,
      });
      return;
    }

    if (isFinancial && plaidAlreadyCovers) {
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `**${site.siteName}** blocked our cloud server’s browser (\`Access Denied\` from their firewall), though your **${site.siteName}** account is already linked via **Plaid** — just ask me directly for your balances, holdings, or recent activity and I’ll read them from Plaid instead.`,
      });
      return;
    }

    this.pushMessage({
      sender: 'haven',
      kind: 'text',
      text: `**${site.siteName}** blocked our cloud server’s browser before the sign-in screen even loaded (\`Access Denied\` from their firewall — nothing was wrong with your login). To sign directly into ${site.siteName}’s website, Haven needs to run locally on your own computer from your home network.`,
    });
  }

  private async handlePostAuthState(params: {
    authState: Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>;
    site: SiteLoginTarget;
    originalGoal: string;
    rememberSession: boolean;
    progressMsgId: string;
    steps: NonNullable<ChatMessage['browserSteps']>;
    twoFactorAttempts: number;
  }) {
    const { site, originalGoal, rememberSession, progressMsgId, steps, twoFactorAttempts } = params;
    let authState = params.authState;
    const syncCard = (frame?: ChatMessage['frame'], browserCompleted?: boolean) => {
      const running = steps.find((s) => s.status === 'running');
      if (running) this.setActivity(`${running.label}…`);
      this.updateMessage(progressMsgId, {
        browserSteps: [...steps],
        ...(frame ? { frame } : {}),
        ...(browserCompleted !== undefined ? { browserCompleted } : {}),
      });
    };

    const assertAuthHostPinned = async (stateUrl: string | undefined): Promise<boolean> => {
      if (!stateUrl || isAllowedAuthHost(stateUrl, site.domain)) return true;
      this.pendingManualSignIn = null;
      steps.push({
        id: 'off-domain-auth',
        label: `Stopped — redirected away from ${site.domain}`,
        status: 'done',
        privacyTag: 'Blocked',
      });
      syncCard(undefined, true);
      await this.vm.shred(`Stopped off-domain redirect from ${site.domain}`).catch(() => {});
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `I stopped checking ${site.siteName} because it redirected to an unexpected domain instead of ${site.domain}.`,
      });
      return false;
    };

    // Strict domain pinning BEFORE handling interstitials, 2FA method pickers, or presenting any 2FA prompt!
    if (!(await assertAuthHostPinned(authState.url))) return;

    // Automatically clear any post-login upsells (e.g. passkey prompts, paperless offers) without bothering the user!
    if (authState.state === 'interstitial') {
      steps.push({ id: `skip-${Date.now()}`, label: 'Skipping extra prompt', status: 'running' });
      syncCard();
      authState = await this.vm.dismissPostLoginInterstitials(site.domain);
      if (!(await assertAuthHostPinned(authState.url))) return;
      const afterSkipFrame = await this.vm.captureFrame(`Opened ${site.siteName}`, true);
      steps[steps.length - 1] = { id: steps[steps.length - 1].id, label: 'Skipped extra prompt', status: 'done' };
      syncCard(afterSkipFrame);
    }

    if (authState.state === 'two_factor' && authState.twoFactorMode !== 'push_or_code') {
      authState = await this.vm.walkTwoFactorMethodPickerIfNeeded(authState, site.domain);
      if (!(await assertAuthHostPinned(authState.url))) return;
    }

    if (authState.state === 'two_factor') {
      // Anti-loop guard: never ask for security codes endlessly if 2 attempts already ran!
      if (twoFactorAttempts >= 2) {
        steps.push({ id: '2fa-stop', label: `Paused on ${site.siteName} verification`, status: 'paused' });
        this.pendingManualSignIn = { site, originalGoal, progressMsgId, steps, rememberSession };
        this.vm.setStatus('waiting_approval');
        this.updateMessage(progressMsgId, {
          browserSteps: [...steps],
          manualSignInSite: { siteName: site.siteName, domain: site.domain },
        });
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `${site.siteName} is still asking for verification after two tries — tap **Sign in on ${site.siteName}** or **Watch live** above to finish directly, then let me know and I’ll continue.`,
        });
        return;
      }

      this.cancelStalePendingTwoFactors();
      steps.push({
        id: `2fa-${twoFactorAttempts + 1}`,
        label: `Waiting for ${site.siteName} security code`,
        status: 'paused',
        privacyTag: 'Private',
      });
      const twoFactorFrame = await this.vm
        .captureFrame(`Waiting for ${site.siteName} security code`, true)
        .catch(() => undefined);
      syncCard(twoFactorFrame);
      this.vm.setStatus('waiting_approval');

      const tfMode = authState.twoFactorMode || 'code';
      const tfId = uuid();
      const tfMsg = this.pushMessage({
        sender: 'haven',
        kind: 'two_factor_prompt',
        text:
          tfMode === 'push_or_code'
            ? `${site.siteName} asked to verify your sign-in — approve the prompt on your phone or enter your security code below.`
            : `${site.siteName} asked for a quick security code — enter it securely below so you don’t have to open the browser.`,
        twoFactorPrompt: {
          id: tfId,
          siteName: site.siteName,
          domain: site.domain,
          mode: tfMode,
          promptText:
            authState.promptHint ||
            (tfMode === 'push_or_code'
              ? 'Approve the notification in your mobile app, then tap below — or enter a 6-digit code instead.'
              : 'Enter the 6-digit code from your text message or authenticator app.'),
          status: 'pending',
        },
      });

      let challengeHost: string | undefined;
      try {
        challengeHost = new URL(authState.url).hostname.toLowerCase();
      } catch {
        challengeHost = undefined;
      }
      this.pendingTwoFactors.set(tfId, {
        promptId: tfId,
        messageId: tfMsg.id,
        site,
        expectedChallengeHost: challengeHost,
        originalGoal,
        rememberSession,
        progressMsgId,
        steps,
        attemptCount: twoFactorAttempts + 1,
      });
      return;
    }

    if (authState.state === 'waf_blocked') {
      await this.handleWafBlockedSiteLogin(site, originalGoal, progressMsgId, steps);
      return;
    }

    if (authState.state === 'captcha') {
      steps.push({ id: 'captcha', label: 'Human check requested', status: 'paused' });
      this.pendingManualSignIn = { site, originalGoal, progressMsgId, steps, rememberSession };
      this.vm.setStatus('waiting_approval');
      this.updateMessage(progressMsgId, {
        browserSteps: [...steps],
        manualSignInSite: { siteName: site.siteName, domain: site.domain },
      });
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `${site.siteName} asked for a quick human check — tap **Watch live** above to finish it once, then let me know and I’ll continue.`,
      });
      return;
    }

    if (authState.state === 'login_error') {
      steps.push({ id: 'err', label: 'Login not accepted', status: 'paused' });
      this.vm.setStatus('waiting_approval');
      syncCard();
      this.presentSiteCredentialPrompt(
        site,
        originalGoal,
        `${site.siteName} didn’t accept that username or password — want to update it below?`,
        { hasLiveVm: true }
      );
      return;
    }

    if (authState.state === 'login_form') {
      steps.push({ id: 'still-login', label: `Still on ${site.siteName} sign-in`, status: 'paused' });
      this.pendingManualSignIn = { site, originalGoal, progressMsgId, steps, rememberSession };
      this.vm.setStatus('waiting_approval');
      this.updateMessage(progressMsgId, {
        browserSteps: [...steps],
        manualSignInSite: { siteName: site.siteName, domain: site.domain },
      });
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `${site.siteName} kept me on the sign-in screen (it may need an extra confirmation or security step). Tap **Sign in on ${site.siteName}** above to finish signing in directly, then tap **I’m signed in — Check now**.`,
      });
      return;
    }

    // Authenticated! Verify the landed URL stays pinned to the expected site base domain before
    // persisting cookies or reading/synthesizing page content!
    this.pendingManualSignIn = null;
    const expectedAuthBase = normalizeBaseDomain(site.domain);
    const landedAuthBase = authState.url ? normalizeBaseDomain(authState.url) : '';
    if (expectedAuthBase && landedAuthBase && landedAuthBase !== expectedAuthBase) {
      steps.push({
        id: 'off-domain-auth',
        label: `Stopped — redirected away from ${site.domain}`,
        status: 'done',
        privacyTag: 'Blocked',
      });
      syncCard(undefined, true);
      await this.vm.shred(`Stopped off-domain redirect from ${site.domain}`).catch(() => {});
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `I stopped checking ${site.siteName} because it redirected to an unexpected domain instead of ${site.domain}.`,
      });
      return;
    }
    // Login succeeded cleanly — clear lastLoginAttempt so an unrelated later "retry" / "try again"
    // never wipes cookies or re-runs an old sign-in!
    this.lastLoginAttempt = null;
    if (rememberSession) {
      const savedSession = await this.vm.persistSiteSession(site.domain);
      if (savedSession && !this.vault.findByDomain(site.domain)) {
        const slug = site.siteName.toLowerCase().replace(/[^a-z0-9]+/g, '_');
        this.vault.upsertEntry({
          label: `${site.siteName} Login`,
          vaultRef: `vault://site_${slug}`,
          pinnedDomains: [site.domain],
          fields: { signIn: 'Signed in directly (no password stored)' },
        });
      }
    }

    steps.push({
      id: 'signed-in',
      label: `Signed in to ${site.siteName}`,
      status: 'done',
      privacyTag: rememberSession ? 'Session locked' : 'Private',
    });
    syncCard();

    await this.continueAuthenticatedGoal({
      site,
      originalGoal,
      rememberSession,
      progressMsgId,
      steps,
    });
  }

  async resumeAfterManualSignIn(): Promise<{ ok: boolean; error?: string }> {
    if (this.resumingManualSignIn) {
      return { ok: false, error: 'Already checking your sign-in — give me a second.' };
    }
    this.resumingManualSignIn = true;
    try {
      this.turnSeq++;
      const pending = this.pendingManualSignIn;
      if (!pending) {
        return { ok: false, error: 'No pending website sign-in to resume.' };
      }
      if (!this.vm.isRunning()) {
        this.pendingManualSignIn = null;
        this.updateMessage(pending.progressMsgId, {
          manualSignInSite: undefined,
          browserCompleted: true,
        });
        this.scheduleNextQueuedMessage();
        return { ok: false, error: `The private browser closed before finishing ${pending.site.siteName}. Ask me again and I’ll reopen it.` };
      }

      const wasBusy = this.isBusy;
      this.isBusy = true;
      this.setActivity(`Checking your ${pending.site.siteName} sign-in…`);
      try {
        let authState = await this.vm.inspectAuthState();
        if (authState.url && !isAllowedAuthHost(authState.url, pending.site.domain)) {
          this.pendingManualSignIn = null;
          this.updateMessage(pending.progressMsgId, {
            manualSignInSite: undefined,
            browserCompleted: true,
          });
          await this.vm.shred(`Stopped off-domain redirect from ${pending.site.domain}`).catch(() => {});
          const msg = `I stopped checking ${pending.site.siteName} because the browser moved to an unexpected domain instead of ${pending.site.domain}.`;
          this.pushMessage({ sender: 'haven', kind: 'text', text: msg });
          return { ok: false, error: msg };
        }
        if (authState.state === 'waf_blocked') {
          this.pendingManualSignIn = null;
          this.updateMessage(pending.progressMsgId, { manualSignInSite: undefined });
          await this.handleWafBlockedSiteLogin(pending.site, pending.originalGoal, pending.progressMsgId, pending.steps);
          return { ok: true };
        }
        if (authState.state === 'login_form' || authState.state === 'login_error' || authState.state === 'captcha') {
          return {
            ok: false,
            error:
              authState.state === 'captcha'
                ? `Looks like ${pending.site.siteName} is still showing a security check. Finish that check first, then tap “I’m signed in — Check now”.`
                : `Looks like you’re still on ${pending.site.siteName}’s sign-in screen. Finish signing in first, then tap “I’m signed in — Check now”.`,
          };
        }

        this.pendingManualSignIn = null;
        this.vm.setStatus('active');
        const last = pending.steps[pending.steps.length - 1];
        if (last && last.status === 'paused') {
          last.label = `Signed in to ${pending.site.siteName}`;
          last.status = 'done';
        }
        this.updateMessage(pending.progressMsgId, {
          browserSteps: [...pending.steps],
          manualSignInSite: undefined,
        });

        if (pending.onResumed && (authState.state === 'authenticated' || authState.state === 'interstitial')) {
          let resumedAuth = authState;
          if (resumedAuth.state === 'interstitial') {
            resumedAuth = await this.vm.dismissPostLoginInterstitials(pending.site.domain);
            if (resumedAuth.url && !isAllowedAuthHost(resumedAuth.url, pending.site.domain)) {
              this.completeActiveBrowserProgress(pending.progressMsgId);
              await this.vm.shred(`Stopped off-domain redirect from ${pending.site.domain}`).catch(() => {});
              const msg = `I stopped checking ${pending.site.siteName} because the browser moved to an unexpected domain instead of ${pending.site.domain}.`;
              this.pushMessage({ sender: 'haven', kind: 'text', text: msg });
              return { ok: false, error: msg };
            }
          }
          if (resumedAuth.state === 'authenticated') {
            const expectedBase = normalizeBaseDomain(pending.site.domain);
            const landedBase = resumedAuth.url ? normalizeBaseDomain(resumedAuth.url) : '';
            if (expectedBase && landedBase && landedBase !== expectedBase) {
              this.completeActiveBrowserProgress(pending.progressMsgId);
              await this.vm.shred(`Stopped off-domain redirect from ${pending.site.domain}`).catch(() => {});
              const msg = `I stopped checking ${pending.site.siteName} because the browser moved to an unexpected domain instead of ${pending.site.domain}.`;
              this.pushMessage({ sender: 'haven', kind: 'text', text: msg });
              return { ok: false, error: msg };
            }
            await pending.onResumed();
            return { ok: true };
          }
          authState = resumedAuth;
        }

        this.setActivity(`Reading your ${pending.site.siteName} account…`);
        await this.handlePostAuthState({
          authState,
          site: pending.site,
          originalGoal: pending.originalGoal,
          rememberSession: pending.rememberSession,
          progressMsgId: pending.progressMsgId,
          steps: pending.steps,
          twoFactorAttempts: 0,
        });
        return { ok: true };
      } catch (err) {
        if (this.pendingManualSignIn === pending) {
          this.pendingManualSignIn = null;
        }
        this.updateMessage(pending.progressMsgId, { manualSignInSite: undefined });
        if (
          !this.pendingApproval &&
          this.pendingTwoFactors.size === 0 &&
          !this.pendingManualSignIn &&
          this.vm.isRunning()
        ) {
          await this.vm.shred('Closed private browser after unexpected error').catch(() => {});
        }
        const hasLiveVmCredPrompt = Array.from(this.pendingCredentials.values()).some((c) => c.hasLiveVm);
        if (!this.pendingApproval && this.pendingTwoFactors.size === 0 && !this.pendingManualSignIn && !hasLiveVmCredPrompt) {
          this.completeActiveBrowserProgress(pending.progressMsgId);
        }
        const safeErr = friendlyErrorText(err, `Hit a quick snag reading ${pending.site.siteName} — please try again.`);
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: safeErr,
        });
        return { ok: false, error: safeErr };
      } finally {
        if (!wasBusy) {
          this.isBusy = false;
          this.setActivity(null);
          this.scheduleNextQueuedMessage();
        }
      }
    } finally {
      this.resumingManualSignIn = false;
    }
  }

  hasPendingTwoFactorPrompt(promptId: string): boolean {
    return this.pendingTwoFactors.has(promptId);
  }

  hasPendingApproval(approvalId: string): boolean {
    return Boolean(this.pendingApproval && this.pendingApproval.approvalId === approvalId);
  }

  hasPendingCredentialPrompt(promptId: string): boolean {
    return this.pendingCredentials.has(promptId);
  }

  isBusyNow(): boolean {
    return this.isBusy || this.resumingManualSignIn;
  }

  /**
   * Acquires an exclusive restore lock so backup restore cannot race with in-flight turns or VM wipe.
   */
  tryBeginRestoreLock(): boolean {
    if (this.isBusy || this.resumingManualSignIn) return false;
    this.isBusy = true;
    this.turnSeq++;
    this.restoreEpoch++;
    return true;
  }

  endRestoreLock(): void {
    this.isBusy = false;
    this.setActivity(null);
    this.scheduleNextQueuedMessage();
  }

  /**
   * Acquires an exclusive busy lock for interactive sign-in browser setup/save endpoints
   * so concurrent chat turns or backup restores cannot race with VM navigation/cookie persistence.
   */
  tryBeginInteractiveBrowserLock(options?: {
    cancelExistingVmPrompts?: boolean;
    preserveCredentialPromptId?: string;
  }): boolean {
    if (this.isBusy || this.resumingManualSignIn) return false;
    this.isBusy = true;
    if (options?.cancelExistingVmPrompts) {
      this.cancelStalePendingTwoFactors();
      this.clearPendingManualSignIn();
      this.cancelStalePendingApproval({ onlyLiveVm: true });
      this.cancelStalePendingCredentials({
        onlyLiveVm: true,
        preservePromptId: options.preserveCredentialPromptId,
      });
      this.completeActiveBrowserProgress();
    }
    return true;
  }

  private cancelStalePendingCredentials(options?: {
    onlyLiveVm?: boolean;
    preservePromptId?: string;
  }): { cancelledAny: boolean; hadLiveVm: boolean } {
    if (this.pendingCredentials.size === 0) return { cancelledAny: false, hadLiveVm: false };
    let cancelledAny = false;
    let hadLiveVm = false;
    for (const [id, pending] of Array.from(this.pendingCredentials.entries())) {
      if (options?.preservePromptId && id === options.preservePromptId) continue;
      if (options?.onlyLiveVm && !pending.hasLiveVm) continue;
      this.pendingCredentials.delete(id);
      cancelledAny = true;
      if (pending.hasLiveVm) hadLiveVm = true;
      const msg = this.messages.find((m) => m.id === pending.messageId);
      if (msg?.credentialPrompt && msg.credentialPrompt.status === 'pending') {
        this.updateMessage(pending.messageId, {
          credentialPrompt: {
            ...msg.credentialPrompt,
            status: 'rejected',
          },
        });
      }
    }
    return { cancelledAny, hadLiveVm };
  }

  endInteractiveBrowserLock(): void {
    this.isBusy = false;
    this.scheduleNextQueuedMessage();
  }

  private cancelStalePendingApproval(options?: { onlyLiveVm?: boolean }): boolean {
    const pending = this.pendingApproval;
    if (!pending) return false;
    if (options?.onlyLiveVm && !pending.requiresLiveVm) return false;
    this.pendingApproval = null;
    const msg = this.messages.find((m) => m.id === pending.messageId);
    if (msg?.approval && msg.approval.status === 'pending') {
      this.updateMessage(pending.messageId, {
        approval: {
          ...msg.approval,
          status: 'rejected',
        },
      });
    }
    this.completeActiveBrowserProgress();
    return Boolean(pending.requiresLiveVm) || (this.vm.isRunning() && this.vm.getState().status === 'waiting_approval');
  }

  private cancelStalePendingTwoFactors(): boolean {
    if (this.pendingTwoFactors.size === 0) return false;
    for (const pending of this.pendingTwoFactors.values()) {
      const msg = this.messages.find((m) => m.id === pending.messageId);
      if (msg?.twoFactorPrompt && msg.twoFactorPrompt.status === 'pending') {
        this.updateMessage(pending.messageId, {
          twoFactorPrompt: {
            ...msg.twoFactorPrompt,
            status: 'cancelled',
          },
        });
      }
    }
    this.pendingTwoFactors.clear();
    return true;
  }

  async resolveTwoFactorPrompt(
    promptId: string,
    payload: { decision: 'submit' | 'approved_push' | 'cancel'; code: string; trustDevice: boolean }
  ): Promise<boolean> {
    if (this.isBusyNow()) return false;
    const pending = this.pendingTwoFactors.get(promptId);
    if (!pending) return false;

    const safeCode = typeof payload.code === 'string' ? payload.code.trim().slice(0, 32) : '';
    const isSubmitting =
      payload.decision === 'approved_push' ||
      (payload.decision === 'submit' && Boolean(safeCode));

    this.turnSeq++;
    this.pendingTwoFactors.delete(promptId);

    const msg = this.messages.find((m) => m.id === pending.messageId);
    if (msg?.twoFactorPrompt) {
      this.updateMessage(pending.messageId, {
        twoFactorPrompt: {
          ...msg.twoFactorPrompt,
          status: isSubmitting ? 'submitted' : 'cancelled',
        },
      });
    }

    if (!isSubmitting) {
      this.isBusy = true;
      this.setActivity(`Cancelling ${pending.site.siteName} verification…`);
      try {
        await this.vm.shred(`Cancelled ${pending.site.siteName} sign-in`).catch(() => {});
        if (pending.progressMsgId) {
          const last = pending.steps[pending.steps.length - 1];
          if (last && last.status === 'paused') {
            last.label = 'Verification cancelled';
            last.status = 'done';
          }
          this.updateMessage(pending.progressMsgId, {
            browserSteps: [...pending.steps],
            browserCompleted: true,
          });
        }
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `Cancelled ${pending.site.siteName} verification.`,
        });
      } finally {
        this.isBusy = false;
        this.setActivity(null);
        this.scheduleNextQueuedMessage();
      }
      return true;
    }

    // Guard BEFORE locking isBusy: ensure the live browser session is still running on an HTTP(S) page!
    const activeUrl = this.vm.isRunning() ? this.vm.getState().currentUrl || '' : '';
    if (!activeUrl.startsWith('http://') && !activeUrl.startsWith('https://')) {
      if (pending.progressMsgId) {
        this.updateMessage(pending.progressMsgId, { browserCompleted: true });
      }
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `Your ${pending.site.siteName} sign-in session timed out before verification finished — ask me again and I’ll reopen it cleanly.`,
      });
      this.scheduleNextQueuedMessage();
      return true;
    }

    this.isBusy = true;
    this.setActivity(
      payload.decision === 'approved_push'
        ? `Confirming ${pending.site.siteName} approval…`
        : `Submitting ${pending.site.siteName} security code…`
    );
    try {
      let submitRes: {
        authState: Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>;
        frame: BrowserFrame;
        filled?: boolean;
      };
      try {
        this.vm.setStatus('active');
        submitRes =
          payload.decision === 'approved_push'
            ? await this.vm.waitForPushTwoFactorApproval(
                payload.trustDevice,
                pending.site.domain,
                pending.expectedChallengeHost
              )
            : await this.vm.submitTwoFactorCode(
                safeCode,
                payload.trustDevice,
                pending.site.domain,
                pending.expectedChallengeHost
              );

        const last = pending.steps[pending.steps.length - 1];
        if (last) {
          last.label =
            payload.decision === 'approved_push'
              ? 'Confirmed mobile approval'
              : submitRes.filled === false
                ? 'Checked verification screen'
                : 'Submitted security code privately';
          last.status = 'done';
        }
        if (pending.progressMsgId) {
          this.updateMessage(pending.progressMsgId, {
            browserSteps: [...pending.steps],
            frame: submitRes.frame,
          });
        }
      } catch (submitErr) {
        await this.vm.shred('Closed private browser after verification error').catch(() => {});
        if (pending.progressMsgId) {
          this.updateMessage(pending.progressMsgId, { browserCompleted: true });
        }
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: friendlyErrorText(
            submitErr,
            `Couldn’t submit that ${pending.site.siteName} security code — please try again.`
          ),
        });
        return true;
      }

      try {
        if (pending.onResumeAfterTwoFactor) {
          const landedOnExpectedSite =
            Boolean(submitRes.authState.url) &&
            normalizeBaseDomain(submitRes.authState.url) === normalizeBaseDomain(pending.site.domain);
          if (
            submitRes.authState.state === 'authenticated' &&
            landedOnExpectedSite &&
            payload.trustDevice &&
            pending.rememberSession
          ) {
            await this.vm.persistSiteSession(pending.site.domain).catch(() => {});
          }
          await pending.onResumeAfterTwoFactor(submitRes.authState, submitRes.frame, submitRes.filled);
        } else {
          await this.handlePostAuthState({
            authState: submitRes.authState,
            site: pending.site,
            originalGoal: pending.originalGoal,
            rememberSession: pending.rememberSession,
            progressMsgId: pending.progressMsgId,
            steps: pending.steps,
            twoFactorAttempts: pending.attemptCount,
          });
        }
      } catch (resumeErr) {
        const hasLiveVmCredPrompt = Array.from(this.pendingCredentials.values()).some((c) => c.hasLiveVm);
        if (!this.pendingApproval && this.pendingTwoFactors.size === 0 && !this.pendingManualSignIn && !hasLiveVmCredPrompt) {
          if (this.vm.isRunning()) {
            await this.vm.shred('Closed private browser after unexpected error').catch(() => {});
          }
          this.completeActiveBrowserProgress(pending.progressMsgId);
        }
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: friendlyErrorText(
            resumeErr,
            `Hit a quick snag continuing on ${pending.site.siteName} after verification — please try again.`
          ),
        });
      }
    } finally {
      this.isBusy = false;
      this.setActivity(null);
      this.scheduleNextQueuedMessage();
    }
    return true;
  }

  private async continueAuthenticatedGoal(params: {
    site: SiteLoginTarget;
    originalGoal: string;
    rememberSession?: boolean;
    progressMsgId: string;
    steps: NonNullable<ChatMessage['browserSteps']>;
  }) {
    const { site, originalGoal, rememberSession = true, progressMsgId, steps } = params;
    const config = this.getConfig();
    const syncCard = (frame?: ChatMessage['frame'], browserCompleted?: boolean) => {
      const running = steps.find((s) => s.status === 'running');
      if (running) this.setActivity(`${running.label}…`);
      this.updateMessage(progressMsgId, {
        browserSteps: [...steps],
        ...(frame ? { frame } : {}),
        ...(browserCompleted !== undefined ? { browserCompleted } : {}),
      });
    };

    // Wait up to 16s for slow SPA financial dashboards (e.g. Vanguard Angular / Capital One) to finish
    // animating loading bars and actually paint real numbers/account content before extracting!
    const waitStepId = 'auth-read';
    steps.push({ id: waitStepId, label: `Reading your ${site.siteName} account`, status: 'running' });
    syncCard();

    let ctx = await this.vm.extractPageContext();
    let safeText = config.redactPiiBeforeModel
      ? this.vault.redactTextForModel(ctx.visibleText).redacted
      : ctx.visibleText;

    const dashDeadline = Date.now() + 16000;
    while (
      Date.now() < dashDeadline &&
      (safeText.trim().length < 180 ||
        (!/\$[\d,]+/.test(safeText) && !/welcome to the secure area|account|portfolio|holdings|statement|balance/i.test(safeText)))
    ) {
      // Catch delayed SPA redirects into a 2FA/challenge screen immediately instead of waiting 16s!
      const liveRecheck = await this.vm.inspectAuthState().catch(() => null);
      if (liveRecheck && (liveRecheck.state === 'two_factor' || liveRecheck.state === 'captcha' || liveRecheck.state === 'waf_blocked')) {
        steps.pop();
        await this.handlePostAuthState({
          authState: liveRecheck,
          site,
          originalGoal,
          rememberSession,
          progressMsgId,
          steps,
          twoFactorAttempts: 0,
        });
        return;
      }
      await new Promise((r) => setTimeout(r, 1100));
      ctx = await this.vm.extractPageContext();
      safeText = config.redactPiiBeforeModel
        ? this.vault.redactTextForModel(ctx.visibleText).redacted
        : ctx.visibleText;
    }

    // Final safety check before synthesizing an answer: never synthesize if the SPA settled on a 2FA/security challenge!
    const postWaitAuth = await this.vm.inspectAuthState().catch(() => null);
    if (
      postWaitAuth &&
      (postWaitAuth.state === 'two_factor' || postWaitAuth.state === 'captcha' || postWaitAuth.state === 'waf_blocked')
    ) {
      steps.pop();
      await this.handlePostAuthState({
        authState: postWaitAuth,
        site,
        originalGoal,
        rememberSession,
        progressMsgId,
        steps,
        twoFactorAttempts: 0,
      });
      return;
    }

    // Strict anti-hallucination guard: NEVER ask the LLM to synthesize from an empty or blank page!
    if (!ctx.url.startsWith('http') || safeText.trim().length < 80) {
      const fallbackFrame = await this.vm.captureFrame(`Waiting on ${site.siteName}`, config.redactPiiBeforeModel);
      steps[steps.length - 1] = { id: waitStepId, label: `Waiting on ${site.siteName} to finish loading`, status: 'paused' };
      this.pendingManualSignIn = { site, originalGoal, progressMsgId, steps, rememberSession };
      this.vm.setStatus('waiting_approval');
      syncCard(fallbackFrame);
      this.updateMessage(progressMsgId, {
        manualSignInSite: { siteName: site.siteName, domain: site.domain },
      });
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `${site.siteName} didn’t finish loading your account details yet, so I didn’t want to guess. Tap **Watch live** above to see the page, then tap **I’m signed in — Check now** or say **try now** when it’s ready.`,
      });
      return;
    }

    // Strict post-redirect domain pinning: never cache, assess, or synthesize if dashboardUrl/SPA
    // redirected off the expected site domain (or onto a logout/mutating route in read-only mode)!
    const expectedSiteBase = normalizeBaseDomain(site.domain);
    const ctxSiteBase = ctx.url ? normalizeBaseDomain(ctx.url) : '';
    if (
      expectedSiteBase &&
      ctxSiteBase &&
      (ctxSiteBase !== expectedSiteBase ||
        (!site.isActionIntent && !isAllowedReadOnlyUrl(ctx.url, site.domain)))
    ) {
      steps[steps.length - 1] = {
        id: waitStepId,
        label: `Stopped — redirected away from ${site.domain}`,
        status: 'done',
        privacyTag: 'Blocked',
      };
      syncCard(undefined, true);
      await this.vm.shred(`Stopped off-domain redirect from ${site.domain}`).catch(() => {});
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `I stopped checking ${site.siteName} because the page redirected away from ${site.domain}.`,
      });
      return;
    }

    // Redact prompt context before external cloud LLM calls (never expose raw PII/secrets from memory, connectors, or location!)
    const shouldRedactPrompt = config.redactPiiBeforeModel && config.provider !== 'local_ollama';
    const redactPromptVal = (val: string) =>
      shouldRedactPrompt ? this.vault.redactTextForModel(val, { preserveEmails: true }).redacted : val;
    const safeGoal = shouldRedactPrompt ? this.vault.redactTextForModel(originalGoal).redacted : originalGoal;
    const rawLocation = this.profile.getLocationSummary();
    const safeLocation =
      shouldRedactPrompt && rawLocation ? this.vault.redactTextForModel(rawLocation).redacted : rawLocation;
    const safeConversationCtx = site.conversationContext
      ? shouldRedactPrompt
        ? this.vault.redactTextForModel(site.conversationContext, { preserveEmails: true }).redacted
        : site.conversationContext
      : undefined;

    // Cache strictly PII-redacted landing page + visible nav sections in RAM for instant/deep follow-ups!
    this.recordAuthenticatedSiteContext({
      site,
      vaultRef: this.vault.findByDomain(site.domain)?.vaultRef,
      rememberSession,
      pages: [{ url: ctx.url, title: ctx.title || site.siteName, text: ctx.visibleText }],
      elements: ctx.elements,
    });

    // If user wanted an action (trade, buy, sell, pay, transfer, update, logout), hand off to the
    // interactive action loop right from the signed-in page — protected by mandatory Yes/No confirmation!
    if (site.isActionIntent) {
      const rawMemCtx = this.brain.retrieveAssociativeContext(originalGoal, {
        redactFn: shouldRedactPrompt ? redactPromptVal : undefined,
      });
      const rawConnCtx = this.connectors.toPromptContext(
        this.getSavedBankNames(),
        this.profile.getTimeZone(),
        this.getSavedOtherSiteLabels(),
        shouldRedactPrompt ? redactPromptVal : undefined
      );
      steps[steps.length - 1] = { id: waitStepId, label: `Loaded ${site.siteName} account`, status: 'done' };
      syncCard();
      await this.runRealBrowserTask({
        goal: safeGoal,
        taskKind: 'action',
        siteTarget: site,
        conversationContext: safeConversationCtx,
        intro: '',
        startUrl: '',
        searchQuery: '',
        skipInitialNavigation: true,
        rememberSession,
        existingProgress: { messageId: progressMsgId, steps },
        config,
        memoryContext: shouldRedactPrompt ? this.vault.redactTextForModel(rawMemCtx).redacted : rawMemCtx,
        connectorsContext: shouldRedactPrompt ? this.vault.redactTextForModel(rawConnCtx).redacted : rawConnCtx,
      });
      return;
    }

    // Read-only deep-navigation check: if the user asked for a breakdown, holdings, 401(k)/IRA split,
    // transactions, statements, bills, orders, or trip details (or the landing page has no dollar numbers yet),
    // verify whether this overview page already has the full details — and if NOT, click deeper in read-only mode!
    const goalMayNeedDeepRead =
      Boolean(site.needsNavigation) ||
      !/\$[\d,]+/.test(safeText) ||
      /\b(break\s*(?:it\s+|that\s+)?down|breakdown|by\s+(?:account\s+)?type|allocat(?:ed|ion)|holdings?|positions?|401\s*\(?k\)?|ira|roth|brokerage|stocks?|etfs?|mutual\s+funds?|transactions?|charges?|statements?|recent\s+activity|spending|details|history|orders?|tracking|seat|boarding|bill\s+breakdown|usage|subscriptions?|all\s+(?:my\s+)?accounts?|each\s+account)\b/i.test(
        originalGoal
      );

    const safeTitle = config.redactPiiBeforeModel
      ? this.vault.redactTextForModel(ctx.title || site.siteName).redacted
      : ctx.title || site.siteName;

    if (goalMayNeedDeepRead && ctx.elements.length > 0) {
      const safeElementsForCheck = config.redactPiiBeforeModel
        ? ctx.elements.map((el) => ({
            ...el,
            text: el.text ? this.vault.redactTextForModel(el.text).redacted : el.text,
            ariaLabel: el.ariaLabel ? this.vault.redactTextForModel(el.ariaLabel).redacted : el.ariaLabel,
            placeholder: el.placeholder ? this.vault.redactTextForModel(el.placeholder).redacted : el.placeholder,
            href: el.href ? this.vault.redactTextForModel(el.href).redacted : el.href,
            valuePreview:
              el.isSensitive && el.valuePreview
                ? '[SEALED]'
                : el.valuePreview
                  ? this.vault.redactTextForModel(el.valuePreview).redacted
                  : el.valuePreview,
            options: el.options?.map((o) => ({
              value: this.vault.redactTextForModel(o.value).redacted,
              text: this.vault.redactTextForModel(o.text).redacted,
            })),
          }))
        : ctx.elements;
      const sufficiency = await assessAuthenticatedPageSufficiency(config, {
        goal: safeGoal,
        siteName: site.siteName,
        url: ctx.url,
        title: safeTitle,
        visibleText: safeText,
        elements: safeElementsForCheck,
        needsNavigationHint: Boolean(site.needsNavigation),
        conversationContext: safeConversationCtx,
      });

      if (!sufficiency.sufficient) {
        const rawMemCtx = this.brain.retrieveAssociativeContext(originalGoal, {
        redactFn: shouldRedactPrompt ? redactPromptVal : undefined,
      });
        const rawConnCtx = this.connectors.toPromptContext(
          this.getSavedBankNames(),
          this.profile.getTimeZone(),
          this.getSavedOtherSiteLabels(),
          shouldRedactPrompt ? redactPromptVal : undefined
        );
        steps[steps.length - 1] = {
          id: waitStepId,
          label: `Loaded ${site.siteName} overview — checking full details`,
          status: 'done',
        };
        syncCard();
        await this.runRealBrowserTask({
          goal: safeGoal,
          taskKind: 'action',
          readOnlyNavigation: true,
          navigationHint: sufficiency.navigationHint || sufficiency.missingReason,
          maxStepsOverride: 6,
          siteTarget: site,
          initialPages: [{ url: ctx.url, title: safeTitle, text: safeText }],
          conversationContext: safeConversationCtx,
          intro: '',
          startUrl: '',
          searchQuery: '',
          skipInitialNavigation: true,
          rememberSession,
          existingProgress: { messageId: progressMsgId, steps },
          config,
          memoryContext: shouldRedactPrompt ? this.vault.redactTextForModel(rawMemCtx).redacted : rawMemCtx,
          connectorsContext: shouldRedactPrompt ? this.vault.redactTextForModel(rawConnCtx).redacted : rawConnCtx,
        });
        return;
      }
    }

    // Pure signed-in check/read (landing page already has everything needed): summarize cleanly right in DM!
    this.setActivity('Writing your reply…');
    let answer: string;
    try {
      answer = await synthesizeWebAnswer(config, {
        goal: safeGoal,
        pages: [{ url: ctx.url, title: safeTitle, text: safeText }],
        conversationContext: safeConversationCtx,
        userTimeZone: this.profile.getTimeZone(),
        locationLabel: safeLocation,
      });
    } catch (synthErr) {
      syncCard(undefined, true);
      await this.vm.shred(`Closed private browser after ${site.siteName} read error`).catch(() => {});
      throw synthErr;
    }

    const finalFrame = await this.vm.captureFrame(`Signed in · ${site.siteName}`, config.redactPiiBeforeModel);
    steps[steps.length - 1] = { id: waitStepId, label: 'Ready', status: 'done' };
    syncCard(finalFrame, true);

    this.pushMessage({
      sender: 'haven',
      kind: 'text',
      text: answer,
    });

    // Cleanly close the private browser out of view once the read-only check is done
    // (encrypted trusted session cookies were already saved to .haven-sessions.enc!)
    await this.vm.shred(`Finished checking ${site.siteName} — encrypted session saved`);
  }

  hasPendingConnectPrompt(promptId: string): boolean {
    return this.pendingConnects.has(promptId);
  }

  async resolveConnectPrompt(promptId: string, decision: 'allow' | 'dismiss'): Promise<boolean> {
    if (this.isBusyNow()) return false;
    const pending = this.pendingConnects.get(promptId);
    if (!pending) return false;
    this.pendingConnects.delete(promptId);

    const msg = this.messages.find((m) => m.id === pending.messageId);
    if (msg?.connectPrompt) {
      this.updateMessage(pending.messageId, {
        connectPrompt: {
          ...msg.connectPrompt,
          status: decision === 'allow' ? 'connected' : 'dismissed',
        },
      });
    }

    if (decision === 'dismiss') {
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: "No problem at all — just tell me the details whenever you’d like and I’ll help from here.",
      });
      this.scheduleNextQueuedMessage();
      return true;
    }

    // Only proceed if the app was ACTUALLY connected via real credentials/feed (or bank saved in vault)
    const meta = CONNECTOR_META[pending.connectorId];
    const hasRealConnection =
      this.connectors.isConnected(pending.connectorId) ||
      (pending.connectorId === 'plaid' && this.getSavedBankNames().length > 0);
    if (!hasRealConnection) {
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: `Finish connecting your real ${meta.name} account and then ask me again — I never guess or make up personal data.`,
      });
      this.scheduleNextQueuedMessage();
      return true;
    }

    if (pending.connectorId === 'plaid') {
      this.lastPlaidSyncMs = Date.now();
    }

    await this.handleUserMessage(pending.originalUserMessage, {
      skipPushUser: true,
      ...(pending.originalUserMessageId ? { dedupUserMsgId: pending.originalUserMessageId } : {}),
      ...(pending.fromProactiveAction ? { fromProactiveAction: true } : {}),
      internalPrompt: `The user JUST connected their real ${meta.name}! Now fulfill their original request (answer directly using real data in ${meta.name}, OR emit googleAction if they asked to add/delete a calendar event or send/reply/delete an email): "${pending.originalUserMessage}"`,
    });
    return true;
  }

  private async handleGoogleAction(
    action: GoogleActionIntent,
    rawUserText: string,
    safeReply: string,
    opts?: { fromProactiveAction?: boolean; originalUserMessageId?: string | null }
  ): Promise<void> {
    const requireProactiveApproval = Boolean(opts?.fromProactiveAction);
    const isCal =
      action.type === 'create_calendar_event' ||
      action.type === 'update_calendar_event' ||
      action.type === 'delete_calendar_event';
    const connectorId: ConnectorId = isCal ? 'calendar' : 'gmail';
    const meta = CONNECTOR_META[connectorId];

    // If the user hasn't signed in with Google yet (full OAuth read+write), prompt them cleanly in chat!
    if (!hasGoogleOAuthTokens(this.dataDir)) {
      const promptId = uuid();
      const promptText = isCal
        ? 'I can add or update that right on your Google Calendar — tap below to sign in with Google once and I’ll take care of it right away.'
        : 'I can send or organize that in Gmail for you — tap below to sign in with Google once (I’ll always check with you before sending an email to anyone else).';
      const msg = this.pushMessage({
        sender: 'haven',
        kind: 'connect_prompt',
        text: promptText,
        connectPrompt: {
          id: promptId,
          connectorId,
          name: meta.name,
          providerLabel: meta.providerLabel,
          reason: meta.shortDesc,
          permissionSummary: meta.permissionSummary,
          accessLevel: meta.accessLevel,
          status: 'pending',
        },
      });
      this.pendingConnects.set(promptId, {
        promptId,
        messageId: msg.id,
        connectorId,
        originalUserMessage: rawUserText,
        ...(opts?.originalUserMessageId ? { originalUserMessageId: opts.originalUserMessageId } : {}),
        ...(requireProactiveApproval ? { fromProactiveAction: true } : {}),
      });
      return;
    }

    const userTimeZone = this.profile.getTimeZone();
    const syncAfterMutation = async () => {
      try {
        const synced = await syncGoogleCalendarAndGmail(this.dataDir, userTimeZone);
        this.connectors.replaceRealGoogleData(synced.events, synced.emails, synced.email, {
          sentEmails: synced.sentEmails,
          calendarOk: synced.calendarOk,
          inboxOk: synced.inboxOk,
          sentOk: synced.sentOk,
        });
      } catch {
        // non-fatal
      }
    };

    const resolveAttendeeEmails = async (
      rawList?: string[]
    ): Promise<{
      resolved: string[];
      ambiguous: Array<{ query: string; candidates: Array<{ name: string; email: string }> }>;
      unresolved: string[];
    }> => {
      if (!rawList?.length) return { resolved: [], ambiguous: [], unresolved: [] };
      const learned = this.connectors.getLearnedContacts();
      const inbox = this.connectors.getEmails();
      const sent = this.connectors.getSentEmails();
      const mems = this.memory.list();
      const resolved: string[] = [];
      const ambiguous: Array<{ query: string; candidates: Array<{ name: string; email: string }> }> = [];
      const unresolved: string[] = [];

      for (const entry of rawList) {
        const cleaned = (entry || '').trim();
        if (!cleaned) continue;
        const norm = normalizeAndValidateEmail(cleaned);
        if (norm.valid && norm.email) {
          resolved.push(norm.email.toLowerCase());
          continue;
        }
        const localMatch = resolveRecipientFromContacts(cleaned, learned, inbox, sent, mems);
        if (localMatch.status === 'matched') {
          resolved.push(localMatch.contact.email);
          continue;
        }
        if (localMatch.status === 'ambiguous') {
          ambiguous.push({
            query: cleaned,
            candidates: localMatch.candidates.slice(0, 4).map((c) => ({ name: c.name, email: c.email })),
          });
          continue;
        }
        const remote = await searchGmailForContact(cleaned, this.dataDir);
        if (remote.length === 1 || (remote.length > 1 && remote[0].count >= remote[1].count * 2)) {
          resolved.push(remote[0].email);
        } else if (remote.length > 1) {
          ambiguous.push({
            query: cleaned,
            candidates: remote.slice(0, 4).map((c) => ({ name: c.name, email: c.email })),
          });
        } else {
          unresolved.push(cleaned);
        }
      }
      return { resolved: Array.from(new Set(resolved)), ambiguous, unresolved };
    };

    const parseEventIndex = (ref: string, maxLen: number): number | null => {
      const m = ref.trim().match(/^\[?E(\d+)\]?$/i);
      if (!m) return null;
      const idx = Number(m[1]) - 1;
      return idx >= 0 && idx < maxLen ? idx : null;
    };

    const parseMessageIndex = (ref: string, maxLen: number): number | null => {
      const m = ref.trim().match(/^\[?M(\d+)\]?$/i);
      if (!m) return null;
      const idx = Number(m[1]) - 1;
      return idx >= 0 && idx < maxLen ? idx : null;
    };

    if (action.type === 'create_calendar_event') {
      const title = cleanReminderTitle(action.title);
      const resolved = resolveReminderDue(action.dateTimeText || '', rawUserText, new Date(), userTimeZone);
      if (resolved.inferredFallback) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `Sure — what day and time should I put **${title}** on your Google Calendar?`,
        });
        return;
      }
      if (!resolved.hasTimeSpec) {
        const dayOnly = new Date(resolved.dueAt).toLocaleDateString('en-US', {
          timeZone: userTimeZone,
          weekday: 'long',
          month: 'short',
          day: 'numeric',
        });
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `Sure — what time should I put **${title}** on your Google Calendar for **${dayOnly}**?`,
        });
        return;
      }
      const startMs = new Date(resolved.dueAt).getTime();
      const durationMin = Math.min(480, Math.max(15, Number(action.durationMinutes) || 60));
      const endDate = new Date(startMs + durationMin * 60_000);
      const endIso = endDate.toISOString();
      const endTimeLabel = endDate.toLocaleTimeString('en-US', {
        timeZone: userTimeZone,
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      });
      const attendeeRes = await resolveAttendeeEmails(action.attendees);
      if (attendeeRes.ambiguous.length > 0) {
        const first = attendeeRes.ambiguous[0];
        const choices = first.candidates.map((c) => `- **${c.name}** (${c.email})`).join('\n');
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I found a few contacts matching **${first.query}** — which one should I invite to **${title}**?\n\n${choices}`,
        });
        return;
      }
      if (attendeeRes.unresolved.length > 0) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I couldn’t find an email address for **${attendeeRes.unresolved.join(', ')}** in your contacts or Gmail yet — what email address should I invite to **${title}**?`,
        });
        return;
      }
      const attendees = attendeeRes.resolved;

      const executeCreate = async () => {
        try {
          const created = await createGoogleCalendarEvent(
            {
              title,
              startIso: resolved.dueAt,
              endIso,
              location: action.location,
              notes: action.notes,
              attendees,
            },
            this.dataDir,
            userTimeZone
          );
          for (const att of attendees) {
            this.connectors.recordContactInteraction({ email: att, source: 'calendar' });
          }
          await syncAfterMutation();
          const locBit = action.location ? ` at **${action.location}**` : '';
          const invBit = attendees.length ? ` *(invited ${attendees.join(', ')})*` : '';
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Added **${created.title}** to your Google Calendar for **${resolved.dueLabel} – ${endTimeLabel}**${locBit}${invBit}.`,
          });
        } catch (err) {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `I couldn’t add **${title}** to your Google Calendar right now (${err instanceof Error ? err.message : 'please try again'}).`,
          });
        }
      };

      // Any mutation triggered by a proactive button, NOT explicitly requested by rawUserText with a write verb,
      // OR inviting an external attendee email not explicitly present in rawUserText ALWAYS requires 1-tap Yes/No
      // approval (indirect prompt-injection defense against emails/calendar/websites)!
      const userRequestedCalCreate =
        /\b(add|put|create|schedule|book|set\s+up|block\s+off|invite|make\s+an?\s+(?:event|appointment|meeting)|remind\s+me|añad|agreg|pon|programa|ajoute|ajoutez|planifie|trag\s+.*\s+ein|erstell)\b/i.test(
          rawUserText
        );
      const lowerRawForCreate = rawUserText.toLowerCase();
      const hasUnmentionedAttendee = attendees.some(
        (email) => !lowerRawForCreate.includes(email.toLowerCase())
      );
      if (requireProactiveApproval || !userRequestedCalCreate || hasUnmentionedAttendee) {
        const approvalId = uuid();
        const details: Array<{ label: string; value: string }> = [
          { label: 'Event', value: title },
          { label: 'When', value: `${resolved.dueLabel} – ${endTimeLabel}` },
        ];
        if (action.location) details.push({ label: 'Where', value: action.location });
        if (attendees.length) details.push({ label: 'Invite', value: attendees.join(', ') });
        const approvalMsg = this.pushMessage({
          sender: 'haven',
          kind: 'approval',
          text: '',
          approval: {
            id: approvalId,
            title: 'Add Calendar Event',
            description: 'Double-check the details below — tap Yes to add this to your Google Calendar.',
            merchantOrSite: 'Google Calendar',
            details,
            riskLevel: 'submission',
            status: 'pending',
          },
        });
        this.pendingApproval = {
          approvalId,
          messageId: approvalMsg.id,
          onApprove: executeCreate,
          onReject: async () => {
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: 'No problem — I didn’t add anything to your calendar.',
            });
          },
        };
        return;
      }

      // Low-risk reversible action on the user's own calendar: execute immediately without a confirmation card!
      await executeCreate();
      return;
    }

    if (action.type === 'update_calendar_event') {
      const events = this.connectors.getEvents();
      let target: CalendarEvent | undefined;
      if (action.eventRef) {
        const idx = parseEventIndex(action.eventRef, Math.min(events.length, 35));
        if (idx !== null) target = events[idx];
      }
      if (!target && action.matchTitle) {
        const ranked = events
          .map((ev) => ({
            ev,
            score: Math.max(
              scoreItemMatch(action.matchTitle || '', [ev.title], [ev.location, ev.notes]),
              scoreItemMatch(rawUserText, [ev.title], [ev.location])
            ),
          }))
          .filter((x) => x.score >= 35)
          .sort((a, b) => b.score - a.score);
        if (ranked[0] && ranked[0].score >= 55 && (!ranked[1] || ranked[0].score - ranked[1].score >= 15)) {
          target = ranked[0].ev;
        } else if (ranked.length > 0) {
          const choices = ranked
            .slice(0, 4)
            .map((r) => `- **${r.ev.title}** (${formatCalendarEventWindow(r.ev.startIso || r.ev.start, r.ev.end, userTimeZone)})`)
            .join('\n');
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Which event did you want me to update?\n\n${choices}`,
          });
          return;
        }
      }
      if (!target) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I couldn’t find that upcoming event on your Google Calendar to update.`,
        });
        return;
      }

      const patch: {
        title?: string;
        startIso?: string;
        endIso?: string;
        allDayStartDate?: string;
        allDayEndDate?: string;
        location?: string;
        notes?: string;
        addAttendees?: string[];
      } = {};
      if (action.newTitle) patch.title = cleanReminderTitle(action.newTitle);
      if (action.newLocation) patch.location = action.newLocation;
      if (action.newNotes) patch.notes = action.newNotes;

      let newWhenLabel = '';
      if (action.newDateTimeText) {
        const resolved = resolveReminderDue(action.newDateTimeText, rawUserText, new Date(), userTimeZone);
        if (resolved.inferredFallback) {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Sure — what exact day and time should I move **${target.title}** to?`,
          });
          return;
        }

        const rawTargetStart = target.startIso || target.start || '';
        const isAllDayTarget = /^\d{4}-\d{2}-\d{2}$/.test(rawTargetStart);

        if (isAllDayTarget && !resolved.hasTimeSpec) {
          // Preserve all-day event semantics & exact multi-day span!
          const origStartMs = Date.parse(`${rawTargetStart}T00:00:00Z`);
          const origEndMs = /^\d{4}-\d{2}-\d{2}$/.test(target.end || '')
            ? Date.parse(`${target.end}T00:00:00Z`)
            : Number.NaN;
          const origDays =
            !Number.isNaN(origStartMs) && !Number.isNaN(origEndMs) && origEndMs > origStartMs
              ? Math.max(1, Math.round((origEndMs - origStartMs) / 86_400_000))
              : 1;
          const nextZ = getZonedParts(new Date(resolved.dueAt), userTimeZone);
          const nextEndZ = addCalendarDays({ year: nextZ.year, month: nextZ.month, day: nextZ.day }, origDays);
          const pad2 = (n: number) => String(n).padStart(2, '0');
          patch.allDayStartDate = `${nextZ.year}-${pad2(nextZ.month)}-${pad2(nextZ.day)}`;
          patch.allDayEndDate = `${nextEndZ.year}-${pad2(nextEndZ.month)}-${pad2(nextEndZ.day)}`;
          newWhenLabel = new Date(resolved.dueAt).toLocaleDateString('en-US', {
            timeZone: userTimeZone,
            weekday: 'short',
            month: 'short',
            day: 'numeric',
          });
        } else {
          // Timed reschedule (or date-only shift of a timed event preserving its existing clock time!)
          const origStartDate = new Date(rawTargetStart);
          const origStartMs = origStartDate.getTime();
          const origEndMs = target.end ? new Date(target.end).getTime() : Number.NaN;
          let nextStartDate = new Date(resolved.dueAt);

          if (!resolved.hasTimeSpec && !isAllDayTarget && !Number.isNaN(origStartMs)) {
            const nextZ = getZonedParts(nextStartDate, userTimeZone);
            const origZ = getZonedParts(origStartDate, userTimeZone);
            nextStartDate = zonedWallClockToDate(
              {
                year: nextZ.year,
                month: nextZ.month,
                day: nextZ.day,
                hour: origZ.hour,
                minute: origZ.minute,
              },
              userTimeZone
            );
          }

          const origDurationMin =
            !isAllDayTarget && !Number.isNaN(origStartMs) && !Number.isNaN(origEndMs) && origEndMs > origStartMs
              ? Math.min(14 * 24 * 60, Math.max(15, Math.round((origEndMs - origStartMs) / 60_000)))
              : 60;
          const durationMin = action.newDurationMinutes
            ? Math.min(14 * 24 * 60, Math.max(15, action.newDurationMinutes))
            : origDurationMin;
          const nextEndDate = new Date(nextStartDate.getTime() + durationMin * 60_000);
          patch.startIso = nextStartDate.toISOString();
          patch.endIso = nextEndDate.toISOString();
          const startLabel = formatDayAndTimeInZone(nextStartDate, userTimeZone, true);
          const endTimeLabel = nextEndDate.toLocaleTimeString('en-US', {
            timeZone: userTimeZone,
            hour: 'numeric',
            minute: '2-digit',
            timeZoneName: 'short',
          });
          newWhenLabel = `${startLabel} – ${endTimeLabel}`;
        }
      }

      const addedAttRes = await resolveAttendeeEmails(action.addAttendees);
      if (addedAttRes.ambiguous.length > 0) {
        const first = addedAttRes.ambiguous[0];
        const choices = first.candidates.map((c) => `- **${c.name}** (${c.email})`).join('\n');
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I found a few contacts matching **${first.query}** — which one should I invite to **${target.title}**?\n\n${choices}`,
        });
        return;
      }
      if (addedAttRes.unresolved.length > 0) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I couldn’t find an email address for **${addedAttRes.unresolved.join(', ')}** in your contacts or Gmail yet — what email address should I invite to **${target.title}**?`,
        });
        return;
      }
      const addedAtts = addedAttRes.resolved;
      if (addedAtts.length) {
        patch.addAttendees = addedAtts;
      }

      if (Object.keys(patch).length === 0) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `What would you like me to change on **${target.title}** (new time, title, or location)?`,
        });
        return;
      }

      const executeUpdate = async () => {
        try {
          const updated = await updateGoogleCalendarEvent(target.id, patch, this.dataDir, userTimeZone);
          for (const att of addedAtts) {
            this.connectors.recordContactInteraction({ email: att, source: 'calendar' });
          }
          await syncAfterMutation();
          const whenPart = newWhenLabel ? ` to **${newWhenLabel}**` : '';
          const locPart = patch.location ? ` at **${patch.location}**` : '';
          const attPart = addedAtts.length ? ` *(invited ${addedAtts.join(', ')})*` : '';
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Updated **${updated.title}**${whenPart}${locPart}${attPart} on your Google Calendar.`,
          });
        } catch (err) {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `I couldn’t update **${target.title}** right now (${err instanceof Error ? err.message : 'please try again'}).`,
          });
        }
      };

      const userRequestedCalUpdate =
        /\b(move|reschedule|shift|push\s+back|bump|postpone|delay|extend|shorten|rename|edit\s+(?:my|the|that)|update\s+(?:my|the|that)\s+(?:event|meeting|appointment|calendar|invite)|change\s+(?:my|the|that)\s+(?:event|meeting|appointment|time|date|location|title)|invite\s+.+\s+to|add\s+.+\s+to\s+(?:my|the|that)\s+(?:event|meeting|appointment|invite|calendar)|cambia|mueve|reprograma|modifie|déplace|verschieb)\b/i.test(
          rawUserText
        );
      const updateWhenStr = formatCalendarEventWindow(target.startIso || target.start, target.end, userTimeZone);
      const updateMatchScore = scoreItemMatch(
        rawUserText,
        [target.title],
        [target.location, target.notes, updateWhenStr]
      );
      const updateTimeTokens =
        rawUserText
          .toLowerCase()
          .match(
            /\b(today|tomorrow|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/g
          ) || [];
      const normalizedUpdateWhen = updateWhenStr.toLowerCase().replace(/\s+/g, '');
      const updateTemporalMatch = updateTimeTokens.some((tok) => {
        const clean = tok.replace(/\s+/g, '');
        if (clean === 'today' || clean === 'tomorrow') return normalizedUpdateWhen.includes(clean);
        if (/^\d/.test(clean)) return normalizedUpdateWhen.includes(clean.replace(/:00(?=[ap]m$)/, ''));
        return normalizedUpdateWhen.includes(clean.slice(0, 3));
      });
      const lowerRawForUpdate = rawUserText.toLowerCase();
      const hasUnmentionedAddedAttendee = addedAtts.some(
        (email) => !lowerRawForUpdate.includes(email.toLowerCase())
      );
      const updateTargetUngrounded = updateMatchScore < 35 && !updateTemporalMatch;
      if (requireProactiveApproval || !userRequestedCalUpdate || hasUnmentionedAddedAttendee || updateTargetUngrounded) {
        const approvalId = uuid();
        const details: Array<{ label: string; value: string }> = [{ label: 'Event', value: target.title }];
        if (newWhenLabel) details.push({ label: 'New time', value: newWhenLabel });
        if (patch.title) details.push({ label: 'New title', value: patch.title });
        if (patch.location) details.push({ label: 'Location', value: patch.location });
        if (addedAtts.length) details.push({ label: 'Add invitees', value: addedAtts.join(', ') });
        const approvalMsg = this.pushMessage({
          sender: 'haven',
          kind: 'approval',
          text: '',
          approval: {
            id: approvalId,
            title: 'Update Calendar Event',
            description: 'Double-check the change below — tap Yes to update your Google Calendar.',
            merchantOrSite: 'Google Calendar',
            details,
            riskLevel: 'submission',
            status: 'pending',
          },
        });
        this.pendingApproval = {
          approvalId,
          messageId: approvalMsg.id,
          onApprove: executeUpdate,
          onReject: async () => {
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: `No problem — I left **${target.title}** unchanged on your calendar.`,
            });
          },
        };
        return;
      }

      await executeUpdate();
      return;
    }

    if (action.type === 'delete_calendar_event') {
      const events = this.connectors.getEvents();
      const targets: CalendarEvent[] = [];
      const seenIds = new Set<string>();

      // 1. Prefer explicit [E#] refs chosen holistically by the 120B router (handles multi-leg trips, blocks, return flights!)
      let cameFromEventRefs = false;
      if (Array.isArray(action.eventRefs) && action.eventRefs.length > 0) {
        for (const ref of action.eventRefs) {
          const idx = parseEventIndex(ref, Math.min(events.length, 35));
          if (idx !== null) {
            const ev = events[idx];
            if (!seenIds.has(ev.id)) {
              seenIds.add(ev.id);
              targets.push(ev);
            }
          }
        }
        cameFromEventRefs = targets.length > 0;
      }

      // 2. Fallback to weighted keyword match when router didn't supply valid [E#] refs
      if (targets.length === 0) {
        const ranked = events
          .map((ev) => ({
            ev,
            score: Math.max(
              scoreItemMatch(action.matchTitle, [ev.title], [ev.location, ev.notes]),
              scoreItemMatch(rawUserText, [ev.title], [ev.location])
            ),
          }))
          .filter((x) => x.score >= 30)
          .sort((a, b) => b.score - a.score);

        const top = ranked[0];
        if (!top) {
          const listPreview = events.length
            ? `\n\nHere’s what I see coming up:\n${events
                .slice(0, 6)
                .map((e) => `- **${e.title}** (${formatCalendarEventWindow(e.startIso || e.start, e.end, userTimeZone)})`)
                .join('\n')}`
            : '';
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `I couldn’t find an upcoming event matching “${action.matchTitle}” on your Google Calendar.${listPreview}`,
          });
          return;
        }

        const wantsMultiple = /\b(all|both|trip|weekend|flights|legs|everything|meetings|events|entire|whole)\b/i.test(
          rawUserText
        );
        const runnerUp = ranked[1];
        if (wantsMultiple) {
          for (const r of ranked) {
            if (r.score >= 65 && !seenIds.has(r.ev.id)) {
              seenIds.add(r.ev.id);
              targets.push(r.ev);
            }
          }
        }
        if (targets.length === 0) {
          if (top.score < 55 || (runnerUp && top.score - runnerUp.score < 15)) {
            const choices = ranked
              .slice(0, 4)
              .map((r) => `- **${r.ev.title}** (${formatCalendarEventWindow(r.ev.startIso || r.ev.start, r.ev.end, userTimeZone)})`)
              .join('\n');
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text:
                ranked.length === 1
                  ? `Just to be sure I remove the right event — did you mean this one?\n\n${choices}`
                  : `I see a few matching events — did you want me to remove all of these or just one?\n\n${choices}`,
            });
            return;
          }
          targets.push(top.ev);
        }
      }

      const executeCalendarRemovals = async () => {
        const removed: CalendarEvent[] = [];
        const failed: string[] = [];
        for (const ev of targets) {
          try {
            await deleteGoogleCalendarEvent(ev.id, this.dataDir);
            removed.push(ev);
          } catch {
            failed.push(ev.title);
          }
        }
        await syncAfterMutation();
        if (removed.length === 1 && failed.length === 0) {
          const ev = removed[0];
          const when = formatCalendarEventWindow(ev.startIso || ev.start, ev.end, userTimeZone);
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Removed **${ev.title}** (${when}) from your Google Calendar.`,
          });
          return;
        }
        const bullets = removed
          .map((ev) => `- **${ev.title}** (${formatCalendarEventWindow(ev.startIso || ev.start, ev.end, userTimeZone)})`)
          .join('\n');
        const failNote = failed.length ? `\n\n*(Couldn’t remove: ${failed.join(', ')})*` : '';
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text:
            removed.length > 0
              ? `Removed all **${removed.length}** related events from your Google Calendar:\n\n${bullets}${failNote}`
              : `I couldn’t remove those calendar events right now — please try again.`,
        });
      };

      // Sanity-validate single LLM-selected event (whether via [E#] refs OR matchTitle!) strictly against
      // rawUserText so indirect prompt injection from emails/websites can NEVER wipe an unrelated calendar event!
      const userRequestedCalDelete =
        /\b(delete|remove|erase|wipe|get\s+rid\s+of|clear\s+(?:out|my)|cancel\s+(?:my|the|that|this)|take\s+(?:.+\s+)?off\s+(?:my\s+)?calendar|elimina|borra|cancela|supprime|annule|lösch|absag)\b/i.test(
          rawUserText
        );
      void cameFromEventRefs;
      if (targets.length === 1) {
        const ev = targets[0];
        const whenStr = formatCalendarEventWindow(ev.startIso || ev.start, ev.end, userTimeZone);
        const matchScore = scoreItemMatch(rawUserText, [ev.title], [ev.location, ev.notes, whenStr]);
        const timeOrDayTokens =
          rawUserText
            .toLowerCase()
            .match(
              /\b(today|tomorrow|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/g
            ) || [];
        const normalizedWhen = whenStr.toLowerCase().replace(/\s+/g, '');
        const hasTemporalMatch = timeOrDayTokens.some((tok) => {
          const clean = tok.replace(/\s+/g, '');
          if (clean === 'today' || clean === 'tomorrow') return normalizedWhen.includes(clean);
          if (/^\d/.test(clean)) return normalizedWhen.includes(clean.replace(/:00(?=[ap]m$)/, ''));
          return normalizedWhen.includes(clean.slice(0, 3));
        });
        if (matchScore < 35 && !hasTemporalMatch) {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Just to be sure I remove the right event — did you want me to remove **${ev.title}** (${whenStr})?`,
          });
          return;
        }
      }

      // Single clearly matched event from direct user chat: execute immediately (low-friction!).
      // 2+ events, proactive buttons, OR turns without explicit delete wording: show a 1-tap Yes/No confirmation card first!
      if (targets.length >= 2 || requireProactiveApproval || !userRequestedCalDelete) {
        const approvalId = uuid();
        const approvalMsg = this.pushMessage({
          sender: 'haven',
          kind: 'approval',
          text: '',
          approval: {
            id: approvalId,
            title:
              targets.length === 1
                ? 'Remove Calendar Event'
                : `Remove ${targets.length} Calendar Events`,
            description:
              targets.length === 1
                ? 'Double-check this event below — tap Yes to remove it from your Google Calendar.'
                : 'Double-check all related events below — tap Yes to remove them from your Google Calendar.',
            merchantOrSite: 'Google Calendar',
            details: targets.slice(0, 8).map((ev) => ({
              label: ev.title.slice(0, 36),
              value: formatCalendarEventWindow(ev.startIso || ev.start, ev.end, userTimeZone),
            })),
            riskLevel: 'submission',
            status: 'pending',
          },
        });
        this.pendingApproval = {
          approvalId,
          messageId: approvalMsg.id,
          onApprove: executeCalendarRemovals,
          onReject: async () => {
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text:
                targets.length === 1
                  ? 'No problem — I kept that event on your calendar.'
                  : 'No problem — I kept all of those events on your calendar.',
            });
          },
        };
        return;
      }

      await executeCalendarRemovals();
      return;
    }

    if (action.type === 'send_email') {
      const emails = this.connectors.getEmails();
      const sentEmails = this.connectors.getSentEmails();
      const learnedContacts = this.connectors.getLearnedContacts();
      const memoryItems = this.memory.list();

      const rawActionTo = (action.to || '').trim();
      let resolvedTo = '';
      let resolvedRecipientName = '';
      let correctedFrom: string | undefined;
      let alternateContactHint = '';
      let threadId: string | undefined;
      let resolvedSubject = (action.subject || '').trim();
      let resolvedBody = (action.body || '').trim();

      const priorHavenMsg = [...this.messages]
        .reverse()
        .find((m) => m.sender === 'haven' && m.kind === 'text');
      const isFollowUpToEmailPrompt = Boolean(
        priorHavenMsg &&
          /what email address should i send it to|what would you like me to say in the email to|which .* should i email|missing its (?:domain )?ending|looks incomplete|did you mean one of these/i.test(
            priorHavenMsg.text
          )
      );
      const recentUserTexts = this.messages
        .filter((m) => m.sender === 'user')
        .slice(-4)
        .reverse()
        .map((m) => m.text);

      // 1. Check for an explicit email (complete OR partial/missing-TLD like "michael@gmail") in current turn / action
      const userNorm = normalizeAndValidateEmail(rawUserText);
      const actionNorm = normalizeAndValidateEmail(rawActionTo);

      // Prefer user's raw text when they typed a partial/typoed address (e.g. "michael@gmail" or "john@mycompany")
      // so we never silently trust an LLM guess for an unknown partial address; otherwise prefer the router's targeted actionNorm.
      const rawPartialFromUser = rawUserText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/)?.[0] || '';
      const chosenNorm = userNorm.partialAddress
        ? null
        : userNorm.correctedFrom && userNorm.valid
          ? userNorm
          : actionNorm.valid
            ? actionNorm
            : userNorm.valid
              ? userNorm
              : null;

      if (chosenNorm?.valid && chosenNorm.email) {
        if (chosenNorm.correctedFrom) {
          // User typed a partial/typoed address like "michael@gmail" — check Learned Contacts first in case we know their exact address!
          const partialCheck = resolveRecipientFromContacts(
            chosenNorm.correctedFrom,
            learnedContacts,
            emails,
            sentEmails,
            memoryItems
          );
          if (
            partialCheck.status === 'matched' &&
            partialCheck.contact.email.toLowerCase() === chosenNorm.email.toLowerCase()
          ) {
            resolvedTo = partialCheck.contact.email;
            resolvedRecipientName = partialCheck.contact.name;
            correctedFrom = chosenNorm.correctedFrom;
          } else if (partialCheck.status === 'ambiguous') {
            const list = partialCheck.candidates
              .slice(0, 4)
              .map((c) => `- **${c.name}** (${c.email})`)
              .join('\n');
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: `“**${chosenNorm.correctedFrom}**” could match a few contacts — did you mean one of these (or **${chosenNorm.email}**)?\n\n${list}`,
            });
            return;
          } else {
            resolvedTo = chosenNorm.email;
            correctedFrom = chosenNorm.correctedFrom;
            if (partialCheck.status === 'matched') {
              alternateContactHint = ` (Note: your contacts also have ${partialCheck.contact.name} <${partialCheck.contact.email}>)`;
            }
          }
        } else {
          resolvedTo = chosenNorm.email;
        }
      } else if (rawPartialFromUser || userNorm.partialAddress || actionNorm.partialAddress) {
        const partial = rawPartialFromUser || userNorm.partialAddress || actionNorm.partialAddress || '';
        const partialCheck = resolveRecipientFromContacts(
          partial,
          learnedContacts,
          emails,
          sentEmails,
          memoryItems
        );
        if (partialCheck.status === 'matched') {
          resolvedTo = partialCheck.contact.email;
          resolvedRecipientName = partialCheck.contact.name;
          correctedFrom = partial;
        } else if (partialCheck.status === 'ambiguous') {
          const list = partialCheck.candidates
            .slice(0, 4)
            .map((c) => `- **${c.name}** (${c.email})`)
            .join('\n');
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `“**${partial}**” looks incomplete — did you mean one of these contacts?\n\n${list}`,
          });
          return;
        } else {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `“**${partial}**” looks incomplete (missing its domain ending like \`.com\` or \`.org\`) — what’s the full email address you’d like me to send it to?`,
          });
          return;
        }
      } else {
        // 2. Resolve person name or reply target via Learned Contacts (Sent + Inbox + Calendar + Memory) -> Live Gmail History!
        const lookupQuery = (action.replyToQuery || rawActionTo || '').trim();
        if (action.replyToQuery) {
          const rankedInbox = emails
            .map((em) => ({
              em,
              score: scoreItemMatch(action.replyToQuery || '', [em.from, em.fromEmail, em.subject], [em.snippet]),
            }))
            .filter((x) => x.score >= 45 && Boolean(x.em.fromEmail))
            .sort((a, b) => b.score - a.score);
          if (rankedInbox[0]?.em.fromEmail) {
            resolvedTo = rankedInbox[0].em.fromEmail;
            resolvedRecipientName = rankedInbox[0].em.from;
            threadId = rankedInbox[0].em.threadId;
            if (!resolvedSubject) {
              resolvedSubject = /^re:/i.test(rankedInbox[0].em.subject)
                ? rankedInbox[0].em.subject
                : `Re: ${rankedInbox[0].em.subject}`;
            }
          }
        }

        if (!resolvedTo && lookupQuery) {
          const contactRes = resolveRecipientFromContacts(
            lookupQuery,
            learnedContacts,
            emails,
            sentEmails,
            memoryItems
          );
          if (contactRes.status === 'matched') {
            resolvedTo = contactRes.contact.email;
            resolvedRecipientName = contactRes.contact.name;
          } else if (contactRes.status === 'ambiguous') {
            const list = contactRes.candidates
              .map((c) => `- **${c.name}** (${c.email})`)
              .join('\n');
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: `I found a few contacts matching **${lookupQuery}** — which one should I email?\n\n${list}`,
            });
            return;
          } else {
            // Search the user's wider Gmail history (older Sent + Inbox threads) before ever asking!
            const remoteHits = await searchGmailForContact(lookupQuery, this.dataDir);
            if (remoteHits.length === 1 || (remoteHits.length > 1 && remoteHits[0].count >= remoteHits[1].count * 2)) {
              resolvedTo = remoteHits[0].email;
              resolvedRecipientName = remoteHits[0].name;
              this.connectors.recordContactInteraction({
                email: remoteHits[0].email,
                name: remoteHits[0].name,
                source: 'inbox',
              });
            } else if (remoteHits.length > 1) {
              const list = remoteHits
                .slice(0, 4)
                .map((c) => `- **${c.name}** (${c.email})`)
                .join('\n');
              this.pushMessage({
                sender: 'haven',
                kind: 'text',
                text: `I found a few people matching **${lookupQuery}** in your Gmail history — which one should I email?\n\n${list}`,
              });
              return;
            }
          }
        }

        // 3. Follow-up recovery if user just answered Haven's previous "what email address?" prompt
        if (!resolvedTo && isFollowUpToEmailPrompt) {
          for (const candidateTxt of [priorHavenMsg?.text || '', ...recentUserTexts]) {
            const prevNorm = normalizeAndValidateEmail(candidateTxt);
            if (prevNorm.valid && prevNorm.email) {
              resolvedTo = prevNorm.email;
              correctedFrom = prevNorm.correctedFrom;
              break;
            }
          }
        }
      }

      // Final strict RFC email validation — NEVER put a broken or half-formed address on a send card!
      const finalCheck = normalizeAndValidateEmail(resolvedTo);
      if (!finalCheck.valid || !finalCheck.email) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: rawActionTo
            ? `I checked your contacts and recent Gmail, and couldn’t find an email address for **${rawActionTo}** yet — what email address should I send it to?`
            : `I’d be happy to send that email — what email address should I send it to?`,
        });
        return;
      }
      resolvedTo = finalCheck.email;

      // Recover quoted body from the current turn (or immediately preceding email request if answering Haven's address prompt)
      if (!resolvedBody || resolvedBody === resolvedTo) {
        const bodyCandidates = isFollowUpToEmailPrompt ? [rawUserText, ...recentUserTexts] : [rawUserText];
        for (const ut of bodyCandidates) {
          const quoted = ut.match(/(?:says?|saying|body|message|write|text)\s*[:\-]?\s*["“']([^"”']{2,400})["”']/i);
          if (quoted?.[1]?.trim()) {
            resolvedBody = quoted[1].trim();
            break;
          }
        }
      }

      if (!resolvedSubject) resolvedSubject = 'Quick note';
      if (!resolvedBody) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `What would you like me to say in the email to **${resolvedRecipientName ? `${resolvedRecipientName} (${resolvedTo})` : resolvedTo}**?`,
        });
        return;
      }

      const toDisplay =
        resolvedRecipientName && resolvedRecipientName.toLowerCase() !== resolvedTo.toLowerCase()
          ? `${resolvedRecipientName} <${resolvedTo}>`
          : resolvedTo;
      const cardDescription = correctedFrom
        ? `Updated “${correctedFrom}” → ${resolvedTo}${alternateContactHint} — double-check before tapping Yes.`
        : 'Review your message below — tap Yes to send it from your Gmail.';

      const approvalId = uuid();
      const approvalMsg = this.pushMessage({
        sender: 'haven',
        kind: 'approval',
        text: '',
        approval: {
          id: approvalId,
          title: threadId ? 'Send Reply via Gmail' : 'Send Email via Gmail',
          description: cardDescription,
          merchantOrSite: 'Gmail',
          details: [
            { label: 'To', value: toDisplay },
            { label: 'Subject', value: resolvedSubject },
            { label: 'Message', value: resolvedBody.slice(0, 1200) },
          ],
          riskLevel: 'submission',
          status: 'pending',
        },
      });

      this.pendingApproval = {
        approvalId,
        messageId: approvalMsg.id,
        onApprove: async () => {
          await sendGoogleEmail(
            {
              to: resolvedTo,
              subject: resolvedSubject,
              body: resolvedBody,
              threadId,
            },
            this.dataDir
          );
          this.connectors.recordContactInteraction({
            email: resolvedTo,
            name: resolvedRecipientName || undefined,
            source: 'sent',
          });
          void syncAfterMutation();
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Sent your email to **${toDisplay}** (*${resolvedSubject}*).`,
          });
        },
        onReject: async () => {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: 'No problem — I didn’t send that email.',
          });
        },
      };
      return;
    }

    if (action.type === 'delete_email') {
      const emails = this.connectors.getEmails();
      const targets: EmailSnippet[] = [];
      const seenIds = new Set<string>();

      // 1. Prefer explicit [M#] refs chosen by the 120B router (supports single or multi-email cleanup!)
      let cameFromMessageRefs = false;
      if (Array.isArray(action.messageRefs) && action.messageRefs.length > 0) {
        for (const ref of action.messageRefs) {
          const idx = parseMessageIndex(ref, Math.min(emails.length, 15));
          if (idx !== null) {
            const em = emails[idx];
            if (!seenIds.has(em.id)) {
              seenIds.add(em.id);
              targets.push(em);
            }
          }
        }
        cameFromMessageRefs = targets.length > 0;
      }

      // 2. Fallback to weighted keyword matcher
      if (targets.length === 0) {
        const ranked = emails
          .map((em) => ({
            em,
            score: Math.max(
              scoreItemMatch(action.matchQuery, [em.from, em.fromEmail, em.subject], [em.snippet]),
              scoreItemMatch(rawUserText, [em.from, em.fromEmail, em.subject])
            ),
          }))
          .filter((x) => x.score >= 30)
          .sort((a, b) => b.score - a.score);

        const top = ranked[0];
        if (!top) {
          const listPreview = emails.length
            ? `\n\nHere are the most recent emails in your inbox:\n${emails
                .slice(0, 5)
                .map((m) => `- **${m.from}:** ${m.subject}`)
                .join('\n')}`
            : '';
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `I couldn’t find an email matching “${action.matchQuery}” in your recent inbox.${listPreview}`,
          });
          return;
        }

        const wantsMultiple = /\b(all|those|these|emails|promos|newsletters|messages)\b/i.test(rawUserText);
        if (wantsMultiple) {
          for (const r of ranked) {
            if (r.score >= 65 && !seenIds.has(r.em.id)) {
              seenIds.add(r.em.id);
              targets.push(r.em);
            }
          }
        }
        if (targets.length === 0) {
          const runnerUp = ranked[1];
          if (top.score < 55 || (runnerUp && top.score - runnerUp.score < 15)) {
            const choices = ranked
              .slice(0, 4)
              .map((r) => `- **${r.em.from}:** ${r.em.subject}`)
              .join('\n');
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text:
                ranked.length === 1
                  ? `Just to be sure I trash the right email — did you mean this one?\n\n${choices}`
                  : `I found a couple matching emails — which one should I move to Trash?\n\n${choices}`,
            });
            return;
          }
          targets.push(top.em);
        }
      }

      const executeTrash = async () => {
        const trashed: EmailSnippet[] = [];
        for (const em of targets) {
          try {
            await trashGoogleEmail(em.id, this.dataDir);
            trashed.push(em);
          } catch {
            // continue trashing remaining
          }
        }
        await syncAfterMutation();
        if (trashed.length === 1) {
          const em = trashed[0];
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Moved **“${em.subject}”** from **${em.from}** to Gmail Trash *(recoverable for 30 days if you ever need it back)*.`,
          });
          return;
        }
        if (trashed.length > 1) {
          const bullets = trashed.map((em) => `- **${em.from}:** “${em.subject}”`).join('\n');
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Moved **${trashed.length}** emails to Gmail Trash *(recoverable for 30 days)*:\n\n${bullets}`,
          });
          return;
        }
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I couldn’t move those emails to Trash right now — please try again.`,
        });
      };

      // Sanity-validate single LLM-selected email (whether via [M#] refs OR matchQuery!) strictly against
      // rawUserText so indirect prompt injection from emails/websites can NEVER trash an unrelated message!
      const userRequestedEmailDelete =
        /\b(delete|trash|remove|erase|clear\s+(?:out|my)|wipe|get\s+rid\s+of|clean\s+up|move\s+(?:.+\s+)?to\s+trash|elimina|borra|supprime|lösch)\b/i.test(
          rawUserText
        );
      void cameFromMessageRefs;
      if (targets.length === 1) {
        const em = targets[0];
        const matchScore = scoreItemMatch(rawUserText, [em.from, em.fromEmail, em.subject], [em.snippet]);
        const refersToPositional = /\b(latest|last|newest|top|first|most recent|that one|that email)\b/i.test(rawUserText);
        if (matchScore < 35 && !refersToPositional) {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `Just to be sure I trash the right email — did you mean **“${em.subject}”** from **${em.from}**?`,
          });
          return;
        }
      }

      // Single clearly matched email from direct user chat: move to Gmail Trash immediately (recoverable 30 days).
      // 2+ emails, proactive buttons, OR turns without explicit delete wording: show a 1-tap Yes/No confirmation card first!
      if (targets.length >= 2 || requireProactiveApproval || !userRequestedEmailDelete) {
        const approvalId = uuid();
        const approvalMsg = this.pushMessage({
          sender: 'haven',
          kind: 'approval',
          text: '',
          approval: {
            id: approvalId,
            title: targets.length === 1 ? 'Trash Email' : `Trash ${targets.length} Emails`,
            description:
              targets.length === 1
                ? 'Tap Yes to move this message to Gmail Trash (recoverable for 30 days).'
                : 'Tap Yes to move all of these messages to Gmail Trash (recoverable for 30 days).',
            merchantOrSite: 'Gmail',
            details: targets.slice(0, 8).map((em) => ({
              label: em.from.slice(0, 32),
              value: em.subject.slice(0, 60),
            })),
            riskLevel: 'submission',
            status: 'pending',
          },
        });
        this.pendingApproval = {
          approvalId,
          messageId: approvalMsg.id,
          onApprove: executeTrash,
          onReject: async () => {
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text:
                targets.length === 1
                  ? 'No problem — I left that email in your inbox.'
                  : 'No problem — I left all of those emails in your inbox.',
            });
          },
        };
        return;
      }

      await executeTrash();
    }
  }

  async resolveApproval(approvalId: string, decision: 'approve' | 'reject'): Promise<boolean> {
    if (this.isBusyNow()) return false;
    if (!this.pendingApproval || this.pendingApproval.approvalId !== approvalId) {
      return false;
    }
    this.turnSeq++;

    const pending = this.pendingApproval;
    this.pendingApproval = null;

    const msg = this.messages.find((m) => m.id === pending.messageId);
    if (msg?.approval) {
      this.updateMessage(pending.messageId, {
        approval: {
          ...msg.approval,
          status: decision === 'approve' ? 'approved' : 'rejected',
        },
      });
    }

    this.isBusy = true;
    this.setActivity(decision === 'approve' ? 'Completing confirmed action…' : 'Cancelling…');
    try {
      if (decision === 'approve') {
        this.vault.recordAudit({
          category: 'approval_gate',
          summary: `Confirmed by you (${msg?.approval?.title || 'action'})`,
          detail: 'Approved directly inside conversation',
        });
        await pending.onApprove();
      } else {
        this.vault.recordAudit({
          category: 'approval_gate',
          summary: `Cancelled by you (${msg?.approval?.title || 'action'})`,
          detail: 'Stopped before submitting and cleared private browser',
        });
        await pending.onReject();
      }
    } catch (err) {
      if (
        !this.pendingApproval &&
        this.pendingTwoFactors.size === 0 &&
        !this.pendingManualSignIn &&
        this.vm.isRunning()
      ) {
        await this.vm.shred('Closed private browser after unexpected error').catch(() => {});
      }
      this.completeActiveBrowserProgress();
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: friendlyErrorText(err, 'Something went wrong after confirming — please try again.'),
      });
    } finally {
      this.isBusy = false;
      this.setActivity(null);
      this.scheduleNextQueuedMessage();
    }
    return true;
  }

  private async runRealBrowserTask(params: {
    goal: string;
    taskKind: 'lookup' | 'action';
    readOnlyNavigation?: boolean;
    navigationHint?: string;
    maxStepsOverride?: number;
    siteTarget?: SiteLoginTarget;
    initialPages?: Array<{ url: string; title: string; text: string }>;
    conversationContext?: string;
    intro: string;
    startUrl: string;
    searchQuery: string;
    friendlyStatus?: string;
    skipInitialNavigation?: boolean;
    rememberSession?: boolean;
    existingProgress?: { messageId: string; steps: NonNullable<ChatMessage['browserSteps']> };
    config: EngineConfig;
    memoryContext: string;
    connectorsContext: string;
    offerLocationPrompt?: boolean;
    fromProactiveAction?: boolean;
  }) {
    const {
      goal,
      taskKind,
      readOnlyNavigation = false,
      navigationHint,
      maxStepsOverride,
      siteTarget,
      conversationContext,
      intro,
      startUrl,
      searchQuery,
      friendlyStatus,
      skipInitialNavigation,
      rememberSession = true,
      existingProgress,
      config,
      memoryContext,
      connectorsContext,
      offerLocationPrompt,
      fromProactiveAction,
    } = params;
    const maxSteps = maxStepsOverride ?? (taskKind === 'lookup' ? 3 : 14);
    const isSilentLookup = taskKind === 'lookup' && !existingProgress;
    const topStatus = friendlyStatus || buildFriendlyStatus(goal);

    // Never destroy an active user takeover / interactive bank sign-in window mid-login!
    if (!skipInitialNavigation && this.vm.isRunning() && this.vm.getState().status === 'takeover') {
      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: 'Finish or close your open private browser window first, then I’ll check that for you right away.',
      });
      return;
    }

    // For simple read-only questions that don't require login/takeover, keep the browser 100% invisible!
    // Users see ONLY Haven's animated avatar + expressive emoji status in the top bar, then the answer.
    this.vm.setSilent(isSilentLookup);

    const steps: NonNullable<ChatMessage['browserSteps']> = existingProgress
      ? existingProgress.steps
      : [{ id: 'boot', label: 'Opening private browser', status: 'running' }];

    const progressMsgId: string | null = isSilentLookup
      ? null
      : existingProgress
        ? existingProgress.messageId
        : this.pushMessage({
            sender: 'haven',
            kind: 'browser_progress',
            text: intro,
            browserSteps: [...steps],
          }).id;

    const syncCard = (frame?: ChatMessage['frame'], browserCompleted?: boolean) => {
      if (isSilentLookup) {
        if (!browserCompleted) this.setActivity(topStatus);
        return;
      }
      const running = steps.find((s) => s.status === 'running');
      if (running) this.setActivity(`${running.label}…`);
      if (progressMsgId) {
        this.updateMessage(progressMsgId, {
          browserSteps: [...steps],
          ...(frame ? { frame } : {}),
          ...(browserCompleted !== undefined ? { browserCompleted } : {}),
        });
      }
    };

    const stepsHistory: string[] = [];
    const pastQueries: string[] = [];
    const gatheredPages: Array<{ url: string; title: string; text: string }> = params.initialPages
      ? [...params.initialPages]
      : [];

    // Strictly scrub PII (including emails & user location string) before sending to external live search!
    const externalSearchGoal =
      config.redactPiiBeforeModel && config.provider !== 'local_ollama'
        ? this.vault.redactTextForModel(goal, { preserveEmails: false }).redacted
        : goal;
    const scrubExternalQuery = (qVal: string): string => {
      const baseRaw = sanitizeSearchQuery(qVal, externalSearchGoal);
      if (!config.redactPiiBeforeModel || config.provider === 'local_ollama') return baseRaw;
      const redacted = this.vault
        .redactTextForModel(baseRaw, { preserveEmails: false })
        .redacted.replace(/\[(?:REDACTED_[A-Z_]+|SEALED::[^\]]*)\]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const fallbackGoal = externalSearchGoal
        .replace(/\[(?:REDACTED_[A-Z_]+|SEALED::[^\]]*)\]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return sanitizeSearchQuery(redacted, fallbackGoal || baseRaw);
    };
    const sanitizeStepUrl = (rawUrl: string): string => {
      let stripped = String(rawUrl || '').trim();
      try {
        const u = new URL(stripped);
        stripped = `${u.origin}${u.pathname}`;
      } catch {
        stripped = stripped.split(/[?#]/)[0];
      }
      const redacted = config.redactPiiBeforeModel
        ? this.vault.redactTextForModel(stripped).redacted
        : stripped;
      return redacted.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 140);
    };
    const sanitizeStepText = (rawVal: string, maxLen = 90): string => {
      const redacted = config.redactPiiBeforeModel
        ? this.vault.redactTextForModel(String(rawVal || '')).redacted
        : String(rawVal || '');
      return redacted.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
    };

    const cleanQuery = scrubExternalQuery(searchQuery);

    let braveApiSearch: { results: SearchResultItem[]; summaryText: string } | null = null;
    let triedGroqSearch = false;
    // Never extract or directly navigate to URLs from a proactive button prompt (prevents 1-click private-data exfiltration!)
    const rawExplicitUserUrl = fromProactiveAction
      ? ''
      : goal.match(/https?:\/\/[^\s]+/i)?.[0] ||
        goal.match(/(?<![@.\w-])((?:[a-z0-9-]+\.)+(?:com|org|gov|io|net|edu|ai)(?:\/[^\s)]*)?)\b/i)?.[1] ||
        '';
    const explicitUserUrl = rawExplicitUserUrl.replace(/[.,;:!?)'"]+$/, '');
    const userRequestedExactSite =
      !fromProactiveAction && (Boolean(explicitUserUrl) || /hacker\s*news|y\s*combinator/i.test(goal));

    const rawLocSummary = this.profile.getLocationSummary();
    const safeLocationSummary =
      rawLocSummary && config.redactPiiBeforeModel && config.provider !== 'local_ollama'
        ? this.vault.redactTextForModel(rawLocSummary, { preserveEmails: false }).redacted
        : rawLocSummary;

    try {
    if (!skipInitialNavigation) {
      // Resolve trusted direct URLs cleanly — NEVER visit hallucinated domains or URLs injected via proactive buttons!
      let resolvedStartUrl = !fromProactiveAction && isAllowedDirectUrl(startUrl, goal) ? startUrl : '';
      if (!resolvedStartUrl && !fromProactiveAction) {
        if (explicitUserUrl) {
          resolvedStartUrl = /^https?:\/\//i.test(explicitUserUrl) ? explicitUserUrl : `https://${explicitUserUrl}`;
        } else if (/hacker\s*news/i.test(goal)) {
          resolvedStartUrl = 'https://news.ycombinator.com';
        } else if (/y\s*combinator/i.test(goal)) {
          resolvedStartUrl = 'https://www.ycombinator.com';
        } else if (/\bsfo\b.*parking|parking.*\bsfo\b/i.test(goal)) {
          resolvedStartUrl = 'https://www.flysfo.com/passengers/parking';
        }
      }

      // 1. Fast-path structured RSS news reader (~0.3s, zero headless Chrome boot, zero DOM scrape noise!)
      if (taskKind === 'lookup') {
        const cleanFeed = await fetchCleanNewsFeedFastPath(goal);
        if (cleanFeed && cleanFeed.length > 0) {
          this.setActivity('✍️ Writing your reply…');
          const feedAns = await assessAndSynthesizeLookup(config, {
            goal,
            pages: cleanFeed,
            availableResults: [],
            visitedUrls: cleanFeed.map((p) => p.url),
            isFinalAttempt: true,
            userTimeZone: this.profile.getTimeZone(),
            locationLabel: safeLocationSummary,
          });
          if (feedAns.answered && feedAns.answer) {
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: feedAns.answer,
              ...(offerLocationPrompt ? { locationPrompt: true } : {}),
            });
            return;
          }
        }
      }

      // 2. Fast-path official ESPN public live sports JSON scoreboard (~0.2s, exact scores, zero CAPTCHAs!)
      if (taskKind === 'lookup') {
        const espnPages = await fetchEspnSportsFastPath(goal, this.profile.getTimeZone());
        if (espnPages && espnPages.length > 0) {
          this.setActivity('✍️ Writing your reply…');
          const sportsAns = await synthesizeWebAnswer(config, {
            goal,
            pages: espnPages,
            userTimeZone: this.profile.getTimeZone(),
            locationLabel: safeLocationSummary,
          });
          if (sportsAns && sportsAns.trim().length >= 12) {
            this.pushMessage({
              sender: 'haven',
              kind: 'text',
              text: sportsAns,
              ...(offerLocationPrompt ? { locationPrompt: true } : {}),
            });
            return;
          }
        }
      }

      // 3. Native Groq live web search (120B `openai/gpt-oss-120b` -> fallback `openai/gpt-oss-20b` with `browser_search`):
      // Zero Cloud Run datacenter CAPTCHAs, zero Playwright navigation crashes, persists across multiple pages natively!
      if (taskKind === 'lookup' && !userRequestedExactSite) {
        triedGroqSearch = true;
        this.setActivity(topStatus);
        const groqSearch = await runGroqBrowserSearch(config, {
          goal: externalSearchGoal,
          userTimeZone: this.profile.getTimeZone(),
          locationLabel: safeLocationSummary,
        });
        if (groqSearch?.answer) {
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: groqSearch.answer,
            ...(offerLocationPrompt ? { locationPrompt: true } : {}),
          });
          return;
        }
      }

      // 4. If official Brave Search API key is configured, run instant zero-CAPTCHA Brave Search before Chromium!
      if (!resolvedStartUrl && taskKind === 'lookup' && (process.env.BRAVE_SEARCH_API_KEY || '').trim()) {
        steps[0] = { id: 'boot', label: `Searching Brave for “${cleanQuery}”`, status: 'running' };
        syncCard();
        braveApiSearch = await queryBraveSearchApi(cleanQuery);
        if (braveApiSearch) {
          steps[0] = {
            id: 'boot',
            label: `Searched Brave for “${cleanQuery}”`,
            status: 'done',
            url: 'https://search.brave.com',
          };
          stepsHistory.push(`Searched Brave API for: ${cleanQuery}`);
          pastQueries.push(cleanQuery);
          gatheredPages.push({
            url: 'https://search.brave.com',
            title: `Brave Search: ${cleanQuery}`,
            text: braveApiSearch.summaryText,
          });
          syncCard();
        }
      }

      // Fast-path open encyclopedic reference check (Wikipedia Action API, ~250ms, zero browser boot!)
      // for static/reference lookups like founding dates, ages, capitals, or general bios.
      const isEncyclopedicRef =
        !resolvedStartUrl &&
        taskKind === 'lookup' &&
        /\b(how old is|when was .* founded|who founded|who invented|capital of|population of|biography|history of)\b/i.test(
          goal
        );
      if (isEncyclopedicRef && !braveApiSearch) {
        const quickRef = await fetchPublicKnowledgeFallback(cleanQuery);
        if (quickRef.length > 0) {
          this.setActivity('✍️ Writing your reply…');
          const check = await assessAndSynthesizeLookup(config, {
            goal,
            pages: quickRef,
            availableResults: [],
            visitedUrls: quickRef.map((p) => p.url),
            isFinalAttempt: true,
            userTimeZone: this.profile.getTimeZone(),
            locationLabel: safeLocationSummary,
          });
          if (check.answered && check.answer) {
            this.pushMessage({ sender: 'haven', kind: 'text', text: check.answer });
            this.vm.setSilent(false);
            return;
          }
          gatheredPages.push(...quickRef);
        }
      }

      let initialFrame;
      if (!braveApiSearch) {
        try {
          if (resolvedStartUrl) {
            const host = safeHostFromUrl(resolvedStartUrl);
            steps[0] = { id: 'boot', label: `Opening ${host}`, status: 'running' };
            syncCard();
            initialFrame = await this.vm.navigate(resolvedStartUrl, `Opened ${host}`);
            steps[0] = { id: 'boot', label: `Opened ${host}`, status: 'done', url: initialFrame.url };
            stepsHistory.push(`Opened ${sanitizeStepUrl(resolvedStartUrl)}`);
          } else {
            steps[0] = { id: 'boot', label: `Searching “${cleanQuery}”`, status: 'running' };
            syncCard();
            initialFrame = await this.vm.searchWeb(cleanQuery);
            steps[0] = { id: 'boot', label: `Searched “${cleanQuery}”`, status: 'done', url: initialFrame.url };
            stepsHistory.push(`Searched web for: ${sanitizeStepText(cleanQuery)}`);
            pastQueries.push(cleanQuery);
          }
          syncCard(initialFrame);
        } catch (navErr) {
          try {
            steps[0] = { id: 'boot', label: `Searching “${cleanQuery}”`, status: 'running' };
            syncCard();
            initialFrame = await this.vm.searchWeb(cleanQuery);
            steps[0] = { id: 'boot', label: `Searched “${cleanQuery}”`, status: 'done', url: initialFrame.url };
            stepsHistory.push(`Direct URL failed (${sanitizeStepText(String(navErr), 60)}), searched: ${sanitizeStepText(cleanQuery)}`);
            pastQueries.push(cleanQuery);
            syncCard(initialFrame);
          } catch (searchErr) {
            if (taskKind === 'action' && this.vm.isRunning()) {
              await this.vm.shred('Action navigation failed — private browser closed').catch(() => {});
            }
            throw searchErr;
          }
        }
      }
    }

    // FAST, SMART LOOKUP PIPELINE:
    // For read-only everyday lookups (scores, weather, hours, prices, news), avoid burning multiple
    // slow LLM clicks just to navigate search -> read instant card + top authoritative US page(s) -> synthesize cleanly!
    if (taskKind === 'lookup') {
      let initialCtx = braveApiSearch
        ? {
            url: 'https://search.brave.com',
            title: `Brave Search: ${cleanQuery}`,
            visibleText: braveApiSearch.summaryText,
            searchResults: braveApiSearch.results,
            elements: [],
          }
        : await this.vm.extractPageContext().catch(() => ({
            url: '',
            title: '',
            visibleText: '',
            searchResults: [] as SearchResultItem[],
            elements: [],
          }));
      let { redacted: initialSafe } = config.redactPiiBeforeModel
        ? this.vault.redactTextForModel(initialCtx.visibleText)
        : { redacted: initialCtx.visibleText };
      if (!braveApiSearch && !looksBlockedOrEmpty(initialSafe)) {
        gatheredPages.push({ url: initialCtx.url, title: initialCtx.title, text: initialSafe });
      }

      // GENERAL SELF-HEALING FOR DIRECT LANDING PAGES:
      // If we opened a direct site (e.g. flysfo.com/passengers/parking) for a price/rate/cost question
      // and the overview page has NO dollar figures, follow an on-page Rates/Pricing link or run a quick web search!
      const wantsDollarPrice =
        /\b(how much|price|prices|cost|costs|rate|rates|fee|fees|fare|fares|per day|daily|hourly)\b/i.test(goal);
      if (
        !isSearchEngineUrl(initialCtx.url) &&
        wantsDollarPrice &&
        !/\$\s*\d+/.test(initialSafe)
      ) {
        const ratesLink = initialCtx.elements.find(
          (el) =>
            el.href &&
            /^https?:\/\//i.test(el.href) &&
            /\b(rate|rates|price|prices|pricing|fee|fees|tariff|daily|long[- ]?term|garage)\b/i.test(
              `${el.text} ${el.href}`
            )
        );
        let foundPrices = false;
        if (ratesLink?.href) {
          try {
            const host = new URL(ratesLink.href).hostname.replace(/^www\./, '');
            const stepId = 'lookup-rates-link';
            steps.push({ id: stepId, label: `Checking ${host} rates`, status: 'running' });
            syncCard();
            const subFrame = await this.vm.navigate(ratesLink.href, `Checked ${host} rates`);
            const subCtx = await this.vm.extractPageContext();
            const { redacted: subSafe } = config.redactPiiBeforeModel
              ? this.vault.redactTextForModel(subCtx.visibleText)
              : { redacted: subCtx.visibleText };
            const subBlocked = looksBlockedOrEmpty(subSafe);
            steps[steps.length - 1] = {
              id: stepId,
              label: subBlocked ? `Skipped ${host}` : `Checked ${host} rates`,
              status: 'done',
              url: subFrame.url,
            };
            if (!subBlocked) {
              syncCard(subFrame);
              gatheredPages.push({ url: subCtx.url, title: subCtx.title, text: subSafe });
              foundPrices = /\$\s*\d+/.test(subSafe);
            }
          } catch {
            // fall through to web search
          }
        }
        if (!foundPrices) {
          const searchStepId = 'lookup-price-search';
          steps.push({ id: searchStepId, label: `Searching “${cleanQuery}”`, status: 'running' });
          syncCard();
          try {
            const sFrame = await this.vm.searchWeb(cleanQuery);
            steps[steps.length - 1] = {
              id: searchStepId,
              label: `Searched “${cleanQuery}”`,
              status: 'done',
              url: sFrame.url,
            };
            syncCard(sFrame);
            initialCtx = await this.vm.extractPageContext();
            initialSafe = config.redactPiiBeforeModel
              ? this.vault.redactTextForModel(initialCtx.visibleText).redacted
              : initialCtx.visibleText;
            if (!looksBlockedOrEmpty(initialSafe)) {
              gatheredPages.push({ url: initialCtx.url, title: initialCtx.title, text: initialSafe });
            }
          } catch {
            steps[steps.length - 1].status = 'done';
            syncCard();
          }
        }
      }

      // If we started on a search engine AND don't already have a complete instant card (like weather/hours),
      // automatically open the #1 most authoritative US result (plus a complementary 2nd result for multi-league queries!)
      const instantEnough =
        isSearchEngineUrl(initialCtx.url) &&
        !looksBlockedOrEmpty(initialSafe) &&
        hasRichInstantAnswer(initialSafe, goal);

      if (isSearchEngineUrl(initialCtx.url) && initialCtx.searchResults.length > 0 && !instantEnough) {
        const ranked = rankSearchResults(initialCtx.searchResults, cleanQuery, goal);
        const toVisit: SearchResultItem[] = [];
        if (ranked[0]) toVisit.push(ranked[0]);

        // If user asked for both NFL and college football, grab the complementary league too if listed
        if (
          ranked.length > 1 &&
          /\bnfl\b/i.test(cleanQuery) &&
          /\bcollege\b/i.test(cleanQuery)
        ) {
          const firstIsNfl = /\bnfl\b/i.test(`${ranked[0].url} ${ranked[0].title}`);
          const complement = ranked.slice(1).find((r) =>
            firstIsNfl
              ? /\b(college|ncaa)\b/i.test(`${r.url} ${r.title}`)
              : /\bnfl\b/i.test(`${r.url} ${r.title}`)
          );
          if (complement) toVisit.push(complement);
        }

        let loadedGoodPage = false;
        const usedLabels = new Set<string>();
        for (let i = 0; i < Math.min(toVisit.length, 2); i++) {
          const target = toVisit[i];
          const host = safeHostFromUrl(target.url);
          const shortTag = /\b(college|ncaa)\b/i.test(`${target.url} ${target.title}`)
            ? ' · College'
            : /\bnfl\b/i.test(`${target.url} ${target.title}`)
              ? ' · NFL'
              : '';
          const displayLabel = usedLabels.has(host) && shortTag ? `${host}${shortTag}` : `${host}${shortTag}`;
          usedLabels.add(host);
          const stepId = `lookup-${i + 1}`;
          steps.push({ id: stepId, label: `Checking ${displayLabel}`, status: 'running' });
          syncCard();
          try {
            const frame = await this.vm.navigate(target.url, `Opened ${displayLabel}`);
            const pageCtx = await this.vm.extractPageContext();
            const { redacted: pageSafe } = config.redactPiiBeforeModel
              ? this.vault.redactTextForModel(pageCtx.visibleText)
              : { redacted: pageCtx.visibleText };

            const pageBlocked = looksBlockedOrEmpty(pageSafe);
            steps[steps.length - 1] = {
              id: stepId,
              label: pageBlocked ? `Skipped ${displayLabel}` : `Checked ${displayLabel}`,
              status: 'done',
              url: frame.url,
            };
            syncCard(pageBlocked ? undefined : frame);

            if (!pageBlocked) {
              gatheredPages.push({ url: pageCtx.url, title: pageCtx.title, text: pageSafe });
              loadedGoodPage = true;
            }
          } catch {
            steps[steps.length - 1].status = 'done';
            syncCard();
          }
        }

        // If #1 was blocked/paywalled, fall back through the next up to 2 ranked results automatically
        for (let fbIdx = toVisit.length; !loadedGoodPage && fbIdx < Math.min(ranked.length, toVisit.length + 2); fbIdx++) {
          const fallback = ranked[fbIdx];
          const host = safeHostFromUrl(fallback.url);
          const stepId = `lookup-fallback-${fbIdx}`;
          steps.push({ id: stepId, label: `Checking ${host}`, status: 'running' });
          syncCard();
          try {
            const frame = await this.vm.navigate(fallback.url, `Opened ${host}`);
            const pageCtx = await this.vm.extractPageContext();
            const { redacted: pageSafe } = config.redactPiiBeforeModel
              ? this.vault.redactTextForModel(pageCtx.visibleText)
              : { redacted: pageCtx.visibleText };
            const pageBlocked = looksBlockedOrEmpty(pageSafe);
            steps[steps.length - 1] = {
              id: stepId,
              label: pageBlocked ? `Skipped ${host}` : `Checked ${host}`,
              status: 'done',
              url: frame.url,
            };
            syncCard(pageBlocked ? undefined : frame);
            if (!pageBlocked) {
              gatheredPages.push({ url: pageCtx.url, title: pageCtx.title, text: pageSafe });
              loadedGoodPage = true;
            }
          } catch {
            steps[steps.length - 1].status = 'done';
            syncCard();
          }
        }
      }

      // GENERAL SELF-VERIFYING LOOKUP LOOP (Assess -> Self-Correct -> Answer, max 2 refinement rounds):
      // Instead of blindly trusting page #1, Haven verifies whether the gathered pages truly answer
      // the user's exact question (entity, scope, metric). If not, it opens a better unvisited result
      // or runs a sharper search — working generally across ANY topic with zero hardcoded hacks!
      let availableResults: SearchResultItem[] = initialCtx.searchResults || [];
      const visitedUrls: string[] = gatheredPages.map((p) => p.url);
      let checkedOpenApis = false;

      const openAndCollectUrl = async (targetUrl: string, label: string) => {
        visitedUrls.push(targetUrl);
        const stepId = `lookup-refine-${visitedUrls.length}`;
        steps.push({ id: stepId, label: `Checking ${label}`, status: 'running' });
        syncCard();
        try {
          const frame = await this.vm.navigate(targetUrl, `Opened ${label}`);
          const pageCtx = await this.vm.extractPageContext();
          const { redacted: pageSafe } = config.redactPiiBeforeModel
            ? this.vault.redactTextForModel(pageCtx.visibleText)
            : { redacted: pageCtx.visibleText };
          const pageBlocked = looksBlockedOrEmpty(pageSafe);
          steps[steps.length - 1] = {
            id: stepId,
            label: pageBlocked ? `Skipped ${label}` : `Checked ${label}`,
            status: 'done',
            url: frame.url,
          };
          syncCard(pageBlocked ? undefined : frame);
          if (!pageBlocked) {
            gatheredPages.push({ url: pageCtx.url, title: pageCtx.title, text: pageSafe });
            return true;
          }
        } catch {
          steps[steps.length - 1].status = 'done';
          syncCard();
        }
        return false;
      };

      let finalAnswer = '';
      const timeSensitiveQuery = isTimeSensitiveLiveQuery(goal);
      for (let round = 0; round < 3; round++) {
        let validPages = gatheredPages.filter((p) => !looksBlockedOrEmpty(p.text));

        // If Playwright sites were blocked/empty and we haven't tried Groq native browser_search yet,
        // rescue with live Groq search BEFORE falling back to static Wikipedia!
        if (validPages.length === 0 && !triedGroqSearch) {
          triedGroqSearch = true;
          const rescued = await runGroqBrowserSearch(config, {
            goal: externalSearchGoal,
            userTimeZone: this.profile.getTimeZone(),
            locationLabel: safeLocationSummary,
          });
          if (rescued?.answer) {
            finalAnswer = rescued.answer;
            break;
          }
        }

        // Only query encyclopedic Wikipedia/DDG fallback for non-time-sensitive reference queries
        // when the user didn't ask for a specific live site!
        if (
          (validPages.length === 0 || round === 2) &&
          !checkedOpenApis &&
          !timeSensitiveQuery &&
          !userRequestedExactSite
        ) {
          checkedOpenApis = true;
          const apiPages = await fetchPublicKnowledgeFallback(cleanQuery);
          for (const ap of apiPages) {
            if (!gatheredPages.some((p) => p.url === ap.url)) {
              gatheredPages.push(ap);
            }
          }
          validPages = gatheredPages.filter((p) => !looksBlockedOrEmpty(p.text));
        }

        if (validPages.length === 0 && round === 2) {
          syncCard(undefined, true);
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: "The websites I tried didn’t load cleanly right now, so I didn’t guess. Try asking again in a moment or let me know if there’s a specific site you want me to check.",
          });
          return;
        }

        // Persist across up to 3 verification rounds: never short-circuit Round 0 just because a page has >=800 chars!
        const isFinalAttempt = round === 2;
        if (isFinalAttempt) {
          this.setActivity('✍️ Writing your reply…');
        } else {
          this.setActivity(topStatus);
        }

        const assessment = await assessAndSynthesizeLookup(config, {
          goal,
          pages: validPages,
          availableResults,
          visitedUrls,
          isFinalAttempt,
          userTimeZone: this.profile.getTimeZone(),
          locationLabel: safeLocationSummary,
        });

        if (assessment.answered && assessment.answer) {
          finalAnswer = assessment.answer;
          break;
        }

        // Self-correct using the model's chosen nextAction!
        const act = assessment.nextAction;
        if (act?.type === 'open_result') {
          const picked = availableResults.find((r) => r.index === act.index);
          if (picked && !visitedUrls.includes(picked.url)) {
            const host = safeHostFromUrl(picked.url);
            await openAndCollectUrl(picked.url, host);
            continue;
          }
        } else if (act?.type === 'search' && act.query) {
          const refinedQuery = scrubExternalQuery(act.query);
          if (!pastQueries.includes(refinedQuery)) {
            pastQueries.push(refinedQuery);
            const braveRefined = (process.env.BRAVE_SEARCH_API_KEY || '').trim()
              ? await queryBraveSearchApi(refinedQuery)
              : null;
            if (braveRefined) {
              gatheredPages.push({
                url: 'https://search.brave.com',
                title: `Brave Search: ${refinedQuery}`,
                text: braveRefined.summaryText,
              });
              availableResults = braveRefined.results;
            } else {
              try {
                await this.vm.searchWeb(refinedQuery);
                const sCtx = await this.vm.extractPageContext();
                const { redacted: sSafe } = config.redactPiiBeforeModel
                  ? this.vault.redactTextForModel(sCtx.visibleText)
                  : { redacted: sCtx.visibleText };
                if (!looksBlockedOrEmpty(sSafe)) {
                  gatheredPages.push({ url: sCtx.url, title: sCtx.title, text: sSafe });
                }
                if (sCtx.searchResults.length > 0) {
                  availableResults = sCtx.searchResults;
                }
              } catch {
                // non-fatal
              }
            }
            // Open the #1 unvisited ranked result from the refined search immediately
            const rankedNext = rankSearchResults(availableResults, refinedQuery, goal).filter(
              (r) => !visitedUrls.includes(r.url)
            );
            if (rankedNext[0]) {
              const host = safeHostFromUrl(rankedNext[0].url);
              await openAndCollectUrl(rankedNext[0].url, host);
            }
            continue;
          }
        }

        // If no specific action matched, try the next highest-ranked unvisited result automatically
        const nextUnvisited = rankSearchResults(availableResults, cleanQuery, goal).find(
          (r) => !visitedUrls.includes(r.url)
        );
        if (nextUnvisited) {
          const host = safeHostFromUrl(nextUnvisited.url);
          await openAndCollectUrl(nextUnvisited.url, host);
          continue;
        }

        // Nothing left to inspect — finalize cleanly on next pass
        if (!finalAnswer && validPages.length > 0) {
          this.setActivity('✍️ Writing your reply…');
          finalAnswer = await synthesizeWebAnswer(config, {
            goal,
            pages: validPages,
            userTimeZone: this.profile.getTimeZone(),
            locationLabel: safeLocationSummary,
          });
          break;
        }
      }

      steps.push({ id: 'lookup-synth', label: 'Ready', status: 'done' });
      syncCard(undefined, true);

      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text:
          finalAnswer ||
          "I checked online, though I couldn’t confirm an exact answer for that right now — want me to look at a specific site?",
        ...(offerLocationPrompt ? { locationPrompt: true } : {}),
      });
      return;
    }
    } finally {
      if (taskKind === 'lookup') {
        this.vm.setSilent(false);
        if (this.vm.isRunning()) {
          await this.vm.shred('Lookup finished — private browser closed').catch(() => {});
        }
      }
    }

    let prematureDoneNudges = 0;
    let readOnlyAskNudges = 0;
    let stepUpTwoFactorAttempts = 0;

    const deriveSiteTargetFromUrl = (rawUrl: string): SiteLoginTarget => {
      let host = '';
      try {
        host = new URL(rawUrl).hostname.toLowerCase();
      } catch {
        host = '';
      }
      const domain = normalizeBaseDomain(host) || host || 'website';
      const known = KNOWN_LOGIN_SITES.find(
        (k) => domain === k.domain || domain.endsWith(`.${k.domain}`) || k.pattern.test(rawUrl)
      );
      if (known) {
        return {
          siteName: known.siteName,
          domain: known.domain,
          loginUrl: known.loginUrl,
          dashboardUrl: known.dashboardUrl,
          actionSummary: goal,
          isActionIntent: taskKind === 'action',
        };
      }
      const labelBase = domain.split('.')[0] || 'Site';
      const siteName = labelBase.charAt(0).toUpperCase() + labelBase.slice(1);
      return {
        siteName,
        domain,
        loginUrl: rawUrl,
        actionSummary: goal,
        isActionIntent: taskKind === 'action',
      };
    };

    const runLoop = async (startStep: number) => {
      const presentStepUpTwoFactor = async (
        currentUrl: string,
        promptHint: string,
        mode: 'code' | 'push_or_code',
        resumeAtStep: number
      ) => {
        const stepSiteTarget = siteTarget || deriveSiteTargetFromUrl(currentUrl);
        // Never pin or present a step-up 2FA card if an action redirected to an untrusted off-domain host!
        if (siteTarget?.domain && currentUrl && !isAllowedAuthHost(currentUrl, siteTarget.domain)) {
          steps.push({
            id: 'stepup-2fa-offdomain',
            label: `Stopped — redirected away from ${siteTarget.domain}`,
            status: 'done',
            privacyTag: 'Blocked',
          });
          syncCard(undefined, true);
          await this.vm.shred(`Stopped off-domain 2FA redirect from ${siteTarget.domain}`).catch(() => {});
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `I stopped verifying on ${siteTarget.siteName} because the browser redirected to an unexpected domain instead of ${siteTarget.domain}.`,
          });
          return;
        }
        const safeResumeStep = Math.max(1, Math.min(resumeAtStep, maxSteps));
        if (stepUpTwoFactorAttempts >= 2) {
          steps.push({ id: 'stepup-2fa-stop', label: `Paused on ${stepSiteTarget.siteName} verification`, status: 'paused' });
          this.pendingManualSignIn = {
            site: stepSiteTarget,
            originalGoal: goal,
            progressMsgId: progressMsgId || '',
            steps,
            rememberSession: Boolean(rememberSession),
            onResumed: async () => {
              stepsHistory.push('User completed verification in live browser');
              await runLoop(safeResumeStep);
            },
          };
          this.vm.setStatus('waiting_approval');
          const pausedFrame = await this.vm.captureFrame(`Paused on ${stepSiteTarget.siteName} verification`, true).catch(() => undefined);
          syncCard(pausedFrame);
          if (progressMsgId) {
            this.updateMessage(progressMsgId, {
              manualSignInSite: { siteName: stepSiteTarget.siteName, domain: stepSiteTarget.domain },
            });
          }
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: `${stepSiteTarget.siteName} is still asking for verification after two tries — tap **Watch live** above to finish directly, then let me know and I’ll continue.`,
          });
          return;
        }

        this.cancelStalePendingTwoFactors();
        stepUpTwoFactorAttempts += 1;
        steps.push({
          id: `stepup-2fa-${stepUpTwoFactorAttempts}`,
          label: `Waiting for ${stepSiteTarget.siteName} security code`,
          status: 'paused',
          privacyTag: 'Private',
        });
        const pausedFrame = await this.vm.captureFrame(`Waiting for ${stepSiteTarget.siteName} verification`, true).catch(() => undefined);
        syncCard(pausedFrame);
        this.vm.setStatus('waiting_approval');

        const tfId = uuid();
        const tfMsg = this.pushMessage({
          sender: 'haven',
          kind: 'two_factor_prompt',
          text:
            mode === 'push_or_code'
              ? `${stepSiteTarget.siteName} asked for a quick verification — approve the prompt on your phone or enter your security code below.`
              : `${stepSiteTarget.siteName} asked for a security code — enter it securely below and I’ll continue right away.`,
          twoFactorPrompt: {
            id: tfId,
            siteName: stepSiteTarget.siteName,
            domain: stepSiteTarget.domain,
            mode,
            promptText:
              promptHint ||
              (mode === 'push_or_code'
                ? 'Approve the notification on your phone, then tap below — or enter a 6-digit code instead.'
                : 'Enter the 6-digit security code sent to your phone or authenticator app.'),
            status: 'pending',
          },
        });

        let stepChallengeHost: string | undefined;
        try {
          stepChallengeHost = new URL(currentUrl).hostname.toLowerCase();
        } catch {
          stepChallengeHost = undefined;
        }
        this.pendingTwoFactors.set(tfId, {
          promptId: tfId,
          messageId: tfMsg.id,
          site: stepSiteTarget,
          expectedChallengeHost: stepChallengeHost,
          originalGoal: goal,
          rememberSession,
          progressMsgId: progressMsgId || '',
          steps,
          attemptCount: stepUpTwoFactorAttempts,
          onResumeAfterTwoFactor: async (afterAuth, afterFrame, filled) => {
            if (
              afterAuth.url &&
              (!isAllowedAuthHost(afterAuth.url, stepSiteTarget.domain) ||
                (afterAuth.state === 'authenticated' &&
                  normalizeBaseDomain(afterAuth.url) !== normalizeBaseDomain(stepSiteTarget.domain)))
            ) {
              steps.push({
                id: 'stepup-off-domain',
                label: `Stopped — redirected away from ${stepSiteTarget.domain}`,
                status: 'done',
                privacyTag: 'Blocked',
              });
              syncCard(afterFrame, true);
              await this.vm.shred(`Stopped off-domain redirect from ${stepSiteTarget.domain}`).catch(() => {});
              this.pushMessage({
                sender: 'haven',
                kind: 'text',
                text: `I stopped checking ${stepSiteTarget.siteName} because it redirected to an unexpected domain instead of ${stepSiteTarget.domain}.`,
              });
              return;
            }
            if (afterAuth.state === 'waf_blocked') {
              await this.handleWafBlockedSiteLogin(stepSiteTarget, goal, progressMsgId || '', steps);
              return;
            }
            if (afterAuth.state === 'captcha') {
              steps.push({ id: 'stepup-captcha', label: 'Human check requested', status: 'paused' });
              this.pendingManualSignIn = {
                site: stepSiteTarget,
                originalGoal: goal,
                progressMsgId: progressMsgId || '',
                steps,
                rememberSession: Boolean(rememberSession),
                onResumed: async () => {
                  stepsHistory.push('User completed human verification in live browser');
                  await runLoop(safeResumeStep);
                },
              };
              this.vm.setStatus('waiting_approval');
              syncCard(afterFrame);
              if (progressMsgId) {
                this.updateMessage(progressMsgId, {
                  manualSignInSite: { siteName: stepSiteTarget.siteName, domain: stepSiteTarget.domain },
                });
              }
              this.pushMessage({
                sender: 'haven',
                kind: 'text',
                text: `${stepSiteTarget.siteName} asked for a quick human check — tap **Watch live** above to finish it once, then let me know and I’ll continue.`,
              });
              return;
            }
            if (afterAuth.state === 'login_form' || afterAuth.state === 'login_error') {
              steps.push({ id: 'stepup-relogin', label: `Paused on ${stepSiteTarget.siteName} sign-in`, status: 'paused' });
              this.pendingManualSignIn = {
                site: stepSiteTarget,
                originalGoal: goal,
                progressMsgId: progressMsgId || '',
                steps,
                rememberSession: Boolean(rememberSession),
                onResumed: async () => {
                  stepsHistory.push('User completed sign-in in live browser');
                  await runLoop(safeResumeStep);
                },
              };
              this.vm.setStatus('waiting_approval');
              syncCard(afterFrame);
              if (progressMsgId) {
                this.updateMessage(progressMsgId, {
                  manualSignInSite: { siteName: stepSiteTarget.siteName, domain: stepSiteTarget.domain },
                });
              }
              this.pushMessage({
                sender: 'haven',
                kind: 'text',
                text: `${stepSiteTarget.siteName} returned to its sign-in screen — tap **Watch live** above to sign back in, then let me know and I’ll continue.`,
              });
              return;
            }
            if (afterAuth.state === 'two_factor' || filled === false) {
              await presentStepUpTwoFactor(
                afterAuth.url || currentUrl,
                filled === false
                  ? `Couldn’t find the code box on ${stepSiteTarget.siteName} yet — approve the notification on your phone or enter the latest code below.`
                  : afterAuth.promptHint || 'That code didn’t go through yet — enter the latest security code below.',
                afterAuth.twoFactorMode || (filled === false ? 'push_or_code' : 'code'),
                safeResumeStep
              );
              return;
            }
            stepsHistory.push('User completed step-up 2FA security verification privately');
            await runLoop(safeResumeStep);
          },
        });
      };

      try {
      let stoppedOnDisallowedUrl = false;
      for (let stepNum = startStep; stepNum <= maxSteps; stepNum++) {
        // Yield immediately without shredding if the user took direct control of the live browser!
        if (this.vm.getState().status === 'takeover') {
          return;
        }
        let ctx;
        try {
          ctx = await this.vm.extractPageContext();
        } catch {
          stepsHistory.push(`Page was still loading on step ${stepNum} — retrying extraction`);
          continue;
        }
        // Live post-redirect URL validation: if a click/SPA navigation took an authenticated site session
        // off-domain (or onto a logout/mutating route in read-only mode), halt immediately before recording or planning!
        if (siteTarget && ctx.url) {
          if (readOnlyNavigation && !isAllowedReadOnlyUrl(ctx.url, siteTarget.domain)) {
            stoppedOnDisallowedUrl = true;
            stepsHistory.push(
              `Stopped read-only navigation: page navigated to disallowed or off-domain URL (${sanitizeStepUrl(ctx.url)})`
            );
            break;
          }
          if (!readOnlyNavigation && !isAllowedAuthHost(ctx.url, siteTarget.domain)) {
            stoppedOnDisallowedUrl = true;
            stepsHistory.push(
              `Stopped authenticated session: page navigated off ${siteTarget.domain} to ${sanitizeStepUrl(ctx.url)}`
            );
            break;
          }
        }
        const { redacted: safeText } = config.redactPiiBeforeModel
          ? this.vault.redactTextForModel(ctx.visibleText)
          : { redacted: ctx.visibleText };

        // Universal mid-session step-up 2FA guard across ALL websites (never ask for 2FA codes in plain chat!)
        // Only suppress on genuine payment-card entry forms (NEVER suppress on bank pages that merely mention "Credit Cards" in navigation!)
        const looksLikeCardCheckoutForm =
          ctx.elements.some((el) => {
            if (el.tag !== 'input') return false;
            const m = `${el.text || ''} ${el.placeholder || ''} ${el.ariaLabel || ''}`.toLowerCase();
            return /(card.?number|expir|\bcvv\b|\bcvc\b|\bcid\b|security code on (?:the )?(?:front|back))/i.test(m);
          }) ||
          /(enter (?:your )?card number|card number[\s\S]{0,120}expir|\bcvv\b|\bcvc\b|\bcid\b|security code on (?:the )?(?:front|back))/i.test(
            ctx.visibleText
          );
        if (taskKind === 'action' && !looksLikeCardCheckoutForm) {
          const midAuth = await this.vm.inspectAuthState().catch(() => null);
          if (midAuth?.state === 'two_factor') {
            await presentStepUpTwoFactor(
              midAuth.url || ctx.url,
              midAuth.promptHint || 'Enter the 6-digit security code sent to your phone or authenticator app.',
              midAuth.twoFactorMode || 'code',
              stepNum
            );
            return;
          }
        }

        const safeTitle = config.redactPiiBeforeModel
          ? this.vault.redactTextForModel(ctx.title || '').redacted
          : ctx.title;
        if (safeText.trim()) {
          const existingIdx = gatheredPages.findIndex((p) => p.url === ctx.url);
          const entry = { url: ctx.url, title: safeTitle, text: safeText };
          if (existingIdx >= 0) gatheredPages[existingIdx] = entry;
          else gatheredPages.push(entry);
        }

        const frameForModel = await this.vm
          .captureFrame(`Reading ${safeTitle || ctx.url}`, config.redactPiiBeforeModel)
          .catch(() => null);

        const safeElements = config.redactPiiBeforeModel
          ? ctx.elements.map((el) => ({
              ...el,
              text: el.text ? this.vault.redactTextForModel(el.text).redacted : el.text,
              placeholder: el.placeholder ? this.vault.redactTextForModel(el.placeholder).redacted : el.placeholder,
              ariaLabel: el.ariaLabel ? this.vault.redactTextForModel(el.ariaLabel).redacted : el.ariaLabel,
              href: el.href ? this.vault.redactTextForModel(el.href).redacted : el.href,
              valuePreview:
                el.isSensitive && el.valuePreview
                  ? '[SEALED]'
                  : el.valuePreview
                    ? this.vault.redactTextForModel(el.valuePreview).redacted
                    : el.valuePreview,
              options: el.options?.map((o) => ({
                value: this.vault.redactTextForModel(o.value).redacted,
                text: this.vault.redactTextForModel(o.text).redacted,
              })),
            }))
          : ctx.elements;

        const rawStepLoc = this.profile.getLocationSummary();
        const safeStepLoc =
          config.redactPiiBeforeModel && config.provider !== 'local_ollama' && rawStepLoc
            ? this.vault.redactTextForModel(rawStepLoc).redacted
            : rawStepLoc;
        const plan = await planBrowserStep(config, {
          goal,
          taskKind,
          readOnlyNavigation,
          navigationHint,
          stepsHistory,
          url: ctx.url,
          title: safeTitle,
          visibleText: safeText,
          elements: safeElements,
          screenshotDataUrl: frameForModel?.screenshotDataUrl,
          vaultManifest: readOnlyNavigation ? '' : this.vault.getPromptManifest(),
          memoryContext,
          connectorsContext,
          stepNumber: stepNum,
          maxSteps,
          userTimeZone: this.profile.getTimeZone(),
          locationLabel: safeStepLoc,
        });

        const act = plan.action;

        if (act.type === 'done') {
          // Anti-laziness harness guard for brokerage trades/orders (bounded to max 2 nudges, ignoring search bars & real blockers):
          const isTradeGoal =
            !readOnlyNavigation &&
            taskKind === 'action' &&
            /\b(buy|sell|trade|place\s+(?:an?\s+)?order)\b/i.test(goal) &&
            /\b(shares?|etf|stock|ira|roth|401k|brokerage|vanguard|fidelity|schwab|robinhood|market|limit|[A-Z]{2,5})\b/.test(
              goal
            );
          const alreadyApprovedOnce = stepsHistory.some((h) => h.includes('User approved') || h.includes('User tapped Yes'));
          const candidateDoneMsg = String(act.finalMessage || '');
          const reportsRealBlocker =
            /\b(market is closed|insufficient funds|not enough|cannot|can't|unable|blocked|error|failed|don't have|unavailable)\b/i.test(
              candidateDoneMsg
            );
          if (isTradeGoal && !alreadyApprovedOnce && !reportsRealBlocker && prematureDoneNudges < 2 && stepNum < maxSteps - 1) {
            const hasEmptyTradeInput = ctx.elements.some((e) => {
              if (e.tag !== 'input' || (e.type && e.type !== 'text' && e.type !== 'number')) return false;
              if (e.valuePreview) return false;
              const fieldLabel = `${e.text || ''} ${e.placeholder || ''} ${e.ariaLabel || ''}`.toLowerCase();
              if (/search|query|find|filter|limit|stop|note|memo/i.test(fieldLabel)) return false;
              return /symbol|ticker|share|qty|quantity|amount|dollar/i.test(fieldLabel);
            });
            const hasPreviewOrSubmitBtn = ctx.elements.some((e) => {
              const isBtnInput =
                e.tag === 'input' &&
                /^(?:submit|button|image|reset)$/i.test(e.type || '') &&
                !e.isSensitive;
              const labels = [e.text, e.ariaLabel, isBtnInput ? e.valuePreview : undefined];
              return (
                labels.some((l) => Boolean(l && isSafePreviewOrderLabel(l))) ||
                isHighStakesSubmitClick(labels, ctx.url, safeText)
              );
            });
            if (hasEmptyTradeInput || hasPreviewOrSubmitBtn) {
              prematureDoneNudges += 1;
              stepsHistory.push(
                hasEmptyTradeInput
                  ? 'Keep going: required trade inputs are still (empty) — fill the remaining empty fields, then click Preview Order.'
                  : 'Keep going: do NOT emit done before user approval — click Preview Order (if on trade ticket) or emit request_approval for the Submit button (if on Order Preview screen).'
              );
              syncCard();
              continue;
            }
          }

          let pagesForSynthesis = gatheredPages;
          if (siteTarget) {
            const expectedBase = normalizeBaseDomain(siteTarget.domain);
            const finalOnSite = Boolean(ctx.url && normalizeBaseDomain(ctx.url) === expectedBase);
            const pinnedPages = gatheredPages.filter(
              (p) => Boolean(p.url && normalizeBaseDomain(p.url) === expectedBase)
            );
            pagesForSynthesis = pinnedPages;
            if (rememberSession && finalOnSite) {
              await this.vm.persistSiteSession(siteTarget.domain).catch(() => {});
            }
            if (pinnedPages.length > 0) {
              this.recordAuthenticatedSiteContext({
                site: siteTarget,
                vaultRef: this.vault.findByDomain(siteTarget.domain)?.vaultRef,
                rememberSession,
                pages: pinnedPages,
                elements: finalOnSite ? ctx.elements : [],
              });
            }
          }

          const finalFrame = await this.vm.captureFrame('Done', config.redactPiiBeforeModel);
          syncCard(finalFrame, true);

          const candidateMsg = String(act.finalMessage || '').trim();
          const shouldSynthesizeRichAnswer =
            pagesForSynthesis.length > 0 &&
            (readOnlyNavigation ||
              candidateMsg.length < 35 ||
              /check the (official )?site|step in yourself|put in|i opened the page|sources provided|let me know how your|if you share/i.test(
                candidateMsg
              ));
          const answer = shouldSynthesizeRichAnswer
            ? await synthesizeWebAnswer(config, {
                goal,
                pages: pagesForSynthesis,
                conversationContext,
                userTimeZone: this.profile.getTimeZone(),
                locationLabel: safeLocationSummary,
              })
            : candidateMsg;

          if (this.vm.getState().status !== 'takeover') {
            await this.vm.shred('Task finished — private browser closed').catch(() => {});
          }
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: answer,
          });
          return;
        }

        if (act.type === 'request_two_factor') {
          const promptText =
            String(act.prompt || '').trim() ||
            'Enter the security code sent to your phone or authenticator app.';
          const mode = act.mode === 'push_or_code' ? 'push_or_code' : 'code';
          await presentStepUpTwoFactor(ctx.url, promptText, mode, stepNum);
          return;
        }

        if (act.type === 'ask_user') {
          const qText = String(act.question || '').trim() || 'What details would you like me to use?';
          const isCardCvvAsk = /\b(cvv|cvc|cid|card security code|credit card|debit card|back of (?:your )?card)\b/i.test(qText);
          const looksLikeTwoFactorAsk =
            taskKind === 'action' &&
            !isCardCvvAsk &&
            /(\b(2fa|two[-\u2010-\u2015 ]factor|verification code|security code|one[-\u2010-\u2015 ]time|otp|passcode|texted code|sms code|authenticator|approve.*notification|approve.*sign[-\u2010-\u2015]?in|mobile app.*approve)\b|código de (?:verificación|seguridad)|code de vérification|验证码|認証コード)/i.test(
              qText
            );
          if (looksLikeTwoFactorAsk) {
            const looksPush =
              /\b(approve|push notification|mobile app)\b/i.test(qText) &&
              !/\b([468][-\u2010-\u2015 ]?digit|enter the code|texted)\b/i.test(qText);
            await presentStepUpTwoFactor(ctx.url, qText, looksPush ? 'push_or_code' : 'code', stepNum);
            return;
          }
          if (readOnlyNavigation) {
            if (readOnlyAskNudges < 1 && stepNum < maxSteps) {
              readOnlyAskNudges += 1;
              stepsHistory.push(
                'Do NOT ask the user for data that may exist on another tab or section of this site — click a relevant account/holdings/activity tab or scroll down to check first.'
              );
              syncCard();
              continue;
            }
            // Exhausted read-only nudge (or reached last step): never leave the VM open waiting on a read-only ask!
            // Break out so we persist session, mark card complete, shred VM, and synthesize from all gathered pages.
            break;
          }
          const pausedFrame = await this.vm.captureFrame('Waiting on you', true);
          syncCard(pausedFrame, true);
          await this.vm.shred('Closed private browser while waiting for details').catch(() => {});
          this.pushMessage({
            sender: 'haven',
            kind: 'text',
            text: qText,
          });
          return;
        }

        const stepId = `step-${stepNum}`;
        steps.push({
          id: stepId,
          label: capitalizeStep(plan.userUpdate, 'Checking the page…'),
          status: 'running',
        });
        syncCard();

        if (act.type === 'request_approval') {
          if (readOnlyNavigation) {
            steps[steps.length - 1].status = 'done';
            stepsHistory.push(
              'Read-only exploration mode: blocked write/approval action — click view/navigation tabs only.'
            );
            syncCard();
            continue;
          }
          let approvalClickIdx = Number(act.elementIndexToClick);
          const requestedTargetEl = Number.isFinite(approvalClickIdx)
            ? ctx.elements.find((e) => e.index === approvalClickIdx)
            : undefined;
          const requestedTargetIsBtnInput =
            requestedTargetEl?.tag === 'input' && /^(submit|button|image)$/i.test(requestedTargetEl.type || '');
          const requestedLabels = [
            requestedTargetEl?.text,
            requestedTargetEl?.ariaLabel,
            ...(requestedTargetIsBtnInput ? [requestedTargetEl?.valuePreview] : []),
          ].filter((s): s is string => Boolean(s && s.trim()));

          // If the model prematurely asked approval before clicking a strictly safe non-executing "Preview Order" / "Review Order" button,
          // click Preview/Review automatically so the user sees the real Order Preview + Estimated Total before approving Submit!
          if (requestedTargetEl && requestedLabels.length > 0 && requestedLabels.every((l) => isSafePreviewOrderLabel(l))) {
            const displayLabel = requestedLabels[0];
            steps[steps.length - 1].label = `Opening ${displayLabel.slice(0, 32)}`;
            syncCard();
            const previewFrame = await this.vm.clickElementByIndex(approvalClickIdx, `Opened ${displayLabel}`);
            steps[steps.length - 1].status = 'done';
            syncCard(previewFrame);
            stepsHistory.push(`Clicked [${approvalClickIdx}] (${sanitizeStepText(displayLabel)}) to load Order Preview before approval`);
            continue;
          }

          if (!Number.isFinite(approvalClickIdx) || !ctx.elements.some((e) => e.index === approvalClickIdx)) {
            const fallbackSubmit = ctx.elements.find((e) => {
              const isBtnInput = e.tag === 'input' && /^(submit|button|image)$/i.test(e.type || '');
              return isHighStakesSubmitClick(
                [e.text, e.ariaLabel, ...(isBtnInput ? [e.valuePreview] : [])],
                ctx.url,
                safeText
              );
            });
            if (fallbackSubmit) approvalClickIdx = fallbackSubmit.index;
          }
          if (!Number.isFinite(approvalClickIdx) || !ctx.elements.some((e) => e.index === approvalClickIdx)) {
            steps[steps.length - 1].status = 'done';
            stepsHistory.push('Approval requested before final submit button was visible — continuing to order preview');
            syncCard();
            continue;
          }
          steps[steps.length - 1].status = 'paused';
          const pausedFrame = await this.vm.captureFrame('Paused for your okay', config.redactPiiBeforeModel);
          syncCard(pausedFrame);

          this.vm.setStatus('waiting_approval');
          const approvalId = uuid();
          this.vault.recordAudit({
            category: 'approval_gate',
            summary: `Paused before ${act.title}`,
            detail: `Waiting for confirmation on ${act.merchantOrSite}`,
          });

          const approvalMsg = this.pushMessage({
            sender: 'haven',
            kind: 'approval',
            text: '',
            approval: {
              id: approvalId,
              title: act.title,
              description: act.description,
              merchantOrSite: act.merchantOrSite,
              amount: act.amount,
              details: act.details || [],
              riskLevel: act.riskLevel || 'submission',
              status: 'pending',
              screenshotDataUrl: pausedFrame.screenshotDataUrl,
            },
          });

          this.pendingApproval = {
            approvalId,
            messageId: approvalMsg.id,
            requiresLiveVm: true,
            onApprove: async () => {
              this.vm.setStatus('active');
              const afterClick = await this.vm.clickElementByIndex(
                approvalClickIdx,
                `Confirmed: ${act.title}`
              );
              steps[steps.length - 1].status = 'done';
              syncCard(afterClick);
              stepsHistory.push(`User approved and clicked [${approvalClickIdx}]`);
              await runLoop(stepNum + 1);
            },
            onReject: async () => {
              await this.vm.shred('Cancelled by user').catch(() => {});
              syncCard(undefined, true);
              this.pushMessage({
                sender: 'haven',
                kind: 'text',
                text: 'Cancelled — nothing was submitted and I closed that private browser.',
              });
            },
          };
          return;
        }

        let newFrame;
        try {
          if (act.type === 'navigate' && act.url) {
            if (readOnlyNavigation && !isAllowedReadOnlyUrl(act.url, siteTarget?.domain || '')) {
              steps[steps.length - 1].privacyTag = 'Blocked';
              stepsHistory.push(
                `Blocked disallowed/off-domain navigation to ${sanitizeStepUrl(act.url)} during read-only check`
              );
            } else if (siteTarget?.domain && !isAllowedAuthHost(act.url, siteTarget.domain)) {
              steps[steps.length - 1].privacyTag = 'Blocked';
              stepsHistory.push(
                `Blocked off-domain navigation to ${sanitizeStepUrl(act.url)} outside ${siteTarget.domain}`
              );
            } else {
              newFrame = await this.vm.navigate(act.url, plan.userUpdate);
              stepsHistory.push(`Navigated to ${sanitizeStepUrl(act.url)}`);
            }
          } else if (act.type === 'search' && act.query) {
            if (readOnlyNavigation || siteTarget) {
              steps[steps.length - 1].privacyTag = 'Blocked';
              stepsHistory.push('Stay on the signed-in account site — click tabs/links or scroll instead of searching externally.');
            } else {
              const q = scrubExternalQuery(act.query);
              const isRedundant =
                ctx.searchResults.length > 0 && pastQueries.some((prev) => queryOverlap(prev, q) >= 0.6);
              if (isRedundant) {
                // Avoid wasting a step re-searching the same query — open the best non-soccer/non-spam result directly!
                const best =
                  ctx.searchResults.find(
                    (r) => !/livescore|flashscore|goal\.com|bet|odds/i.test(r.url)
                  ) || ctx.searchResults[0];
                const host = new URL(best.url).hostname.replace(/^www\./, '');
                steps[steps.length - 1].label = `Checking ${host}`;
                syncCard();
                newFrame = await this.vm.navigate(best.url, `Opened ${host}`);
                stepsHistory.push(`Opened top result: ${sanitizeStepUrl(best.url)}`);
              } else {
                steps[steps.length - 1].label = `Searching “${q}”`;
                syncCard();
                newFrame = await this.vm.searchWeb(q);
                steps[steps.length - 1].label = `Searched “${q}”`;
                stepsHistory.push(`Searched for "${sanitizeStepText(q)}"`);
                pastQueries.push(q);
              }
            }
          } else if (act.type === 'click' && Number.isFinite(Number(act.elementIndex))) {
            const clickIdx = Number(act.elementIndex);
            // Deterministic safety gate: intercept ANY final trade/payment/order/submit click
            // and require explicit Yes/No confirmation via an in-chat card!
            const targetEl = ctx.elements.find((e) => e.index === clickIdx);
            const isSubmitLikeInput =
              targetEl?.tag === 'input' && /^(submit|button|image)$/i.test(targetEl.type || '');
            const targetLabels = [
              targetEl?.text,
              targetEl?.ariaLabel,
              ...(isSubmitLikeInput ? [targetEl?.valuePreview] : []),
            ];
            const targetLabel = (
              targetEl?.text ||
              targetEl?.ariaLabel ||
              (isSubmitLikeInput ? targetEl?.valuePreview : '') ||
              ''
            ).trim();
            if (readOnlyNavigation) {
              if (!targetEl) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(`Blocked click on unknown element [${clickIdx}] in read-only exploration mode.`);
                syncCard();
                continue;
              }
              const targetType = (targetEl.type || '').toLowerCase();
              const targetRole = (targetEl.role || '').toLowerCase();
              const isFormSubmitOrToggle =
                (targetEl.tag === 'input' && /^(?:submit|reset|image|checkbox|radio)$/.test(targetType)) ||
                (targetEl.tag === 'button' && targetType === 'reset') ||
                /^(?:switch|checkbox|radio|menuitemcheckbox|menuitemradio)$/.test(targetRole) ||
                /^(?:switch|checkbox|radio|menuitemcheckbox|menuitemradio)$/.test(targetType);
              if (isFormSubmitOrToggle) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(
                  `Blocked form submit/reset/toggle control [${clickIdx}] ("${sanitizeStepText(targetLabel || targetType || targetRole)}") in read-only exploration mode.`
                );
                syncCard();
                continue;
              }
              if (!targetLabel) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(`Blocked unlabeled element [${clickIdx}] in read-only exploration mode.`);
                syncCard();
                continue;
              }
              const safeReadOnlySubmitLabel =
                Boolean(targetLabel) &&
                /^(?:view|show|see|open|expand|details?|more\s+details|balances?|holdings?|positions?|accounts?|activity|transactions?|statements?|history|filter|search|previous|back|close|dismiss|collapse)\b/i.test(
                  targetLabel
                );
              const hasGenericWizardLabel = targetLabels.some((lbl) => {
                if (!lbl) return false;
                const stripped = lbl.replace(/[\u2190-\u21ff\u25b6\u25ba\u279c\u27a1\u2039\u203a\u00ab\u00bb<>→←]+/g, '').trim();
                return /^(?:continue|next(?:\s+step)?|proceed|go|finish)$/i.test(stripped);
              });
              if (
                ((targetEl.tag === 'button' && targetType === 'submit') ||
                  (targetEl.tag === 'input' && targetType === 'button')) &&
                !safeReadOnlySubmitLabel
              ) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(
                  `Blocked generic/unlabeled submit or input button [${clickIdx}] ("${sanitizeStepText(targetLabel || 'unnamed')}") in read-only exploration mode.`
                );
                syncCard();
                continue;
              }
              if (hasGenericWizardLabel) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(
                  `Blocked wizard step control [${clickIdx}] ("${sanitizeStepText(targetLabel || 'unnamed')}") in read-only exploration mode.`
                );
                syncCard();
                continue;
              }
              if (
                isHighStakesSubmitClick(targetLabels, ctx.url, safeText) ||
                isWriteOrTransactionalClick(targetLabels)
              ) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(
                  `Blocked transactional control "${sanitizeStepText(targetLabel)}" in read-only exploration mode — click view/navigation tabs only.`
                );
                syncCard();
                continue;
              }
              if (targetEl.href && !isAllowedReadOnlyUrl(targetEl.href, siteTarget?.domain || '')) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(
                  `Blocked off-domain or mutating link "${sanitizeStepUrl(targetEl.href)}" in read-only exploration mode.`
                );
                syncCard();
                continue;
              }
            } else if (siteTarget?.domain && targetEl?.href && !isAllowedAuthHost(targetEl.href, siteTarget.domain)) {
              steps[steps.length - 1].privacyTag = 'Blocked';
              steps[steps.length - 1].status = 'done';
              stepsHistory.push(
                `Blocked off-domain link "${sanitizeStepUrl(targetEl.href)}" outside ${siteTarget.domain}.`
              );
              syncCard();
              continue;
            }
            if (
              config.requireApprovalForPayments &&
              targetLabel &&
              isHighStakesSubmitClick(targetLabels, ctx.url, safeText)
            ) {
              steps[steps.length - 1] = {
                id: stepId,
                label: `Paused before “${targetLabel.slice(0, 32)}”`,
                status: 'paused',
              };
              const pausedFrame = await this.vm.captureFrame('Waiting for your Yes / No', config.redactPiiBeforeModel);
              syncCard(pausedFrame);

              this.vm.setStatus('waiting_approval');
              const approvalId = uuid();
              const host = (() => {
                try {
                  return new URL(ctx.url).hostname.replace(/^www\./, '');
                } catch {
                  return ctx.url;
                }
              })();
              const estTotalMatch =
                safeText.match(/(?:estimated\s+(?:total|cost|proceeds|amount)|order\s+total|total)\s*[:\-]?\s*(\$[\d,]+(?:\.\d{1,2})?)/i)?.[1] ||
                goal.match(/\$[\d,]+(?:\.\d{1,2})?/)?.[0];
              const isTradeOrder = /\b(buy|sell|trade|order|shares?|etf|stock)\b/i.test(`${goal} ${targetLabel} ${safeText.slice(0, 800)}`);

              this.vault.recordAudit({
                category: 'approval_gate',
                summary: `Hard-paused before "${targetLabel}" on ${host}`,
                detail: 'Deterministic safety gate requires explicit Yes/No confirmation before executing',
              });

              const approvalMsg = this.pushMessage({
                sender: 'haven',
                kind: 'approval',
                text: '',
                approval: {
                  id: approvalId,
                  title: isTradeOrder ? `Confirm Trade · ${targetLabel.slice(0, 36)}` : `Confirm “${targetLabel.slice(0, 40)}”`,
                  description: `Ready to execute on ${host}. Review the details and preview screenshot, then tap Yes or No.`,
                  merchantOrSite: host,
                  amount: estTotalMatch,
                  details: [
                    { label: 'Website', value: host },
                    { label: 'Action', value: targetLabel.slice(0, 48) },
                    { label: 'Requested', value: goal.slice(0, 64) },
                    ...(estTotalMatch ? [{ label: 'Est. Total', value: estTotalMatch }] : []),
                  ],
                  riskLevel: estTotalMatch || isTradeOrder ? 'payment' : 'submission',
                  status: 'pending',
                  screenshotDataUrl: pausedFrame.screenshotDataUrl,
                },
              });

              this.pendingApproval = {
                approvalId,
                messageId: approvalMsg.id,
                requiresLiveVm: true,
                onApprove: async () => {
                  this.vm.setStatus('active');
                  const afterClick = await this.vm.clickElementByIndex(clickIdx, `Confirmed: ${targetLabel}`);
                  steps[steps.length - 1].status = 'done';
                  syncCard(afterClick);
                  stepsHistory.push(`User tapped Yes and executed [${clickIdx}] (${sanitizeStepText(targetLabel)})`);
                  await runLoop(stepNum + 1);
                },
                onReject: async () => {
                  await this.vm.shred('Cancelled by user').catch(() => {});
                  syncCard(undefined, true);
                  this.pushMessage({
                    sender: 'haven',
                    kind: 'text',
                    text: 'Cancelled — nothing was submitted and I closed that private browser.',
                  });
                },
              };
              return;
            }

            // If clicking a search result, navigate cleanly via its extracted href when available!
            const searchTarget = ctx.searchResults.find((r) => r.index === clickIdx);
            if (searchTarget?.url) {
              if (
                (readOnlyNavigation && !isAllowedReadOnlyUrl(searchTarget.url, siteTarget?.domain || '')) ||
                (!readOnlyNavigation && siteTarget?.domain && !isAllowedAuthHost(searchTarget.url, siteTarget.domain))
              ) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                steps[steps.length - 1].status = 'done';
                stepsHistory.push(
                  `Blocked off-domain search link "${sanitizeStepUrl(searchTarget.url)}" outside ${siteTarget?.domain || 'site'}.`
                );
                syncCard();
                continue;
              }
              const host = new URL(searchTarget.url).hostname.replace(/^www\./, '');
              steps[steps.length - 1].label = `Checking ${host}`;
              syncCard();
              newFrame = await this.vm.navigate(searchTarget.url, `Opened ${host}`);
              stepsHistory.push(`Opened search result [${clickIdx}]: ${sanitizeStepUrl(searchTarget.url)}`);
            } else {
              newFrame = await this.vm.clickElementByIndex(clickIdx, plan.userUpdate);
              stepsHistory.push(`Clicked element [${clickIdx}]`);
            }
          } else if (act.type === 'fill' && Number.isFinite(Number(act.elementIndex))) {
            const fillIdx = Number(act.elementIndex);
            const fillEl = ctx.elements.find((e) => e.index === fillIdx);
            const fillType = (fillEl?.type || '').toLowerCase();
            const isTextLikeInput =
              fillEl?.tag === 'input' &&
              (!fillType || /^(?:text|search|date|month|week)$/.test(fillType));
            const fillMeta = `${fillEl?.text || ''} ${fillEl?.placeholder || ''} ${fillEl?.ariaLabel || ''}`;
            const isSafeReadOnlySearchFilter =
              Boolean(fillEl) &&
              isTextLikeInput &&
              !fillEl!.isSensitive &&
              /\b(search|filter|find|query|keyword|date|from\s+date|to\s+date)\b/i.test(fillMeta) &&
              !/\b(amount|dollar|price|qty|quantity|shares?|symbol|ticker|limit|stop|routing|account|card|cvv|ssn|password|pin|otp|code|email|phone|address|zip|beneficiary|recipient|wire|transfer|pay|payment|payee|billing|birth|dob|expir|maturity|swift|iban|tax|memo|message|comment|promo)\b/i.test(
                fillMeta
              );
            if (readOnlyNavigation && !isSafeReadOnlySearchFilter) {
              steps[steps.length - 1].privacyTag = 'Blocked';
              stepsHistory.push(`Blocked filling non-search/sensitive input [${fillIdx}] in read-only exploration mode`);
            } else {
              // Never allow `fill(..., submit: true)` (Enter key) to silently submit a payment, checkout, trade, or
              // transfer form and bypass the mandatory Yes/No approval gate!
              let allowEnterSubmit = readOnlyNavigation ? false : Boolean(act.submit);
              if (allowEnterSubmit && config.requireApprovalForPayments && !isSafeReadOnlySearchFilter) {
                const pageHasHighStakesSubmit = ctx.elements.some((el) => {
                  const isBtnInput =
                    el.tag === 'input' &&
                    /^(?:submit|button|image|reset)$/i.test(el.type || '') &&
                    !el.isSensitive;
                  const labels = [el.text, el.ariaLabel, el.placeholder, isBtnInput ? el.valuePreview : undefined].filter(
                    (v): v is string => Boolean(v && v.trim())
                  );
                  return labels.length > 0 && isHighStakesSubmitClick(labels, ctx.url, safeText);
                });
                const isTransactionalInput =
                  /\b(amount|dollar|price|qty|quantity|shares?|card|cvv|routing|account|wire|transfer|pay|payment|payee|recipient|beneficiary|billing|pin|memo|order|trade)\b/i.test(
                    fillMeta
                  );
                const isHighStakesPageContext =
                  pageHasHighStakesSubmit ||
                  isTransactionalInput ||
                  /\b(checkout|place\s+(?:your\s+)?order|review\s+(?:and\s+)?(?:submit|confirm)|confirm\s+(?:payment|transfer|trade|order|purchase)|pay\s+now|wire\s+transfer|make\s+a\s+payment|bill\s+pay)\b/i.test(
                    `${ctx.url} ${safeText.slice(0, 1200)}`
                  );
                if (isHighStakesPageContext) {
                  allowEnterSubmit = false;
                  stepsHistory.push(
                    `Suppressed Enter-key form submit on [${fillIdx}] so high-stakes submission goes through explicit Yes/No approval.`
                  );
                }
              }
              newFrame = await this.vm.fillElementByIndex(
                fillIdx,
                String(act.value || ''),
                allowEnterSubmit,
                plan.userUpdate
              );
              stepsHistory.push(`Typed into [${fillIdx}]`);
            }
          } else if (act.type === 'select' && Number.isFinite(Number(act.elementIndex))) {
            const selIdx = Number(act.elementIndex);
            const selEl = ctx.elements.find((e) => e.index === selIdx);
            const requestedVal = String(act.value || '').trim();
            const matchedOptionTexts = (selEl?.options || [])
              .filter(
                (o) =>
                  !requestedVal ||
                  o.value.toLowerCase() === requestedVal.toLowerCase() ||
                  o.text.toLowerCase() === requestedVal.toLowerCase() ||
                  o.text.toLowerCase().includes(requestedVal.toLowerCase())
              )
              .flatMap((o) => [o.value, o.text]);
            const optionTextsToCheck =
              matchedOptionTexts.length > 0
                ? matchedOptionTexts
                : (selEl?.options || []).flatMap((o) => [o.value, o.text]);
            const selLabels = [
              selEl?.text,
              selEl?.ariaLabel,
              selEl?.placeholder,
              selEl?.valuePreview,
              requestedVal,
              ...optionTextsToCheck,
            ];
            if (readOnlyNavigation) {
              if (
                !selEl ||
                selEl.tag !== 'select' ||
                isHighStakesSubmitClick(selLabels, ctx.url, safeText) ||
                isWriteOrTransactionalClick(selLabels)
              ) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                stepsHistory.push(
                  `Blocked select on [${selIdx}] in read-only exploration mode — only benign filter dropdowns are permitted.`
                );
              } else {
                newFrame = await this.vm.selectElementByIndex(
                  selIdx,
                  String(act.value || ''),
                  plan.userUpdate
                );
                stepsHistory.push(`Selected "${sanitizeStepText(String(act.value || ''))}" on [${selIdx}]`);
              }
            } else if (
              selEl &&
              selEl.tag !== 'select' &&
              config.requireApprovalForPayments &&
              isHighStakesSubmitClick([selEl.text, selEl.ariaLabel, selEl.valuePreview], ctx.url, safeText)
            ) {
              // Prevent selectElementByIndex non-<select> click fallback from bypassing mandatory Yes/No approval!
              steps[steps.length - 1].privacyTag = 'Blocked';
              stepsHistory.push(
                `Blocked select click-fallback on high-stakes control [${selIdx}] — emit request_approval instead.`
              );
            } else {
              newFrame = await this.vm.selectElementByIndex(
                selIdx,
                String(act.value || ''),
                plan.userUpdate
              );
              stepsHistory.push(`Selected "${sanitizeStepText(String(act.value || ''))}" on [${selIdx}]`);
            }
          } else if (act.type === 'scroll') {
            newFrame = await this.vm.scrollPage(act.direction === 'down' ? 560 : -560);
            stepsHistory.push(`Scrolled ${act.direction}`);
          } else if (act.type === 'fill_vault' && Number.isFinite(Number(act.elementIndex))) {
            if (readOnlyNavigation) {
              steps[steps.length - 1].privacyTag = 'Blocked';
              stepsHistory.push('Blocked vault autofill in read-only exploration mode');
            } else {
              const vaultIdx = Number(act.elementIndex);
              const resolved = this.vault.resolveForInjection(
                act.vaultRef,
                act.field,
                ctx.url,
                config.strictDomainPinning
              );
              if (!resolved.ok) {
                steps[steps.length - 1].privacyTag = 'Blocked';
                stepsHistory.push(`Blocked autofill: ${sanitizeStepText(resolved.error || '', 90)}`);
              } else {
                newFrame = await this.vm.fillElementByIndex(
                  vaultIdx,
                  resolved.value,
                  false,
                  `Filled ${act.field} privately`
                );
                steps[steps.length - 1].privacyTag = 'Private';
                stepsHistory.push(`Filled ${act.vaultRef}.${act.field} privately into [${vaultIdx}]`);
              }
            }
          }
          steps[steps.length - 1].status = 'done';
          syncCard(newFrame);
        } catch (actionErr) {
          steps[steps.length - 1].status = 'done';
          stepsHistory.push(`Step note: ${sanitizeStepText(actionErr instanceof Error ? actionErr.message : String(actionErr), 120)}`);
          syncCard();
        }
      }

      // Always synthesize an easy-to-read answer from all collected pages instead of dumping a lazy fallback!
      const finalCtx = stoppedOnDisallowedUrl ? null : await this.vm.extractPageContext().catch(() => null);
      const finalCtxAllowed =
        Boolean(finalCtx) &&
        (!siteTarget ||
          (Boolean(finalCtx!.url) &&
            (readOnlyNavigation
              ? isAllowedReadOnlyUrl(finalCtx!.url, siteTarget.domain)
              : isAllowedAuthHost(finalCtx!.url, siteTarget.domain))));
      if (siteTarget && finalCtx && !finalCtxAllowed) {
        stoppedOnDisallowedUrl = true;
      }
      if (finalCtx && finalCtxAllowed) {
        const { redacted: finalText } = config.redactPiiBeforeModel
          ? this.vault.redactTextForModel(finalCtx.visibleText)
          : { redacted: finalCtx.visibleText };
        const finalSafeTitle = config.redactPiiBeforeModel
          ? this.vault.redactTextForModel(finalCtx.title || '').redacted
          : finalCtx.title;
        if (finalText.trim()) {
          const existingIdx = gatheredPages.findIndex((p) => p.url === finalCtx.url);
          const entry = { url: finalCtx.url, title: finalSafeTitle, text: finalText };
          if (existingIdx >= 0) gatheredPages[existingIdx] = entry;
          else gatheredPages.push(entry);
        }
      }
      const expectedSiteBase = siteTarget ? normalizeBaseDomain(siteTarget.domain) : '';
      const finalOnExpectedSite = Boolean(
        siteTarget && finalCtx?.url && normalizeBaseDomain(finalCtx.url) === expectedSiteBase
      );
      const pinnedFallbackPages = siteTarget
        ? gatheredPages.filter((p) => Boolean(p.url && normalizeBaseDomain(p.url) === expectedSiteBase))
        : gatheredPages;
      const canPersistSession =
        rememberSession &&
        !stoppedOnDisallowedUrl &&
        finalOnExpectedSite &&
        finalCtxAllowed;
      if (siteTarget && pinnedFallbackPages.length > 0) {
        if (canPersistSession) {
          await this.vm.persistSiteSession(siteTarget.domain).catch(() => {});
        }
        this.recordAuthenticatedSiteContext({
          site: siteTarget,
          vaultRef: this.vault.findByDomain(siteTarget.domain)?.vaultRef,
          rememberSession,
          pages: pinnedFallbackPages,
          elements: finalCtxAllowed && finalOnExpectedSite ? finalCtx?.elements : undefined,
        });
      }
      syncCard(undefined, true);
      if (this.vm.getState().status !== 'takeover') {
        await this.vm.shred('Task finished — private browser closed').catch(() => {});
      }

      const finalSynthesisPages = siteTarget
        ? gatheredPages.filter(
            (p) => Boolean(p.url && normalizeBaseDomain(p.url) === normalizeBaseDomain(siteTarget.domain))
          )
        : gatheredPages;

      if (stoppedOnDisallowedUrl && (!readOnlyNavigation || finalSynthesisPages.length === 0)) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: `I stopped ${readOnlyNavigation ? 'checking' : 'working on'} ${siteTarget?.siteName || 'that site'} because the page redirected away from ${siteTarget?.domain || 'the expected site'}.`,
        });
        return;
      }

      if (finalSynthesisPages.length === 0) {
        this.pushMessage({
          sender: 'haven',
          kind: 'text',
          text: siteTarget
            ? `I couldn’t read the updated page details from ${siteTarget.siteName} right now — please ask me again in a moment and I’ll check it fresh.`
            : 'I couldn’t load the page details right now — please ask me again in a moment and I’ll retry.',
        });
        return;
      }

      const synthesized = await synthesizeWebAnswer(config, {
        goal,
        pages: finalSynthesisPages,
        conversationContext,
        userTimeZone: this.profile.getTimeZone(),
        locationLabel: safeLocationSummary,
      });

      this.pushMessage({
        sender: 'haven',
        kind: 'text',
        text: synthesized,
        ...(offerLocationPrompt ? { locationPrompt: true } : {}),
      });
      } catch (loopErr) {
        if (
          !this.pendingApproval &&
          !this.pendingManualSignIn &&
          this.pendingTwoFactors.size === 0 &&
          this.vm.getState().status !== 'takeover' &&
          this.vm.isRunning()
        ) {
          await this.vm.shred('Closed private browser after unexpected error').catch(() => {});
        }
        syncCard(undefined, true);
        throw loopErr;
      }
    };

    await runLoop(1);
  }
}
