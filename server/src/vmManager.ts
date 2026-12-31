import dns from 'node:dns/promises';
import net from 'node:net';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { v4 as uuid } from 'uuid';
import {
  RemoteBrowserWorkerClient,
  getRemoteWorkerConfigFromEnv,
  sharedLocalPlaywrightBackend,
  type AcquiredBrowserSession,
} from './browserDriver.js';
import type { BrowserFrame, DOMElementSnapshot, VMState, VMStatus } from './types.js';
import { isSharedMultiTenantDomain, isUnderMultiTenantPlatform, normalizeBaseDomain, type EncryptedVault } from './vault.js';

const DESKTOP_VIEWPORT = { width: 1200, height: 760 };
const MOBILE_VIEWPORT = { width: 412, height: 780 };

// Fast cached SSRF guard using TWO separate native net.BlockLists (IPv4 vs IPv6!):
// CRITICAL: Node's net.BlockList maps IPv4 checks onto IPv6 rules internally, so ::ffff:0:0/96
// MUST live in a dedicated IPv6-only BlockList (otherwise it would block ALL public IPv4 sites!).
const hostSafetyCache = new Map<string, { blocked: boolean; expiresAt: number }>();

const BLOCKED_IPV4_LIST = new net.BlockList();
// IPv4 loopback, private, link-local (GCP metadata), CGNAT, documentation, multicast & reserved
BLOCKED_IPV4_LIST.addSubnet('0.0.0.0', 8, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('10.0.0.0', 8, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('100.64.0.0', 10, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('127.0.0.0', 8, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('169.254.0.0', 16, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('172.16.0.0', 12, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('192.0.0.0', 24, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('192.0.2.0', 24, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('192.168.0.0', 16, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('198.18.0.0', 15, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('198.51.100.0', 24, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('203.0.113.0', 24, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('224.0.0.0', 4, 'ipv4');
BLOCKED_IPV4_LIST.addSubnet('240.0.0.0', 4, 'ipv4');
BLOCKED_IPV4_LIST.addAddress('255.255.255.255', 'ipv4');

const BLOCKED_IPV6_LIST = new net.BlockList();
// IPv6 unspecified, loopback, IPv4-compatible, ALL IPv4-mapped (::ffff:0:0/96), NAT64, ULA, link-local, multicast
BLOCKED_IPV6_LIST.addAddress('::', 'ipv6');
BLOCKED_IPV6_LIST.addAddress('::1', 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('::', 96, 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('::ffff:0:0', 96, 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('64:ff9b::', 96, 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('64:ff9b:1::', 48, 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('100::', 64, 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('fc00::', 7, 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('fe80::', 10, 'ipv6');
BLOCKED_IPV6_LIST.addSubnet('ff00::', 8, 'ipv6');

function isPrivateOrReservedIp(ipRaw: string): boolean {
  // Strip brackets and IPv6 zone indices (e.g. fe80::1%eth0)
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return true;
  const ver = net.isIP(ip);
  if (ver === 4) return BLOCKED_IPV4_LIST.check(ip, 'ipv4');
  if (ver === 6) return BLOCKED_IPV6_LIST.check(ip, 'ipv6');
  return true;
}

async function isBlockedBrowserHost(hostnameRaw: string): Promise<boolean> {
  const host = hostnameRaw.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '').split('%')[0];
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host === 'host.docker.internal'
  ) {
    return true;
  }
  if (net.isIP(host)) {
    return isPrivateOrReservedIp(host);
  }
  const now = Date.now();
  const cached = hostSafetyCache.get(host);
  if (cached && cached.expiresAt > now) return cached.blocked;
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    const blocked = records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address));
    if (hostSafetyCache.size >= 1000) {
      for (const [k, v] of hostSafetyCache.entries()) {
        if (v.expiresAt <= now) hostSafetyCache.delete(k);
      }
      if (hostSafetyCache.size >= 1000) {
        hostSafetyCache.clear();
      }
    }
    hostSafetyCache.set(host, { blocked, expiresAt: now + 5_000 });
    return blocked;
  } catch {
    // Do not poison cache on transient DNS miss; fail closed for unresolvable internal hosts
    return true;
  }
}

async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid website address.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}" — only public http/https sites are allowed.`);
  }
  if (await isBlockedBrowserHost(parsed.hostname)) {
    throw new Error(`Blocked private or internal network address (${parsed.hostname}).`);
  }
  return parsed;
}

/**
 * Formats a clean, human-readable 2FA prompt from raw webpage text — stripping
 * header/navigation chrome ("Back", "United States English", duplicate labels, button text)
 * so every website's security code card reads naturally.
 */
export function formatCleanTwoFactorHint(
  rawText: string,
  mode: 'code' | 'push_or_code' = 'code'
): string {
  if (mode === 'push_or_code') {
    return 'Approve the sign-in notification on your phone, then tap below — or enter a security code instead.';
  }

  const text = String(rawText || '').replace(/\s+/g, ' ').trim();
  const digitMatch = text.match(/\b([4678])[-\u2010-\u2015 ]?digit\b/i);
  const codeWord = digitMatch ? `${digitMatch[1]}-digit code` : 'security code';

  // Extract masked phone last-4 digits across common site formats:
  // "(***) ***-1064", "***-***-1064", "•••-•••-1064", "+1 ••• ••• 1064", "XXX-XXX-1064",
  // "sent to ***-1064", "ending in 1064", "last 4 digits 1064"
  const phoneMatch =
    text.match(/(?:^|[^\w*•●])(?:\+?1[\s.-]*)?(?:\([*•●xX]{3}\)\s*|[*•●xX]{3}[-\s.]?)[*•●xX]{3}[-\s.]?(\d{4})\b/) ||
    text.match(
      /\b(?:sent to|texted to|called|phone|mobile|number|sms)[^.?!]{0,40}?(?:ending (?:in|with)\s*)?[*•●·xX-]{2,8}(\d{4})\b/i
    ) ||
    text.match(/\b(?:ending (?:in|with)|last (?:4|four) digits?(?: of)?)\s*[*•●·xX-]*(\d{4})\b/i);
  if (phoneMatch?.[1]) {
    const digits = phoneMatch[1];
    const isVoiceCall =
      /\b(calling|phone call|voice call|automated call)\b/i.test(text) &&
      !/\b(text|sms|texted)\b/i.test(text);
    if (isVoiceCall) {
      return `Enter the ${codeWord} from the phone call to •••-•••-${digits}.`;
    }
    const isExplicitSms = /\b(text|sms|texted)\b/i.test(text);
    return isExplicitSms
      ? `Enter the ${codeWord} texted to •••-•••-${digits}.`
      : `Enter the ${codeWord} sent to •••-•••-${digits}.`;
  }

  // Extract masked or visible email address (excluding generic support/noreply addresses)
  const emailMatch = text.match(/(?:^|[\s:(])([a-z0-9._%+*•●-]+@[a-z0-9*•●.-]+\.[a-z]{2,})\b/i);
  if (emailMatch?.[1] && !/^(support|help|noreply|no-reply|info|contact)@/i.test(emailMatch[1])) {
    return `Enter the ${codeWord} sent to ${emailMatch[1]}.`;
  }

  if (/\b(authenticator app|google authenticator|microsoft authenticator|authy|duo mobile|totp)\b/i.test(text)) {
    return `Enter the ${codeWord} from your authenticator app.`;
  }

  if (/\b(text message|texted|sms|mobile number|check your phone|your phone)\b/i.test(text)) {
    return `Enter the ${codeWord} sent to your phone.`;
  }

  if (/\b(your email|email address|emailed|check your email)\b/i.test(text)) {
    return `Enter the ${codeWord} sent to your email.`;
  }

  return `Enter the ${codeWord} sent to your phone or authenticator app.`;
}

const TRUSTED_IDP_AUTH_HOSTS = new Set([
  'accounts.google.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'api.id.me',
]);

/**
 * Validates that an auth / 2FA / interstitial URL stays strictly on the expected site's
 * public-suffix base domain OR an explicitly allowlisted HTTPS identity provider (Google, Apple, Microsoft, ID.me, Duo).
 * Prevents open/compromised redirects from hijacking 2FA method pickers or pinning attacker OTP pages!
 */
export function isAllowedAuthHost(rawUrl: string, expectedBaseDomain: string): boolean {
  const cleanUrl = (rawUrl || '').trim();
  const expectedBase = normalizeBaseDomain(expectedBaseDomain || '');
  if (!cleanUrl || !expectedBase || isSharedMultiTenantDomain(expectedBase)) return false;
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (normalizeBaseDomain(host) === expectedBase) return true;
  if (parsed.protocol === 'https:' && (TRUSTED_IDP_AUTH_HOSTS.has(host) || host.endsWith('.duosecurity.com'))) {
    return true;
  }
  return false;
}

export class EphemeralVMManager {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private activeSession: AcquiredBrowserSession | null = null;
  private sessionEphemeral = false;
  private sessionSilentMode = false;
  private forceEphemeral = false;
  private lastNavigationStatus: number | null = null;
  private lastNavigationStatusUrl = '';
  private lifecycleChain: Promise<unknown> = Promise.resolve();
  private lifecycleGen = 0;
  private readonly workspaceId: string;
  private readonly localBackend = sharedLocalPlaywrightBackend;
  private readonly remoteWorker: RemoteBrowserWorkerClient | null;
  private vault: EncryptedVault;
  private state: VMState = {
    vmId: null,
    status: 'sleeping',
    region: 'local-isolated',
    isolationType: 'Disappearing private browser · Zero host cookies',
    bootedAt: null,
    idleSecondsRemaining: null,
    currentUrl: null,
    currentTitle: null,
    activeDomains: [],
    memoryWipedCount: 0,
    lastFrame: null,
  };

  private idleTimeoutSec = Number(process.env.VM_IDLE_TIMEOUT_SEC || 300);
  private lastActivityMs = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private stateListeners = new Set<(state: VMState) => void>();
  private frameListeners = new Set<(frame: BrowserFrame) => void>();
  private cursorPos = { x: 206, y: 360 };
  private viewportMode: 'desktop' | 'mobile' = 'desktop';
  private suppressAutoAdoptPopups = false;

  private withLifecycleLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lifecycleChain.catch(() => {}).then(fn);
    this.lifecycleChain = run.catch(() => {});
    return run;
  }

  private getActiveViewport() {
    return this.viewportMode === 'mobile' ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT;
  }

  async setViewportMode(mode: 'desktop' | 'mobile'): Promise<void> {
    if (this.viewportMode === mode) return;
    this.viewportMode = mode;
    const vp = this.getActiveViewport();
    if (this.page && !this.page.isClosed()) {
      await this.page.setViewportSize(vp).catch(() => {});
      await this.captureFrame(`Switched to ${mode} view`).catch(() => {});
    }
  }

  constructor(
    vault: EncryptedVault,
    workspaceId = 'default',
    remoteWorkerOverride?: RemoteBrowserWorkerClient | null
  ) {
    this.vault = vault;
    this.workspaceId = workspaceId;
    if (remoteWorkerOverride !== undefined) {
      this.remoteWorker = remoteWorkerOverride;
    } else {
      const envCfg = getRemoteWorkerConfigFromEnv();
      this.remoteWorker = envCfg ? new RemoteBrowserWorkerClient(envCfg) : null;
    }
    if (this.remoteWorker) {
      this.state.region = 'dedicated-desktop-vm';
      this.state.isolationType = 'Dedicated private desktop browser · Isolated per account';
    }
    this.startIdleWatchdog();
  }

  setIdleTimeout(sec: number) {
    this.idleTimeoutSec = Math.max(30, sec);
  }

  onStateChange(fn: (state: VMState) => void): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  onFrame(fn: (frame: BrowserFrame) => void): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  getState(): VMState {
    return { ...this.state };
  }

  isRunning(): boolean {
    return Boolean(
      this.page &&
        !this.page.isClosed() &&
        this.state.status !== 'sleeping' &&
        this.state.status !== 'shredding'
    );
  }

  private emitState() {
    const snap = this.getState();
    for (const fn of this.stateListeners) fn(snap);
  }

  private emitFrame(frame: BrowserFrame) {
    this.state.lastFrame = frame;
    this.state.currentUrl = frame.url;
    this.state.currentTitle = frame.title;
    for (const fn of this.frameListeners) fn(frame);
    this.emitState();
  }

  private touchActivity() {
    this.lastActivityMs = Date.now();
    this.state.idleSecondsRemaining = this.idleTimeoutSec;
  }

  private startIdleWatchdog() {
    this.idleTimer = setInterval(() => {
      if (
        !this.context ||
        this.state.status === 'sleeping' ||
        this.state.status === 'booting' ||
        this.state.status === 'shredding'
      ) {
        return;
      }
      // Give generous 10-minute inactivity safety ceiling during waiting_approval/takeover so rooms NEVER leak forever!
      const effectiveTimeout =
        this.state.status === 'takeover' || this.state.status === 'waiting_approval'
          ? Math.max(this.idleTimeoutSec, 600)
          : this.idleTimeoutSec;
      const elapsedSec = Math.floor((Date.now() - this.lastActivityMs) / 1000);
      const remaining = Math.max(0, effectiveTimeout - elapsedSec);
      this.state.idleSecondsRemaining = remaining;
      this.emitState();

      if (remaining === 0) {
        void this.shred('Cleared automatically after inactivity');
      }
    }, 1000);
  }

  setStatus(status: VMStatus) {
    this.state.status = status;
    this.emitState();
  }

  setSilent(silent: boolean) {
    if (this.state.silent !== silent) {
      this.state.silent = silent;
      this.emitState();
    }
  }

  /**
   * Forces the next browser session to use a throwaway ephemeral profile even when visible
   * (e.g., when a user unchecks "Remember session" on a site sign-in card).
   */
  setForceEphemeral(ephemeral: boolean) {
    this.forceEphemeral = ephemeral;
  }

  async ensureBooted(): Promise<Page> {
    const reqGen = this.lifecycleGen;
    return this.withLifecycleLock(async () => {
      this.touchActivity();
      if (reqGen !== this.lifecycleGen) {
        throw new Error('Browser session was closed while starting.');
      }

      const wantSilent = Boolean(this.state.silent);
      const wantEphemeral = Boolean(wantSilent || this.forceEphemeral);
      // Symmetrically swap / recycle contexts whenever isolation or silent mode changes
      // (prevents silent untrusted web lookups from EVER sharing cookies/profile with authenticated banking sessions,
      // both on remote dedicated desktop workers AND local Playwright fallback!).
      if (this.page && !this.page.isClosed()) {
        const needsRecycle =
          this.sessionEphemeral !== wantEphemeral ||
          this.sessionSilentMode !== wantSilent;
        if (needsRecycle) {
          const savedSilent = Boolean(this.state.silent);
          const savedForceEphemeral = this.forceEphemeral;
          await this.shredUnlocked(
            wantEphemeral ? 'Switching to disappearing private browser' : 'Switching to dedicated personal browser',
            { wipeProfile: false, preserveModeFlags: true }
          );
          this.state.silent = savedSilent;
          this.forceEphemeral = savedForceEphemeral;
        } else {
          return this.page;
        }
      }

      const vmId = `vm-${uuid().slice(0, 8)}`;
      this.state.vmId = vmId;
      this.state.status = 'booting';
      this.state.bootedAt = new Date().toISOString();
      this.state.activeDomains = [];
      this.emitState();

      const acquireOpts = {
        workspaceId: this.workspaceId,
        ephemeral: wantEphemeral,
        viewport: this.getActiveViewport(),
        viewportMode: this.viewportMode,
      };

      let session: AcquiredBrowserSession | null = null;
      try {
        if (this.remoteWorker) {
          try {
            session = await this.remoteWorker.acquireSession(acquireOpts);
          } catch (remoteErr) {
            console.warn(
              `[VM] Remote desktop browser worker failed (${remoteErr instanceof Error ? remoteErr.message : String(remoteErr)}) — falling back to local browser.`
            );
            session = await this.localBackend.acquireSession(acquireOpts);
          }
        } else {
          session = await this.localBackend.acquireSession(acquireOpts);
        }

        // If shred() / wipePersistentProfile() ran concurrently while we were booting, discard immediately!
        if (reqGen !== this.lifecycleGen) {
          await session.release({ wipeCookies: false }).catch(() => {});
          session = null;
          this.state.vmId = null;
          this.state.status = 'sleeping';
          this.state.bootedAt = null;
          this.state.idleSecondsRemaining = null;
          this.emitState();
          throw new Error('Browser session was closed while starting.');
        }

        this.activeSession = session;
        this.sessionEphemeral = !session.persistentProfile;
        this.sessionSilentMode = wantSilent;
        this.browser = session.browser;
        this.context = session.context;
        this.page = session.page;
        this.state.region = session.regionLabel;
        this.state.isolationType = session.isolationLabel;

        this.vault.recordAudit({
          category: 'vm_lifecycle',
          summary: `Opened private browser (${vmId})`,
          detail: session.isolationLabel,
        });

        // When running locally or on a worker WITHOUT verified OS-level kernel iptables egress blocking,
        // enforce full SSRF, Service Worker & scheme filtering via Playwright CDP Fetch/WebSocket interception.
        // On hardened GCE Linux browser VMs (`session.osEgressGuard === true`), kernel iptables/ip6tables on
        // UID `haven-chrome` + Chrome Enterprise `URLBlocklist` ALREADY block all private/loopback/metadata/RFC1918/
        // IPv6-private/file/ftp traffic at the OS layer (even defeating DNS rebinding & Service Workers), so skipping
        // per-subresource CDP interception eliminates 100+ VPC round-trips per bank page and prevents CDP Fetch stalls.
        if (!session.osEgressGuard) {
          await this.context.route('**/*', async (route) => {
            const req = route.request();
            const reqUrl = req.url();
            const resourceType = req.resourceType();
            try {
              if (req.headers()['service-worker'] === 'script') {
                await route.abort('blockedbyclient');
                return;
              }
              const parsed = new URL(reqUrl);
              if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
                // Allow inline data/blob URLs only for non-document subresources (images/fonts/styles)
                if (resourceType !== 'document') {
                  await route.continue();
                  return;
                }
                await route.abort('blockedbyclient');
                return;
              }
              if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                this.vault.recordAudit({
                  category: 'egress_block',
                  summary: `Blocked restricted URI: ${reqUrl.slice(0, 48)}`,
                  detail: 'Only public http/https websites are accessible inside the private browser',
                });
                await route.abort('blockedbyclient');
                return;
              }
              if (await isBlockedBrowserHost(parsed.hostname)) {
                this.vault.recordAudit({
                  category: 'egress_block',
                  summary: `Blocked internal/private host: ${parsed.hostname}`,
                  detail: 'Private LAN, loopback, and cloud metadata endpoints are strictly blocked',
                });
                await route.abort('blockedbyclient');
                return;
              }
              await route.continue();
            } catch {
              await route.abort('blockedbyclient');
            }
          });

          // WebSocket SSRF guard (blocks ws:// / wss:// connections to loopback, LAN, and cloud metadata!)
          await this.context.routeWebSocket(/.*/, async (wsRoute) => {
            try {
              const parsed = new URL(wsRoute.url());
              if (
                (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') ||
                (await isBlockedBrowserHost(parsed.hostname))
              ) {
                this.vault.recordAudit({
                  category: 'egress_block',
                  summary: `Blocked private WebSocket: ${parsed.hostname || wsRoute.url().slice(0, 40)}`,
                  detail: 'WebSocket connections to private LAN, loopback, and cloud metadata endpoints are strictly blocked',
                });
                await wsRoute.close({ code: 1008, reason: 'Blocked private or internal network address' });
                return;
              }
              wsRoute.connectToServer();
            } catch {
              await wsRoute.close({ code: 1008, reason: 'Blocked invalid WebSocket address' }).catch(() => {});
            }
          });
        }

        const attachPageAudit = (p: Page) => {
          p.on('response', (res) => {
            try {
              if (p !== this.page) return;
              if (res.frame() !== p.mainFrame() || !res.request().isNavigationRequest()) return;
              const st = res.status();
              // Ignore 3xx redirect intermediates so the final response status (200/403/404/429/5xx) sticks
              if (st < 300 || st >= 400) {
                this.lastNavigationStatus = st;
                this.lastNavigationStatusUrl = res.url().split('#')[0];
              }
            } catch {
              // ignore
            }
          });
          p.on('framenavigated', (frame) => {
            if (frame !== p.mainFrame()) return;
            try {
              const parsed = new URL(frame.url());
              if (parsed.hostname && !this.state.activeDomains.includes(parsed.hostname)) {
                this.state.activeDomains = [...this.state.activeDomains, parsed.hostname].slice(-12);
                this.vault.recordAudit({
                  category: 'egress_allow',
                  summary: `Visited ${parsed.hostname}`,
                  detail: `Isolated request inside ${vmId}`,
                });
              }
            } catch {
              // ignore about:blank
            }
          });
        };

        // Follow real new tabs seamlessly into the active single view (ignore about:blank helper popups
        // and temporary clickMatchingListingCard inspection popups so we never race-close the active page!)
        this.context.on('page', async (newPage) => {
          try {
            if (this.activeSession && !this.activeSession.osEgressGuard && this.context) {
              try {
                const tabCdp = await this.context.newCDPSession(newPage);
                await tabCdp.send('Network.enable').catch(() => {});
                await tabCdp.send('Network.setBypassServiceWorker', { bypass: true }).catch(() => {});
              } catch {
                // non-fatal
              }
            }
            if (this.suppressAutoAdoptPopups) {
              return;
            }
            await newPage.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
            if (this.suppressAutoAdoptPopups || newPage.isClosed()) {
              return;
            }
            const nextUrl = newPage.url();
            if (!nextUrl.startsWith('http://') && !nextUrl.startsWith('https://')) {
              return;
            }
            const oldPage = this.page;
            this.page = newPage;
            this.page.setDefaultTimeout(15000);
            await this.page.setViewportSize(this.getActiveViewport()).catch(() => {});
            attachPageAudit(newPage);
            if (oldPage && !oldPage.isClosed()) {
              await oldPage.close().catch(() => {});
            }
          } catch {
            // ignore
          }
        });

        this.page.setDefaultTimeout(15000);
        attachPageAudit(this.page);
        this.touchActivity();
        this.state.status = 'active';
        this.emitState();
        return this.page;
      } catch (bootErr) {
        if (this.activeSession) {
          await this.activeSession.release({ wipeCookies: false }).catch(() => {});
        } else if (session) {
          await session.release({ wipeCookies: false }).catch(() => {});
        }
        this.activeSession = null;
        this.sessionEphemeral = false;
        this.sessionSilentMode = false;
        this.browser = null;
        this.context = null;
        this.page = null;
        this.state.vmId = null;
        this.state.status = 'sleeping';
        this.state.bootedAt = null;
        this.state.idleSecondsRemaining = null;
        this.emitState();
        throw bootErr;
      }
    });
  }

  async captureFrame(stepLabel?: string, redactPii = false): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();

    // Skip slow full-page PNG screenshot capture during invisible read-only lookups!
    if (this.state.silent) {
      const curBaseUrl = page.url().split('#')[0];
      const matchedHttpStatus =
        this.lastNavigationStatus !== null &&
        this.lastNavigationStatusUrl &&
        this.lastNavigationStatusUrl === curBaseUrl
          ? this.lastNavigationStatus
          : undefined;
      const frame: BrowserFrame = {
        screenshotDataUrl: '',
        url: page.url(),
        title: await page.title().catch(() => ''),
        timestamp: new Date().toISOString(),
        viewport: this.getActiveViewport(),
        stepLabel,
        redactedCount: 0,
        ...(matchedHttpStatus !== undefined ? { httpStatus: matchedHttpStatus } : {}),
      };
      this.state.currentUrl = frame.url;
      this.state.currentTitle = frame.title;
      return frame;
    }

    let redactedCount = 0;
    const framesToRedact = redactPii ? page.frames() : [];
    if (redactPii) {
      for (const f of framesToRedact) {
        const count = await f
          .evaluate(() => {
            let n = 0;
            const roots: Array<Document | ShadowRoot> = [document];
            while (roots.length > 0) {
              const r = roots.pop()!;
              r.querySelectorAll<HTMLInputElement>('input').forEach((el) => {
                const meta = `${el.autocomplete || ''} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
                const isSensitiveInput =
                  el.type === 'password' ||
                  el.dataset.sensitive === 'true' ||
                  el.autocomplete === 'one-time-code' ||
                  el.maxLength === 1 ||
                  /(otp|passcode|verification.?code|auth.?code|one.?time|security.?code|mfa|2fa|cvv|cvc|ssn)/i.test(meta);
                if (isSensitiveInput) {
                  el.dataset.havenOrigFilter = el.style.filter || '';
                  el.dataset.havenBlurred = '1';
                  el.style.filter = 'blur(7px)';
                  n += 1;
                }
              });
              r.querySelectorAll('*').forEach((el) => {
                if (el.shadowRoot) roots.push(el.shadowRoot);
              });
            }
            return n;
          })
          .catch(() => 0);
        redactedCount += count;
      }
    }

    const buf = await page.screenshot({ type: 'jpeg', quality: 72 });

    if (redactPii && redactedCount > 0) {
      for (const f of framesToRedact) {
        await f
          .evaluate(() => {
            const roots: Array<Document | ShadowRoot> = [document];
            while (roots.length > 0) {
              const r = roots.pop()!;
              r.querySelectorAll<HTMLElement>('input[data-haven-blurred="1"]').forEach((el) => {
                el.style.filter = el.dataset.havenOrigFilter || '';
                delete el.dataset.havenOrigFilter;
                delete el.dataset.havenBlurred;
              });
              r.querySelectorAll('*').forEach((el) => {
                if (el.shadowRoot) roots.push(el.shadowRoot);
              });
            }
          })
          .catch(() => {});
      }
    }

    const curBaseUrl = page.url().split('#')[0];
    const matchedHttpStatus =
      this.lastNavigationStatus !== null &&
      this.lastNavigationStatusUrl &&
      this.lastNavigationStatusUrl === curBaseUrl
        ? this.lastNavigationStatus
        : undefined;
    const frame: BrowserFrame = {
      screenshotDataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
      url: page.url(),
      title: await page.title().catch(() => ''),
      timestamp: new Date().toISOString(),
      viewport: this.getActiveViewport(),
      stepLabel,
      redactedCount,
      ...(matchedHttpStatus !== undefined ? { httpStatus: matchedHttpStatus } : {}),
    };

    this.emitFrame(frame);
    return frame;
  }

  async navigate(url: string, stepLabel?: string, timeoutMs = 18000): Promise<BrowserFrame> {
    const raw = url.trim();
    const target = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
    let parsedTarget: URL;
    try {
      parsedTarget = await assertPublicHttpUrl(target);
    } catch (err) {
      this.vault.recordAudit({
        category: 'egress_block',
        summary: `Blocked restricted navigation: ${target.slice(0, 48)}`,
        detail: err instanceof Error ? err.message : 'Only public http/https websites are accessible',
      });
      throw err;
    }
    const page = await this.ensureBooted();
    this.touchActivity();
    this.lastNavigationStatus = null;
    this.lastNavigationStatusUrl = '';
    try {
      const resp = await page.goto(parsedTarget.toString(), { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      if (resp) {
        const st = resp.status();
        if (st < 300 || st >= 400) {
          this.lastNavigationStatus = st;
          this.lastNavigationStatusUrl = resp.url().split('#')[0];
        }
      }
    } catch (err) {
      if (page.url() === 'about:blank') throw err;
    }
    await page.waitForTimeout(this.state.silent ? 450 : 850);
    if (!this.state.silent) {
      await this.dismissCookieBanners(page);
    }
    return this.captureFrame(stepLabel || `Opened ${parsedTarget.hostname}`);
  }

  private async dismissCookieBanners(page: Page) {
    try {
      const selectors = [
        '#onetrust-accept-btn-handler',
        'button[id*="accept" i]',
        'button[aria-label*="accept" i]',
        'button:has-text("Accept All")',
        'button:has-text("Accept all")',
        'button:has-text("I Agree")',
      ];
      for (const sel of selectors) {
        const loc = page.locator(sel).first();
        if (await loc.isVisible({ timeout: 250 }).catch(() => false)) {
          await loc.click({ timeout: 1000 }).catch(() => {});
          await page.waitForTimeout(250);
          break;
        }
      }
    } catch {
      // non-fatal
    }
  }

  async searchWeb(query: string, options?: { deadlineMs?: number }): Promise<BrowserFrame> {
    // Persistent multi-provider public search (NO Bing, NO Yahoo!): Brave -> Google -> DuckDuckGo HTML -> Mojeek.
    // Respects any human verification gate cleanly (never bypasses), tries alternate providers, and
    // falls back to a simplified keyword query if the full query yields empty/blocked results.
    const buildProviders = (q: string) => [
      `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
      `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=en&gl=us`,
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      `https://www.mojeek.com/search?q=${encodeURIComponent(q)}`,
    ];

    const blockedRe =
      /(http error 5|isn't working|access denied|access to this page has been denied|403 forbidden|just a moment|attention required!?\s*\|\s*cloudflare|cloudflare ray id|checking your browser|performing security verification|pardon our interruption|press\s*(?:&|and)\s*hold|reference #18\.|incident number:\s*18\.|site is currently unavailable|one last step|verifying you'?re not a bot|please verify you are a human|verify you are human|confirm you are human|complete the (?:security )?challenge|protected by altcha|switch to traditional captcha|captcha|unusual traffic|our systems have detected unusual traffic|enable javascript|before you continue to google|bots (?:use|are using) duckduckgo|select all squares|verify you are not a bot|something went wrong|an error occurred|temporarily unavailable|service unavailable|too many requests|rate limit exceeded|bad gateway|gateway timeout)/i;

    const simplified = query
      .replace(/\b(today|tonight|right now|latest|current|please|check)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const queryAttempts =
      simplified && simplified.length >= 3 && simplified.toLowerCase() !== query.trim().toLowerCase()
        ? [query.trim(), simplified]
        : [query.trim()];

    let lastFrame: BrowserFrame | null = null;
    for (const qAttempt of queryAttempts) {
      for (const url of buildProviders(qAttempt)) {
        if (options?.deadlineMs && Date.now() >= options.deadlineMs) {
          return lastFrame || this.captureFrame(`Searching “${query}”`);
        }
        try {
          const remaining = options?.deadlineMs ? Math.max(3500, options.deadlineMs - Date.now()) : 9000;
          const frame = await this.navigate(url, `Searching “${qAttempt}”`, Math.min(9000, remaining));
          lastFrame = frame;
          const ctx = await this.extractPageContext({ skipHydrationWait: true });
          const text = (ctx.visibleText || '').trim();
          const isBroken =
            ctx.url.startsWith('chrome-error://') ||
            ctx.url.includes('/sorry/') ||
            ctx.url.includes('consent.google.com') ||
            text.length < 150 ||
            blockedRe.test(text.slice(0, 750)) ||
            ctx.searchResults.length === 0;
          if (!isBroken) return frame;
        } catch {
          // Try next open search provider cleanly
        }
      }
    }
    return lastFrame || this.captureFrame(`Searching “${query}”`);
  }

  private async ensureCursorOverlay(page: Page) {
    await page
      .evaluate(({ x, y }) => {
        if (document.getElementById('__haven_cursor__')) return;
        const style = document.createElement('style');
        style.id = '__haven_cursor_style__';
        style.textContent = `
          #__haven_cursor__ {
            position: fixed;
            left: ${x}px;
            top: ${y}px;
            width: 24px;
            height: 24px;
            pointer-events: none;
            z-index: 2147483647;
            transform: translate(-2px, -2px);
            filter: drop-shadow(0 2px 6px rgba(0,0,0,0.28));
            transition: left 90ms ease-out, top 90ms ease-out;
          }
          .__haven_ripple__ {
            position: fixed;
            width: 34px;
            height: 34px;
            margin-left: -17px;
            margin-top: -17px;
            border-radius: 9999px;
            border: 2.5px solid #1D6F52;
            background: rgba(29, 111, 82, 0.22);
            pointer-events: none;
            z-index: 2147483646;
            animation: __havenRipple 0.55s ease-out forwards;
          }
          @keyframes __havenRipple {
            from { transform: scale(0.45); opacity: 0.95; }
            to { transform: scale(1.65); opacity: 0; }
          }
        `;
        document.documentElement.appendChild(style);
        const cur = document.createElement('div');
        cur.id = '__haven_cursor__';
        cur.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.5 3.5L18.5 11.2L11.8 13.1L8.9 19.6L4.5 3.5Z" fill="#18181B" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
        document.documentElement.appendChild(cur);
      }, this.cursorPos)
      .catch(() => {});
  }

  private async animateCursorTo(page: Page, targetX: number, targetY: number, clickRipple = false) {
    await this.ensureCursorOverlay(page);
    const startX = this.cursorPos.x;
    const startY = this.cursorPos.y;
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ease = 1 - Math.pow(1 - t, 3);
      const nx = Math.round(startX + (targetX - startX) * ease);
      const ny = Math.round(startY + (targetY - startY) * ease);
      await page.mouse.move(nx, ny);
      await page
        .evaluate(({ x, y }) => {
          const el = document.getElementById('__haven_cursor__');
          if (el) {
            el.style.left = `${x}px`;
            el.style.top = `${y}px`;
          }
        }, { x: nx, y: ny })
        .catch(() => {});
      if (i === 3 || i === steps) {
        await this.captureFrame('Moving cursor…').catch(() => {});
      }
      await page.waitForTimeout(35);
    }
    this.cursorPos = { x: targetX, y: targetY };

    if (clickRipple) {
      await page
        .evaluate(({ x, y }) => {
          const r = document.createElement('div');
          r.className = '__haven_ripple__';
          r.style.left = `${x}px`;
          r.style.top = `${y}px`;
          document.documentElement.appendChild(r);
          setTimeout(() => r.remove(), 600);
        }, { x: targetX, y: targetY })
        .catch(() => {});
      await this.captureFrame('Clicking…').catch(() => {});
    }
  }

  async clickElementByIndex(index: number, stepLabel?: string): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();
    const locator = page.locator(`[data-haven-idx="${index}"]`).first();
    if ((await locator.count()) === 0) {
      throw new Error(`Element [${index}] is no longer on the page.`);
    }

    await locator
      .evaluate((el) => {
        if (el.tagName === 'A' && el.getAttribute('target') === '_blank') {
          el.removeAttribute('target');
        }
      })
      .catch(() => {});

    await locator.scrollIntoViewIfNeeded().catch(() => {});
    const box = await locator.boundingBox().catch(() => null);
    if (box) {
      await this.animateCursorTo(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), true);
    }

    await locator.click({ timeout: 8000 });
    await page.waitForLoadState('domcontentloaded', { timeout: 7000 }).catch(() => {});
    await page.waitForTimeout(600);
    await this.ensureCursorOverlay(page);
    return this.captureFrame(stepLabel || `Clicked item ${index}`);
  }

  async fillElementByIndex(
    index: number,
    value: string,
    submit = false,
    stepLabel?: string
  ): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();
    const locator = page.locator(`[data-haven-idx="${index}"]`).first();
    if ((await locator.count()) === 0) {
      throw new Error(`Input [${index}] is no longer on the page.`);
    }
    await locator.scrollIntoViewIfNeeded().catch(() => {});
    const box = await locator.boundingBox().catch(() => null);
    if (box) {
      await this.animateCursorTo(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), true);
    }
    await locator.click({ timeout: 8000 });
    await locator.fill('');
    await page.keyboard.type(value, { delay: 24 });
    if (submit) {
      await locator.press('Enter');
      await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(700);
    } else {
      await page.waitForTimeout(250);
    }
    await this.ensureCursorOverlay(page);
    return this.captureFrame(stepLabel || `Typed into field ${index}`);
  }

  async selectElementByIndex(index: number, value: string, stepLabel?: string): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();
    const locator = page.locator(`[data-haven-idx="${index}"]`).first();
    if ((await locator.count()) === 0) {
      throw new Error(`Dropdown [${index}] is no longer on the page.`);
    }
    const tagName = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
    if (tagName === 'select') {
      // Strict, safe dropdown option resolution in ~1ms (skips disabled/blank placeholders, NEVER mismatches
      // account numbers like ···9999 vs ···1122, and refuses ambiguous ties!):
      const matchedVal = await locator.evaluate((el, wanted) => {
        const sel = el as HTMLSelectElement;
        const rawW = String(wanted || '').toLowerCase().trim();
        const normW = rawW.replace(/[^a-z0-9]+/g, ' ').trim();
        if (!normW) return null;

        const wDigits = normW.match(/\d{3,}/g) || [];
        const wTokens = normW.split(' ').filter((t) => t.length >= 2);
        const opts = Array.from(sel.options).filter((o) => {
          if (o.disabled) return false;
          const nt = o.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          const nv = o.value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          return Boolean(nt || nv);
        });

        // 1. Exact value or text match (case-insensitive)
        const exact = opts.find((o) => o.value.toLowerCase() === rawW || o.text.trim().toLowerCase() === rawW);
        if (exact) return exact.value;

        // 2. Exact normalized match (handles punctuation like "Roth IRA ···4321" vs "Roth IRA ...4321")
        const normExact = opts.find((o) => {
          const nt = o.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          const nv = o.value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          return nt === normW || nv === normW;
        });
        if (normExact) return normExact.value;

        // 3. Unique normalized substring match where option contains wanted (e.g. wanted="Roth IRA" -> "Roth IRA ···4321")
        //    (Inlined digit-mask check — zero named helpers inside evaluate() so tsx/esbuild never injects __name!)
        const containsHits = opts.filter((o) => {
          if (wDigits.length > 0) {
            const hay = `${o.text} ${o.value}`.toLowerCase();
            if (!wDigits.every((d) => hay.includes(d))) return false;
          }
          const nt = o.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          const nv = o.value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          return nt.includes(normW) || nv.includes(normW);
        });
        if (containsHits.length === 1) return containsHits[0].value;

        // 4. Token-overlap match (strictly requires ALL digit masks to match AND a strict unique winner!)
        if (wTokens.length > 0) {
          const scored = opts
            .filter((o) => {
              if (!wDigits.length) return true;
              const hay = `${o.text} ${o.value}`.toLowerCase();
              return wDigits.every((d) => hay.includes(d));
            })
            .map((o) => {
              const hayTokens = `${o.text} ${o.value}`
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, ' ')
                .trim()
                .split(' ')
                .filter(Boolean);
              const hits = wTokens.filter((t) => hayTokens.includes(t)).length;
              return { opt: o, hits };
            })
            .filter((x) => x.hits >= Math.ceil(wTokens.length * 0.6))
            .sort((a, b) => b.hits - a.hits);

          if (scored.length === 1 || (scored.length > 1 && scored[0].hits > scored[1].hits)) {
            return scored[0].opt.value;
          }
        }
        return null;
      }, value);
      if (matchedVal !== null) {
        await locator.selectOption(matchedVal, { timeout: 5000 }).catch(async () => {
          await locator.evaluate((el, val) => {
            const sel = el as HTMLSelectElement;
            sel.value = val;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }, matchedVal);
        });
      } else {
        throw new Error(`Could not find an unambiguous option matching "${value}" in dropdown [${index}].`);
      }
    } else {
      await locator.click({ timeout: 5000 });
    }
    await page.waitForTimeout(350);
    return this.captureFrame(stepLabel || `Selected option ${value}`);
  }

  async scrollPage(deltaY: number): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();
    await page.mouse.wheel(0, deltaY);
    await page.waitForTimeout(400);
    return this.captureFrame(deltaY > 0 ? 'Scrolled down' : 'Scrolled up');
  }

  async userClick(xRatio: number, yRatio: number): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();
    const vp = this.getActiveViewport();
    const x = Math.round(Math.max(0, Math.min(1, xRatio)) * vp.width);
    const y = Math.round(Math.max(0, Math.min(1, yRatio)) * vp.height);
    await page.mouse.click(x, y);
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(450);
    return this.captureFrame('Direct tap');
  }

  async userType(text: string): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();
    await page.keyboard.type(text, { delay: 18 });
    await page.waitForTimeout(250);
    return this.captureFrame('Direct typing');
  }

  async userKey(key: string): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    this.touchActivity();
    await page.keyboard.press(key);
    if (key === 'Enter') {
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(450);
    } else {
      await page.waitForTimeout(160);
    }
    return this.captureFrame(`Pressed ${key}`);
  }

  async restoreSiteSession(domainOrUrl: string): Promise<boolean> {
    await this.ensureBooted();
    if (!this.context) return false;
    const saved = this.vault.loadSiteSession(domainOrUrl);
    const savedOrigins = this.vault.loadSiteOrigins(domainOrUrl);
    if (!saved.length && !savedOrigins.length) return false;
    try {
      if (saved.length) {
        await this.context.addCookies(saved);
      }
      if (savedOrigins.length) {
        await this.context
          .addInitScript((originsData: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>) => {
            try {
              const cur = window.location.origin;
              const match = originsData.find((o) => o.origin === cur);
              if (!match) return;
              for (const kv of match.localStorage) {
                try {
                  if (window.localStorage.getItem(kv.name) === null) {
                    window.localStorage.setItem(kv.name, kv.value);
                  }
                } catch {
                  // ignore quota/security errors
                }
              }
            } catch {
              // ignore
            }
          }, savedOrigins)
          .catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  async clearContextCookies(domainOrUrl?: string): Promise<void> {
    if (!this.context) return;
    try {
      if (domainOrUrl) {
        const base = normalizeBaseDomain(domainOrUrl);
        if (base) {
          const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          await this.context.clearCookies({ domain: new RegExp(`(^|\\.)${escaped}$`, 'i') });
          return;
        }
      }
      await this.context.clearCookies();
    } catch {
      // non-fatal
    }
  }

  async persistSiteSession(domainOrUrl: string): Promise<boolean> {
    if (!this.context || !this.page || this.page.isClosed()) return false;
    try {
      const curUrl = this.page.url();
      const parsed = new URL(curUrl);
      const curHost = parsed.hostname.toLowerCase();
      const isChaseDashboard =
        (curHost === 'chase.com' || curHost.endsWith('.chase.com')) &&
        (/\/dashboard/i.test(parsed.pathname) || /#\/dashboard/i.test(parsed.hash));
      // NEVER save pre-login OAuth state or mid-2FA cookies from login/challenge/OTP pages!
      if (
        !isChaseDashboard &&
        (/^(login|logon|signin|auth|verified)\./i.test(parsed.hostname) ||
          /(^|\/)(login|logon|signin|sign-in|challenge-me|challenge|step-up|mfa|2fa|two-factor|verify|verification|otp|passcode)\b/i.test(
            parsed.pathname
          ))
      ) {
        return false;
      }
      const storage = await this.context.storageState();
      const base = normalizeBaseDomain(domainOrUrl);
      if (!base || isSharedMultiTenantDomain(base)) return false;
      const exactOnly = isUnderMultiTenantPlatform(base);
      const matchingCookies = storage.cookies.filter((c) => {
        const cd = c.domain.replace(/^\./, '').toLowerCase();
        return exactOnly ? cd === base : cd === base || cd.endsWith(`.${base}`);
      });
      if (!matchingCookies.length) return false;
      return this.vault.saveSiteSession(
        domainOrUrl,
        storage.cookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite === 'Strict' || c.sameSite === 'None' ? c.sameSite : 'Lax',
        })),
        storage.origins || []
      );
    } catch {
      return false;
    }
  }

  /**
   * Waits for multi-hop OAuth / SPA login redirects (e.g. logon.vanguard.com -> login.vanguard.com)
   * to finish redirecting and hydrating visible login inputs or landing on an authenticated page.
   */
  async waitForLoginPageReady(timeoutMs = 10000): Promise<BrowserFrame> {
    const page = await this.ensureBooted();
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
      try {
        let ready = false;
        for (const f of page.frames()) {
          const frameReady = await f
            .evaluate(() => {
              const url = location.href.toLowerCase();
              const isLoginUrl =
                /^(login|logon|signin|auth|verified)\./i.test(location.hostname) ||
                /(^|\/)(login|logon|signin|sign-in|auth|oauth|authorize)\b/i.test(location.pathname);

              // Pierce open Shadow DOM roots (Vanguard / modern Web Component login forms!)
              const allInputs: HTMLInputElement[] = [];
              const roots: Array<Document | ShadowRoot> = [document];
              while (roots.length > 0) {
                const root = roots.pop()!;
                root.querySelectorAll<HTMLInputElement>('input').forEach((el) => allInputs.push(el));
                root.querySelectorAll('*').forEach((el) => {
                  if (el.shadowRoot) roots.push(el.shadowRoot);
                });
              }

              const hasVisibleInput = allInputs.some((el) => {
                const st = window.getComputedStyle(el);
                const r = el.getBoundingClientRect();
                const meta = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
                if (/search|^q$/i.test(meta)) return false;
                return (
                  st.display !== 'none' &&
                  st.visibility !== 'hidden' &&
                  r.width > 12 &&
                  r.height > 12 &&
                  (el.type === 'password' || el.type === 'text' || el.type === 'email' || el.type === 'tel')
                );
              });

              if (hasVisibleInput) return true;
              const rawBody = (document.body?.innerText || '').trim();
              const bodyLen = rawBody.length;
              const bodyLower = rawBody.toLowerCase();
              const hostLower = location.hostname.toLowerCase();
              if (
                window === window.top &&
                bodyLen < 1800 &&
                (hostLower.includes('edgesuite.net') ||
                  bodyLower.includes('errors.edgesuite.net') ||
                  /(access denied.*you don'?t have permission|you don'?t have permission to access|access denied.*reference #|temporarily unavailable.*reference|403 forbidden)/i.test(
                    bodyLower
                  ))
              ) {
                return true;
              }
              if (window === window.top && !isLoginUrl && bodyLen > 180 && !/redirecting|loading|please wait/i.test(url)) {
                return true;
              }
              return false;
            })
            .catch(() => false);
          if (frameReady) {
            ready = true;
            break;
          }
        }
        if (ready) break;
      } catch {
        // Execution context destroyed mid-OAuth redirect — keep waiting cleanly!
      }
      await page.waitForTimeout(450);
    }

    // Allow bank/OAuth security scripts (e.g. Auth0 / ThreatMetrix) to finish initializing before submitting
    await page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => {});
    await page.waitForTimeout(250);
    return this.captureFrame('Loaded sign-in page', true);
  }

  async inspectAuthState(): Promise<{
    state: 'authenticated' | 'login_form' | 'two_factor' | 'interstitial' | 'captcha' | 'waf_blocked' | 'login_error';
    promptHint?: string;
    twoFactorMode?: 'code' | 'push_or_code';
    url: string;
  }> {
    const page = await this.ensureBooted();

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const url = page.url();
        // NEVER treat about:blank or error pages as authenticated!
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
          return { state: 'login_form', promptHint: 'Session was reset before completing sign-in.', url };
        }
        const evalFrame = (frame: typeof page | ReturnType<Page['frames']>[number]) =>
          frame.evaluate(() => {
            // Collect inputs & visible text across document + open Shadow DOM roots (iterative, zero named helpers for tsx!)
            const inputs: HTMLInputElement[] = [];
            const shadowTextParts: string[] = [];
            const roots: Array<Document | ShadowRoot> = [document];
            while (roots.length > 0) {
              const root = roots.pop()!;
              if (root !== document) {
                const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                let n: Node | null;
                let part = '';
                while ((n = tw.nextNode()) && part.length < 1200) {
                  const tag = n.parentElement?.tagName;
                  if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') continue;
                  const s = (n.textContent || '').replace(/\s+/g, ' ').trim();
                  if (s) part += (part ? ' ' : '') + s;
                }
                if (part) shadowTextParts.push(part);
              }
              root.querySelectorAll<HTMLInputElement>('input').forEach((el) => {
                const st = window.getComputedStyle(el);
                const r = el.getBoundingClientRect();
                if (
                  st.display !== 'none' &&
                  st.visibility !== 'hidden' &&
                  r.width > 8 &&
                  r.height > 8 &&
                  el.type !== 'hidden' &&
                  el.type !== 'checkbox' &&
                  el.type !== 'radio' &&
                  el.type !== 'submit' &&
                  el.type !== 'button'
                ) {
                  inputs.push(el);
                }
              });
              root.querySelectorAll('*').forEach((el) => {
                if (el.shadowRoot) roots.push(el.shadowRoot);
              });
            }

            const lightText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
            const text = (lightText + (shadowTextParts.length ? ' ' + shadowTextParts.join(' ') : '')).trim();
            const lower = text.toLowerCase();
            const host = location.hostname.toLowerCase();
            const path = location.pathname.toLowerCase();
            const titleLower = (document.title || '').toLowerCase();

            const hashLower = (location.hash || '').toLowerCase();
            // Chase authenticated dashboard lives at /web/auth/dashboard#/dashboard/... — never trap Chase as login_form!
            const isDashboardPath =
              /(^|\/)(dashboard|accountsummary|accounts|portfolio|overview|home)\b/i.test(path) ||
              /#\/(dashboard|account|overview|home)/i.test(hashLower);
            const isIntermediateAuthPath = /\/(initiate|callback|redirect|usa\/login)\b/i.test(path);
            const isChallengePath =
              !isDashboardPath &&
              !isIntermediateAuthPath &&
              /(^|\/)(challenge|challenge-me|step-up|mfa|2fa|two-factor|verify|verification|otp|passcode|mobile-approve|security-check)\b/i.test(
                path
              );
            const isLoginUrl =
              !isDashboardPath &&
              (/^(login|logon|signin|auth|verified)\./i.test(host) ||
                /(^|\/)(login|logon|signin|sign-in|auth|oauth|authorize)\b/i.test(path) ||
                isIntermediateAuthPath);

            const hasPassword = inputs.some((el) => el.type === 'password');

            // 1. Detect top-frame edge firewall / datacenter IP hard-blocks FIRST (Akamai errors.edgesuite.net, Cloudflare 403)
            // Strictly scoped to top-level frame without a login password input and short error body so a 403 child analytics iframe
            // or normal signed-in dashboard can NEVER falsely abort a valid login!
            const isWafBlocked =
              window === window.top &&
              !hasPassword &&
              text.length < 1800 &&
              (host.includes('edgesuite.net') ||
                lower.includes('errors.edgesuite.net') ||
                /(access denied.*you don'?t have permission|you don'?t have permission to access|access denied.*reference #|temporarily unavailable.*reference|403 forbidden|error 1020|your ip has been blocked|request blocked by security)/i.test(
                  lower.slice(0, 1400)
                ));
            if (isWafBlocked) {
              return {
                state: 'waf_blocked' as const,
                promptHint: 'This website blocked cloud server access (Access Denied from its firewall).',
              };
            }

            // 1b. Detect human verification / CAPTCHA / anti-bot telemetry wall (never solve or bypass!)
            const hasCaptchaFrame = Boolean(
              document.querySelector(
                'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[title*="captcha" i], .g-recaptcha, .h-captcha, #cf-challenge-running'
              )
            );
            if (
              hasCaptchaFrame ||
              host.includes('cdn-path.com') ||
              lower.includes('collector_submission_success') ||
              /(verify you are human|verifying you'?re not a bot|complete the captcha|security challenge|i'?m not a robot)/i.test(
                lower.slice(0, 1400)
              )
            ) {
              return {
                state: 'captcha' as const,
                promptHint: 'This website is asking for a quick security verification check.',
              };
            }

            const hasSignedInMarkers =
              /\b(sign out|log out|log off|account summary|available balance|current balance|total balance|total value|welcome back|pay bill|transfer money|my accounts|recent transactions)\b/i.test(
                lower.slice(0, 3000)
              );

            // Detect active 2FA challenge copy (strictly excluding 2FA settings/enrollment pages, never suppressing real bank phrasing like "To protect your account, verify it's you"!)
            const isTwoFactorPromoOrSettings =
              /(?:(?:turn on|set up|enable|enroll in|add|manage)\s+(?:your\s+)?(?:two[-\u2010-\u2015 ]factor|2fa|multi[-\u2010-\u2015 ]factor|mfa|2[-\u2010-\u2015 ]step)|security settings|learn more about\s+(?:two[-\u2010-\u2015 ]factor|2fa))/i.test(
                lower.slice(0, 2000)
              );
            const hasActiveChallengeCopy =
              !isTwoFactorPromoOrSettings &&
              /(we need to verify it'?s you|make sure it'?s really you|choose a verification method|choose how you want to authenticate|how would you like to verify|verify with a code|verify with the app|text me a temporary code|temporary code|we sent a (?:code|verification|security|one-time)|we texted|check your phone|enter (?:the )?(?:[468][-\u2010-\u2015 ]digit |security |verification |one-time |temporary )?code|authenticator app code|approve (?:the |this )?(?:push|notification|sign-?in|login)|one-time passcode)/i.test(
                lower.slice(0, 2400)
              );

            const hasCardEntryInputs = inputs.some((el) => {
              const meta = `${el.autocomplete || ''} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
              return /(cc-number|cc-exp|cc-csc|card.?number|expir|\bcvv\b|\bcvc\b|\bcid\b)/i.test(meta);
            });
            const hasCardCheckoutCopy =
              hasCardEntryInputs ||
              /(enter (?:your )?card number|card number[\s\S]{0,120}expir|\bcvv\b|\bcvc\b|\bcid\b|security code on (?:the )?(?:front|back))/i.test(
                lower.slice(0, 2200)
              );

            const hasExplicitOtpInput = inputs.some((el) => {
              const meta = `${el.autocomplete || ''} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
              if (
                /(cvv|cvc|csc|cid|card|cc-|expir|zip|postal|routing|ssn|social|qty|quantity|shares|amount|price|limit|ticker|symbol|search|query|birth|year|month|day|phone)/i.test(
                  meta
                )
              ) {
                return false;
              }
              return (
                el.autocomplete === 'one-time-code' ||
                /(otp|passcode|verification.?code|auth.?code|one.?time|mfa|2fa)/i.test(meta) ||
                (!hasCardCheckoutCopy && hasActiveChallengeCopy && /security.?code/i.test(meta))
              );
            });

            const hasGenericNumericOtpInput =
              hasActiveChallengeCopy &&
              !hasCardCheckoutCopy &&
              inputs.some((el) => {
                const meta = `${el.autocomplete || ''} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
                if (
                  /(cvv|cvc|csc|cid|card|cc-|expir|zip|postal|routing|ssn|social|qty|quantity|shares|amount|price|limit|ticker|symbol|search|query|birth|year|month|day|phone)/i.test(
                    meta
                  )
                ) {
                  return false;
                }
                return el.maxLength >= 4 && el.maxLength <= 8 && (el.inputMode === 'numeric' || el.type === 'tel' || el.type === 'number');
              });

            const multiBoxOtp =
              hasActiveChallengeCopy &&
              !hasCardCheckoutCopy &&
              inputs.filter((el) => el.maxLength === 1 && (el.inputMode === 'numeric' || el.type === 'tel' || el.type === 'text')).length >= 4;

            const hasOtpInput = hasExplicitOtpInput || hasGenericNumericOtpInput;

            // 2. Detect post-login interstitials / upsells FIRST (passkey promo, paperless, trust-device, app promo)
            const isInterstitialUrl = /(passkey-promotion|passkey-enroll|enroll-passkey|paperless|promo|upsell|trust-device|remember-device)/i.test(
              path
            );
            const hasInterstitialCopy =
              /(simplify login with passkeys|create a passkey|set up a passkey|go paperless|stay signed in\?|trust this device|remember this (device|browser)|download (the|our) app)/i.test(
                lower.slice(0, 1800)
              ) && /(maybe later|not now|skip|no thanks|remind me later|yes|continue)/i.test(lower.slice(0, 1800));

            if (!hasPassword && !hasOtpInput && !multiBoxOtp && (isInterstitialUrl || hasInterstitialCopy)) {
              return {
                state: 'interstitial' as const,
                promptHint: text.slice(0, 120),
              };
            }

            // 3. Detect REAL 2FA / security code screens using strong on-screen evidence
            // Never let bare copy override an authenticated dashboard unless an OTP input or active push-approval prompt is present!
            // Distinguish a 2FA method-picker screen (e.g. "Choose how you want to authenticate: Verify with the app / Verify with a code")
            // from an already-sent push approval prompt so Haven automatically picks SMS code entry when a choice is offered!
            const isMethodPicker =
              /(choose how you want to authenticate|choose a verification method|how would you like to verify|select a verification method|verify with a code|text me a temporary code)/i.test(
                lower.slice(0, 2400)
              );
            const looksLikePushApproval =
              !hasOtpInput &&
              !multiBoxOtp &&
              !isMethodPicker &&
              /(approve (?:the |this )?(?:push|notification|sign-?in|login)|check your (?:vanguard|chase|bank|mobile) app|sent a (?:push )?notification|tap approve|mobile-approve|open the .* app to approve)/i.test(
                `${path} ${lower.slice(0, 2000)}`
              );

            if (isIntermediateAuthPath && !hasOtpInput && !multiBoxOtp && !hasActiveChallengeCopy) {
              return { state: 'login_form' as const };
            }

            if (
              !hasPassword &&
              (hasOtpInput ||
                multiBoxOtp ||
                looksLikePushApproval ||
                (hasActiveChallengeCopy && !hasSignedInMarkers) ||
                (isChallengePath && !hasSignedInMarkers))
            ) {
              return {
                state: 'two_factor' as const,
                twoFactorMode: looksLikePushApproval ? ('push_or_code' as const) : ('code' as const),
                promptHint: text.slice(0, 1200),
              };
            }

            // 4. Detect explicit login error message while still on a login form
            const hasLoginError =
              /(invalid (username|email|password|credentials|user id)|incorrect (username|email|password)|your username is invalid|your password is invalid|unable to (sign|log) you in|didn'?t recognize|don'?t recognize|we couldn'?t verify|check your (username|password)|login failed|something went wrong.*try again)/i.test(
                lower.slice(0, 2000)
              );

            const hasUsernameLike = inputs.some((el) => {
              const meta = `${el.type || ''} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.autocomplete || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
              if (/search|^q$/i.test(meta)) return false;
              return /(user|email|login|account|member|uid|^oid$)/i.test(meta) || el.type === 'email';
            });

            if (hasLoginError && (hasPassword || hasUsernameLike || isLoginUrl)) {
              return {
                state: 'login_error' as const,
                promptHint: 'The site didn’t accept that username or password.',
              };
            }

            const looksLikePublicMarketingHome =
              window === window.top &&
              (path === '/' || path === '' || /^\/(en|us|en-us)\/?$/i.test(path)) &&
              !hasSignedInMarkers &&
              /\b(sign in|log in|log on|open an account|enroll|credit cards|checking|savings|mortgages)\b/i.test(
                lower.slice(0, 2200)
              );

            const looksLikeAuthShell =
              hasPassword ||
              hasUsernameLike ||
              isLoginUrl ||
              looksLikePublicMarketingHome ||
              (/(log on|log in|sign in)/i.test(titleLower) && text.length < 220);
            if (looksLikeAuthShell) {
              return { state: 'login_form' as const };
            }

            return { state: 'authenticated' as const };
          });

        // Trust ONLY main frame + same-site HTTPS child frames + exact dedicated IdP auth hosts (blocks data:/blob:/ad/payment/multi-tenant SaaS iframe spoofing!)
        const topBase = (() => {
          try {
            return normalizeBaseDomain(new URL(url).hostname.toLowerCase());
          } catch {
            return '';
          }
        })();
        const exactTrustedIdpHosts = new Set([
          'accounts.google.com',
          'appleid.apple.com',
          'idmsa.apple.com',
          'login.microsoftonline.com',
          'login.live.com',
          'api.id.me',
        ]);
        const isTrustedFrame = (f: ReturnType<Page['frames']>[number]): boolean => {
          if (f === page.mainFrame()) return true;
          try {
            const fu = new URL(f.url());
            if (fu.protocol !== 'https:') return false;
            const fh = fu.hostname.toLowerCase();
            const fb = normalizeBaseDomain(fh);
            if (!fb || isSharedMultiTenantDomain(fb)) return false;
            return fb === topBase || exactTrustedIdpHosts.has(fh) || fh.endsWith('.duosecurity.com');
          } catch {
            return false;
          }
        };

        const frameResults: Array<{
          state: 'authenticated' | 'login_form' | 'two_factor' | 'interstitial' | 'captcha' | 'waf_blocked' | 'login_error';
          promptHint?: string;
          twoFactorMode?: 'code' | 'push_or_code';
        }> = [];
        for (const f of page.frames()) {
          if (!isTrustedFrame(f)) continue;
          const r = await evalFrame(f).catch(() => null);
          if (r) frameResults.push(r);
        }
        // Priority order across main + child iframes (catches Chase/Schwab iframe login boxes & Akamai edge blocks!)
        const priority: Array<'waf_blocked' | 'captcha' | 'login_error' | 'two_factor' | 'interstitial' | 'login_form'> = [
          'waf_blocked',
          'captcha',
          'login_error',
          'two_factor',
          'interstitial',
          'login_form',
        ];
        for (const st of priority) {
          const hit = frameResults.find((r) => r.state === st);
          if (hit) {
            if (hit.state === 'two_factor') {
              const mode = hit.twoFactorMode || 'code';
              return {
                ...hit,
                twoFactorMode: mode,
                promptHint: formatCleanTwoFactorHint(hit.promptHint || '', mode),
                url,
              };
            }
            return { ...hit, url };
          }
        }
        return { state: 'authenticated' as const, url };
      } catch {
        // Retry cleanly if a redirect destroyed execution context mid-evaluation
        await page.waitForTimeout(700);
      }
    }

    return { state: 'login_form', url: page.url() };
  }

  /**
   * Automatically dismisses benign post-login interstitials (passkey promotions, "Maybe later",
   * "Not now", "Go paperless", "Stay signed in?") across any real website — up to 3 sequential hops.
   */
  async dismissPostLoginInterstitials(
    expectedBaseDomain?: string
  ): Promise<Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>> {
    const page = await this.ensureBooted();
    let state = await this.inspectAuthState();

    for (let hop = 0; hop < 3 && state.state === 'interstitial'; hop++) {
      if (expectedBaseDomain && !isAllowedAuthHost(page.url(), expectedBaseDomain)) {
        break;
      }
      const trustedFrames = this.getTrustedAuthFrames(page).filter(
        (f) => f === page.mainFrame() || !expectedBaseDomain || isAllowedAuthHost(f.url(), expectedBaseDomain)
      );
      const bodyParts: string[] = [];
      for (const f of trustedFrames) {
        const txt = await f
          .evaluate(() => (document.body?.innerText || '').toLowerCase().slice(0, 1500))
          .catch(() => '');
        if (txt) bodyParts.push(txt);
      }
      const lowerBody = bodyParts.join('\n').slice(0, 2500);

      const isTrustDevicePrompt = /(trust this (device|browser)|remember this (device|browser)|stay signed in)/i.test(
        lowerBody
      );

      const selectors = isTrustDevicePrompt
        ? [
            'button:has-text("Yes")',
            'button:has-text("Trust")',
            'button:has-text("Remember")',
            'button:has-text("Continue")',
          ]
        : [
            'button:has-text("Maybe later")',
            'a:has-text("Maybe later")',
            'button:has-text("Not now")',
            'a:has-text("Not now")',
            'button:has-text("Skip for now")',
            'button:has-text("Skip")',
            'a:has-text("Skip")',
            'button:has-text("Remind me later")',
            'button:has-text("No thanks")',
            'button:has-text("Continue without")',
          ];

      let clicked = false;
      for (const sel of selectors) {
        for (const f of trustedFrames) {
          const btn = f.locator(sel).first();
          if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
            if (expectedBaseDomain && !isAllowedAuthHost(page.url(), expectedBaseDomain)) {
              break;
            }
            const box = await btn.boundingBox().catch(() => null);
            if (box) {
              await this.animateCursorTo(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), true);
            }
            await btn.click({ timeout: 5000 }).catch(() => {});
            clicked = true;
            break;
          }
        }
        if (clicked) break;
      }

      if (!clicked) break;
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(2500);
      state = await this.inspectAuthState();
    }

    return state;
  }

  /**
   * Direct, domain-pinned vault login: injects credentials straight into the page's login inputs
   * without EVER revealing username/password plaintext to the AI model!
   * Supports both single-step (username + password together) and two-step (username -> Next -> password) forms.
   */
  async performDirectVaultLogin(params: {
    username: string;
    password: string;
    expectedBaseDomain: string;
    siteName: string;
    strictPinning: boolean;
  }): Promise<{
    ok: boolean;
    error?: string;
    authState: Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>;
    frame: BrowserFrame;
  }> {
    const page = await this.ensureBooted();
    this.touchActivity();

    // Strict domain pinning verification BEFORE typing a single character!
    const currentUrl = page.url();
    let currentHost = '';
    try {
      currentHost = new URL(currentUrl).hostname.toLowerCase();
    } catch {
      currentHost = '';
    }
    const base = normalizeBaseDomain(params.expectedBaseDomain);
    const exactMultiTenant = isUnderMultiTenantPlatform(base);
    const matchesPinnedHost = (rawHost: string): boolean => {
      const host = rawHost.replace(/^\[|\]$/g, '');
      if (!host || !base || isSharedMultiTenantDomain(base)) return false;
      if (exactMultiTenant) return host === base;
      return host === base || host.endsWith(`.${base}`) || normalizeBaseDomain(host) === base;
    };
    if (params.strictPinning && !matchesPinnedHost(currentHost)) {
      const frame = await this.captureFrame('Blocked untrusted domain', true);
      return {
        ok: false,
        error: `Blocked sign-in because page moved to "${currentHost || 'unknown'}" instead of ${base}.`,
        authState: { state: 'login_form', url: currentUrl },
        frame,
      };
    }

    // Strict frame pinning for credential injection: ONLY main frame + same-site HTTPS child iframes
    // (supports bank login boxes like Chase's #logonbox iframe while BLOCKING third-party/ad/attacker iframes!).
    const isPinnedCredentialFrame = (f: ReturnType<Page['frames']>[number]): boolean => {
      try {
        const fu = new URL(f.url());
        if (fu.protocol !== 'https:' && fu.protocol !== 'http:') return false;
        const fh = fu.hostname.toLowerCase();
        if (f === page.mainFrame()) {
          return !params.strictPinning || matchesPinnedHost(fh);
        }
        // Child iframes must ALWAYS be HTTPS and strictly same base domain!
        if (fu.protocol !== 'https:') return false;
        if (params.strictPinning) {
          return matchesPinnedHost(fh);
        }
        const topHost = new URL(page.url()).hostname.toLowerCase();
        return normalizeBaseDomain(fh) === normalizeBaseDomain(topHost);
      } catch {
        return false;
      }
    };
    const getAuthFrames = () =>
      this.getTrustedAuthFrames(page).filter((f) => isPinnedCredentialFrame(f));

    const findAndFillUsername = async (): Promise<boolean> => {
      const selectors = [
        'input[autocomplete*="username" i]',
        'input#usernameInputField',
        'input#userId-input-field-input',
        'input#oid',
        'input#dom-username-input',
        'input#loginIdInput',
        'input#j_username',
        'input#USER',
        'input#username',
        'input[id*="onlineId" i]',
        'input[type="email"]',
        'input[name*="user" i]',
        'input[id*="user" i]',
        'input[name*="login" i]',
        'input[id*="login" i]',
        'input[name*="email" i]',
        'input[id*="email" i]',
        'input[placeholder*="user" i]',
        'input[placeholder*="email" i]',
        'input[type="text"]:not([name="q"]):not([placeholder*="Search" i]):not([aria-label*="Search" i])',
      ];
      for (const frame of getAuthFrames()) {
        for (const sel of selectors) {
          const loc = frame.locator(sel).first();
          if (await loc.isVisible({ timeout: 350 }).catch(() => false)) {
            if (!isPinnedCredentialFrame(frame)) continue;
            const box = await loc.boundingBox().catch(() => null);
            if (box) {
              await this.animateCursorTo(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), true);
            }
            if (!isPinnedCredentialFrame(frame)) return false;
            await loc.click({ timeout: 4000 }).catch(() => {});
            await loc.fill('');
            await loc.pressSequentially(params.username, { delay: 20 });
            const curVal = await loc.inputValue().catch(() => '');
            if (curVal !== params.username) {
              await loc.fill(params.username).catch(() => {});
            }
            return true;
          }
        }
      }
      return false;
    };

    const findAndFillPassword = async (): Promise<boolean> => {
      for (const frame of getAuthFrames()) {
        const loc = frame.locator('input[type="password"]').first();
        if (await loc.isVisible({ timeout: 500 }).catch(() => false)) {
          if (!isPinnedCredentialFrame(frame)) continue;
          const box = await loc.boundingBox().catch(() => null);
          if (box) {
            await this.animateCursorTo(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), true);
          }
          if (!isPinnedCredentialFrame(frame)) return false;
          await loc.click({ timeout: 4000 }).catch(() => {});
          await loc.fill('');
          await loc.pressSequentially(params.password, { delay: 20 });
          const curVal = await loc.inputValue().catch(() => '');
          if (curVal !== params.password) {
            await loc.fill(params.password).catch(() => {});
          }
          return true;
        }
      }
      return false;
    };

    const tickRememberMeIfPresent = async (): Promise<void> => {
      for (const frame of getAuthFrames()) {
        for (const sel of [
          'input[type="checkbox"]#rememberMe',
          'input[type="checkbox"][name*="remember" i]',
          'input[type="checkbox"][id*="remember" i]',
          'label:has-text("Remember Me") input[type="checkbox"]',
        ]) {
          const cb = frame.locator(sel).first();
          if (await cb.isVisible({ timeout: 200 }).catch(() => false)) {
            if (!isPinnedCredentialFrame(frame)) continue;
            await cb.check().catch(() => {});
            return;
          }
        }
      }
    };

    const clickSubmitButton = async (): Promise<boolean> => {
      const btnSelectors = [
        'button[type="submit"]',
        'input[type="submit"]',
        'button:has-text("Sign in")',
        'button:has-text("Sign In")',
        'button:has-text("Sign on")',
        'button:has-text("Sign On")',
        'button:has-text("Log in")',
        'button:has-text("Log In")',
        'button:has-text("Log on")',
        'button:has-text("Continue")',
        'button:has-text("Next")',
      ];
      const frames = getAuthFrames();
      if (frames.length === 0) return false;
      for (const frame of frames) {
        for (const sel of btnSelectors) {
          const btn = frame.locator(sel).first();
          if (await btn.isVisible({ timeout: 350 }).catch(() => false)) {
            if (!isPinnedCredentialFrame(frame)) continue;
            const box = await btn.boundingBox().catch(() => null);
            if (box) {
              await this.animateCursorTo(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), true);
            }
            if (!isPinnedCredentialFrame(frame)) return false;
            await btn.click({ timeout: 6000 }).catch(() => {});
            return true;
          }
        }
      }
      if (!isPinnedCredentialFrame(page.mainFrame())) return false;
      await page.keyboard.press('Enter').catch(() => {});
      return true;
    };

    const filledUser = await findAndFillUsername();
    let filledPass = await findAndFillPassword();
    if (filledUser && filledPass) {
      await tickRememberMeIfPresent();
    }

    // Two-step login support (e.g. Chase / Google / Amazon): submit username first, then wait for password screen!
    if (filledUser && !filledPass) {
      await clickSubmitButton();
      await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(1600);
      if (params.strictPinning && !isPinnedCredentialFrame(page.mainFrame())) {
        const blockedFrame = await this.captureFrame(`Stopped off-domain redirect from ${params.siteName}`, true);
        return {
          ok: false,
          error: `I stopped signing into ${params.siteName} because the page redirected to an unexpected domain instead of ${params.expectedBaseDomain}.`,
          authState: { state: 'login_form', url: page.url() },
          frame: blockedFrame,
        };
      }
      filledPass = await findAndFillPassword();
    }

    if (!filledUser && !filledPass) {
      let authState = await this.inspectAuthState();
      if (
        params.strictPinning &&
        params.expectedBaseDomain &&
        authState.url &&
        !isAllowedAuthHost(authState.url, params.expectedBaseDomain)
      ) {
        const blockedFrame = await this.captureFrame(`Stopped off-domain redirect from ${params.siteName}`, true);
        return {
          ok: false,
          error: `I stopped signing into ${params.siteName} because the page redirected to an unexpected domain instead of ${params.expectedBaseDomain}.`,
          authState,
          frame: blockedFrame,
        };
      }
      if (authState.state === 'two_factor' && authState.twoFactorMode !== 'push_or_code') {
        authState = await this.walkTwoFactorMethodPickerIfNeeded(authState, params.expectedBaseDomain);
      }
      const frame = await this.captureFrame(`Checked ${params.siteName}`, true);
      return {
        ok:
          authState.state === 'authenticated' ||
          authState.state === 'two_factor' ||
          authState.state === 'interstitial',
        error:
          authState.state === 'authenticated' ||
          authState.state === 'two_factor' ||
          authState.state === 'interstitial' ||
          authState.state === 'waf_blocked' ||
          authState.state === 'captcha'
            ? undefined
            : `Couldn’t locate login fields on ${params.siteName}.`,
        authState,
        frame,
      };
    }

    const beforeSubmitUrl = page.url();
    await clickSubmitButton();

    // Wait up to 22s for post-login transition AND spinner hydration (e.g. Vanguard's
    // /security/challenge-me/initiate -> /mobile-approve multi-step redirect + spinner);
    // exits immediately as soon as auth state leaves login_form.
    const settleDeadline = Date.now() + 22000;
    let authState = await this.inspectAuthState();
    while (Date.now() < settleDeadline) {
      await page.waitForTimeout(950);
      await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
      const curUrl = page.url();
      let bodyLen = 0;
      for (const f of this.getTrustedAuthFrames(page)) {
        const flen = await f
          .evaluate(() => {
            let total = (document.body?.innerText || '').trim().length;
            const roots: Array<Document | ShadowRoot> = [document];
            while (roots.length > 0 && total < 400) {
              const root = roots.pop()!;
              if (root !== document) {
                const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                let n: Node | null;
                while ((n = tw.nextNode()) && total < 400) {
                  const tag = n.parentElement?.tagName;
                  if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') continue;
                  total += (n.textContent || '').trim().length;
                }
              }
              root.querySelectorAll('*').forEach((el) => {
                if (el.shadowRoot) roots.push(el.shadowRoot);
              });
            }
            return total;
          })
          .catch(() => 0);
        bodyLen += flen;
        if (bodyLen >= 400) break;
      }

      authState = await this.inspectAuthState();
      // Keep waiting while an intermediate OAuth/challenge initiate spinner is still loading AND auth hasn't reached a terminal/2FA state!
      const isIntermediateUrl = /\/initiate\b|\/callback\b|\/redirect\b|\/usa\/login\b/i.test(curUrl);
      const stillLoadingSpinner =
        bodyLen < 120 ||
        (isIntermediateUrl &&
          authState.state !== 'two_factor' &&
          authState.state !== 'login_error' &&
          authState.state !== 'waf_blocked' &&
          authState.state !== 'captcha');
      if (stillLoadingSpinner && Date.now() < settleDeadline - 1500) {
        continue;
      }

      if (authState.state !== 'login_form' || (!isIntermediateUrl && curUrl !== beforeSubmitUrl && bodyLen >= 180)) {
        await page.waitForTimeout(900);
        authState = await this.inspectAuthState();
        break;
      }
    }

    // Strict domain pinning BEFORE touching any post-login 2FA method picker or interstitial button!
    if (
      params.strictPinning &&
      params.expectedBaseDomain &&
      authState.url &&
      !isAllowedAuthHost(authState.url, params.expectedBaseDomain)
    ) {
      const blockedFrame = await this.captureFrame(`Stopped off-domain redirect from ${params.siteName}`, true);
      return {
        ok: false,
        error: `I stopped signing into ${params.siteName} because the page redirected to an unexpected domain instead of ${params.expectedBaseDomain}.`,
        authState,
        frame: blockedFrame,
      };
    }

    // If the site landed on a 2FA method-picker screen (e.g. Vanguard's "Verify with a code ->"
    // or Capital One's "Text me a temporary code" -> "Send me the code"), walk up to 3 hops to trigger
    // the SMS code box automatically — NEVER clobber an active mobile-push approval screen!
    if (authState.state === 'two_factor' && authState.twoFactorMode !== 'push_or_code') {
      authState = await this.walkTwoFactorMethodPickerIfNeeded(authState, params.expectedBaseDomain);
    }

    // Automatically dismiss any post-login upsell / passkey / trust-device interstitials!
    if (authState.state === 'interstitial') {
      authState = await this.dismissPostLoginInterstitials(params.expectedBaseDomain);
    }

    const frame = await this.captureFrame(`Signing into ${params.siteName}`, true);
    return {
      ok: authState.state === 'authenticated' || authState.state === 'two_factor',
      authState,
      frame,
    };
  }

  /**
   * Walks up to 3 hops on a 2FA method-picker screen (e.g. Vanguard's "Verify with a code ->"
   * or Capital One's "Text me a temporary code" -> "Send me the code") to trigger the SMS OTP box.
   * Never clobbers an active push-approval screen or clicks after leaving `two_factor`.
   */
  async walkTwoFactorMethodPickerIfNeeded(
    initialState?: Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>,
    expectedBaseDomain?: string
  ): Promise<Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>> {
    const page = await this.ensureBooted();
    let authState = initialState || (await this.inspectAuthState());
    if (authState.state !== 'two_factor' || authState.twoFactorMode === 'push_or_code') {
      return authState;
    }
    const codeInputSel =
      'input[autocomplete="one-time-code"], input[inputmode="numeric"], input[maxlength="1"], input[name*="otp" i], input[id*="otp" i], input[name*="code" i], input[id*="code" i], input[type="tel"]';
    for (let hop = 0; hop < 3; hop++) {
      if (authState.state !== 'two_factor' || authState.twoFactorMode === 'push_or_code') break;
      if (expectedBaseDomain && !isAllowedAuthHost(page.url(), expectedBaseDomain)) break;
      const frames = this.getTrustedAuthFrames(page).filter(
        (f) => f === page.mainFrame() || !expectedBaseDomain || isAllowedAuthHost(f.url(), expectedBaseDomain)
      );
      let hasVisibleCodeInput = false;
      for (const f of frames) {
        if ((await f.locator(`${codeInputSel} >> visible=true`).count().catch(() => 0)) > 0) {
          hasVisibleCodeInput = true;
          break;
        }
      }
      if (hasVisibleCodeInput) break;

      let clickedMethod = false;
      for (const sendSel of [
        'button:has-text("Text me a temporary code")',
        'a:has-text("Text me a temporary code")',
        '[role="button"]:has-text("Text me a temporary code")',
        'text="Text me a temporary code"',
        'a:has-text("Verify with a code")',
        'button:has-text("Verify with a code")',
        '[role="button"]:has-text("Verify with a code")',
        'text="Verify with a code"',
        'text=Verify with a code',
        'button:has-text("Send me the code")',
        'button:has-text("Send code")',
        'button:has-text("Send security code")',
        'button:has-text("Send text")',
        'button:has-text("Text me")',
        'label:has-text("Text message")',
        'button:has-text("Text message")',
        'button:text-is("Text")',
        '[role="button"]:text-is("Text")',
        'a:text-is("Text")',
        'text="Text"',
        'button:has-text("SMS")',
        'button:has-text("Get code")',
        'button:has-text("Continue")',
      ]) {
        for (const f of frames) {
          const btn = f.locator(`${sendSel} >> visible=true`).first();
          if (await btn.isVisible({ timeout: 250 }).catch(() => false)) {
            if (expectedBaseDomain && !isAllowedAuthHost(page.url(), expectedBaseDomain)) break;
            await btn.click({ timeout: 5000 }).catch(() => {});
            await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(2200);
            authState = await this.inspectAuthState();
            clickedMethod = true;
            break;
          }
        }
        if (clickedMethod) break;
      }
      if (!clickedMethod || authState.state !== 'two_factor') break;
    }
    return authState;
  }

  private assertLiveTwoFactorDomain(page: Page, expectedBaseDomain?: string, expectedChallengeHost?: string): void {
    const liveUrl = page.url();
    if (!liveUrl.startsWith('http://') && !liveUrl.startsWith('https://')) {
      throw new Error('The verification page closed before the code could be entered.');
    }
    if (!expectedBaseDomain && !expectedChallengeHost) return;
    let liveHost = '';
    try {
      liveHost = new URL(liveUrl).hostname.toLowerCase();
    } catch {
      liveHost = '';
    }
    const base = expectedBaseDomain ? normalizeBaseDomain(expectedBaseDomain.toLowerCase()) : '';
    const liveBase = normalizeBaseDomain(liveHost);
    const exactPinned = expectedChallengeHost ? expectedChallengeHost.trim().toLowerCase() : '';
    const matchesBase = Boolean(base && liveBase === base);
    const matchesPinnedHost = Boolean(exactPinned && liveHost === exactPinned);
    if (!matchesBase && !matchesPinnedHost) {
      throw new Error(
        `Blocked security verification because the browser moved to "${liveHost || 'another site'}" instead of ${base || exactPinned}.`
      );
    }
  }

  private getTrustedAuthFrames(page: Page): Array<ReturnType<Page['frames']>[number]> {
    let topBase = '';
    try {
      topBase = normalizeBaseDomain(new URL(page.url()).hostname.toLowerCase());
    } catch {
      topBase = '';
    }
    const exactTrustedIdpHosts = new Set([
      'accounts.google.com',
      'appleid.apple.com',
      'idmsa.apple.com',
      'login.microsoftonline.com',
      'login.live.com',
      'api.id.me',
    ]);
    const main = page.mainFrame();
    const others = page.frames().filter((f) => {
      if (f === main) return false;
      try {
        const fu = new URL(f.url());
        if (fu.protocol !== 'https:') return false;
        const fh = fu.hostname.toLowerCase();
        const fb = normalizeBaseDomain(fh);
        return Boolean(fb && (fb === topBase || exactTrustedIdpHosts.has(fh) || fh.endsWith('.duosecurity.com')));
      } catch {
        return false;
      }
    });
    return [main, ...others];
  }

  async submitTwoFactorCode(
    code: string,
    trustDevice = true,
    expectedBaseDomain?: string,
    expectedChallengeHost?: string
  ): Promise<{
    authState: Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>;
    frame: BrowserFrame;
    filled?: boolean;
  }> {
    const page = await this.ensureBooted();
    this.touchActivity();
    this.assertLiveTwoFactorDomain(page, expectedBaseDomain, expectedChallengeHost);

    const cleanCode = String(code || '').trim().slice(0, 32);
    if (!cleanCode) {
      throw new Error('Security code cannot be empty.');
    }
    const compactCode = cleanCode.replace(/[\s-]+/g, '');
    const beforeUrl = page.url();
    const highStakesBtnRe =
      /\b(place\s+(?:my\s+)?(?:order|trade)|submit\s+(?:my\s+)?(?:order|payment|transfer|trade)|confirm\s+(?:and\s+)?(?:pay|order|purchase|transfer|trade|booking)|make\s+(?:a\s+)?payment|transfer\s+now|buy\s+now|sell\s+now|send\s+(?:money|payment|wire)|pay\s+now|pay\s+\$|complete\s+(?:purchase|payment|order)|authorize\s+payment|delete\s+account)\b/i;

    const findVisibleOtpInput = async (): Promise<{
      frame: ReturnType<Page['frames']>[number];
      mode: 'segmented' | 'single';
      locator: ReturnType<Page['locator']>;
      boxCount?: number;
    } | null> => {
      const frames = this.getTrustedAuthFrames(page);
      // 1. Segmented single-digit boxes (4-8 inputs)
      for (const frame of frames) {
        const singleBoxes = frame.locator('input[maxlength="1"] >> visible=true');
        const boxCount = await singleBoxes.count().catch(() => 0);
        if (boxCount >= 4 && boxCount <= 8) {
          return { frame, mode: 'segmented', locator: singleBoxes, boxCount };
        }
      }
      // 2. Inverted selector-outer / frame-inner search so specific OTP fields in an iframe ALWAYS win over generic inputs in mainFrame!
      const specificSelectors = [
        'input[autocomplete="one-time-code"]',
        'input[name*="otp" i]',
        'input[id*="otp" i]',
        'input[aria-label*="otp" i]',
        'input[name*="passcode" i]',
        'input[id*="passcode" i]',
        'input[name*="verification" i]',
        'input[id*="verification" i]',
        'input[name*="code" i]:not([name*="zip" i]):not([name*="postal" i]):not([name*="cvv" i]):not([name*="cvc" i]):not([name*="card" i])',
        'input[id*="code" i]:not([id*="zip" i]):not([id*="postal" i]):not([id*="cvv" i]):not([id*="cvc" i]):not([id*="card" i])',
        'input[inputmode="numeric"]:not([name*="zip" i]):not([name*="card" i]):not([name*="cvv" i]):not([name*="qty" i]):not([name*="amount" i])',
        'input[type="tel"]:not([name*="phone" i]):not([id*="phone" i])',
        'input[type="text"]:not([name="q"]):not([type="search"]):not([placeholder*="Search" i]):not([aria-label*="Search" i]):not([name*="search" i]):not([id*="search" i]):not([name*="zip" i]):not([name*="cvv" i]):not([name*="card" i])',
      ];
      for (const sel of specificSelectors) {
        for (const frame of frames) {
          const loc = frame.locator(`${sel} >> visible=true`).first();
          if (await loc.isVisible({ timeout: 220 }).catch(() => false)) {
            return { frame, mode: 'single', locator: loc };
          }
        }
      }
      return null;
    };

    let target = await findVisibleOtpInput();

    // If user toggled "Or enter a security code instead" on a push-approval screen, switch the site to code-entry first!
    if (!target) {
      for (const switchSel of [
        'a:has-text("Verify with a code")',
        'button:has-text("Verify with a code")',
        '[role="button"]:has-text("Verify with a code")',
        'button:has-text("Use a code")',
        'a:has-text("Use a code")',
        'button:has-text("Enter a code")',
        'a:has-text("Enter a code")',
        'button:has-text("Text me a temporary code")',
        'a:has-text("Text me a temporary code")',
      ]) {
        let switched = false;
        for (const frame of this.getTrustedAuthFrames(page)) {
          const btn = frame.locator(`${switchSel} >> visible=true`).first();
          if (await btn.isVisible({ timeout: 220 }).catch(() => false)) {
            await btn.click({ timeout: 4000 }).catch(() => {});
            await page.waitForLoadState('domcontentloaded', { timeout: 4000 }).catch(() => {});
            await page.waitForTimeout(1600);
            switched = true;
            break;
          }
        }
        if (switched) break;
      }
      this.assertLiveTwoFactorDomain(page, expectedBaseDomain, expectedChallengeHost);
      target = await findVisibleOtpInput();
    }

    // Fail safely without clicking any unrelated button if no OTP input exists on the page!
    if (!target) {
      const authState = await this.inspectAuthState();
      const frame = await this.captureFrame('Security code box not found', true);
      return { authState, frame, filled: false };
    }

    const otpFrame = target.frame;
    let firstBoxLoc = target.locator;

    if (target.mode === 'segmented' && target.boxCount) {
      firstBoxLoc = target.locator.nth(0);
      for (let i = 0; i < Math.min(target.boxCount, compactCode.length); i++) {
        const box = target.locator.nth(i);
        await box.evaluate((el) => el.setAttribute('data-sensitive', 'true')).catch(() => {});
        await box.click({ timeout: 2000 }).catch(() => {});
        await box.fill(compactCode[i]).catch(() => {});
      }
    } else {
      await target.locator.evaluate((el) => el.setAttribute('data-sensitive', 'true')).catch(() => {});
      await target.locator.click({ timeout: 3000 }).catch(() => {});
      await target.locator.fill('').catch(() => {});
      await page.keyboard.type(cleanCode, { delay: 18 });
      const curVal = await target.locator.inputValue().catch(() => '');
      if (curVal.replace(/[\s-]/g, '') !== compactCode) {
        await target.locator.fill(cleanCode).catch(() => {});
      }
    }

    // Brief pause for banks/modals that auto-submit immediately upon receiving the final digit!
    await page.waitForTimeout(380);

    const urlChangedAlready = page.url() !== beforeUrl;
    const otpStillVisible = !urlChangedAlready && (await firstBoxLoc.isVisible({ timeout: 250 }).catch(() => false));

    if (otpStillVisible) {
      if (trustDevice) {
        const trustSelectors = [
          'input[type="checkbox"][name*="remember" i]',
          'input[type="checkbox"][id*="remember" i]',
          'input[type="checkbox"][name*="trust" i]',
          'input[type="checkbox"][id*="trust" i]',
        ];
        for (const sel of trustSelectors) {
          const cb = otpFrame.locator(`${sel} >> visible=true`).first();
          if (await cb.isVisible({ timeout: 220 }).catch(() => false)) {
            await cb.check().catch(() => {});
            break;
          }
        }
      }

      // Scope submit strictly to the OTP input's enclosing <form> or modal dialog before falling back to otpFrame — NEVER click a financial order/transfer button!
      const scopedForm = firstBoxLoc.locator('xpath=ancestor::form[1]');
      const hasScopedForm = (await scopedForm.count().catch(() => 0)) > 0;
      const scopedDialog = !hasScopedForm
        ? firstBoxLoc.locator('xpath=ancestor::*[@role="dialog" or @aria-modal="true"][1]')
        : null;
      const hasScopedDialog = scopedDialog ? (await scopedDialog.count().catch(() => 0)) > 0 : false;
      const submitRoot = hasScopedForm ? scopedForm.first() : hasScopedDialog && scopedDialog ? scopedDialog.first() : otpFrame;

      const submitSelectors = [
        'button[type="submit"]',
        'input[type="submit"]',
        'button:has-text("Verify")',
        'button:has-text("Continue")',
        'button:has-text("Submit")',
        'button:has-text("Confirm")',
        'button:has-text("Next")',
        'button:has-text("Log in")',
        'button:has-text("Sign in")',
      ];
      let clicked = false;
      for (const sel of submitSelectors) {
        const btn = submitRoot.locator(`${sel} >> visible=true`).first();
        if (await btn.isVisible({ timeout: 250 }).catch(() => false)) {
          const btnLabel = await btn
            .evaluate((el) => `${(el as HTMLElement).innerText || ''} ${el.getAttribute('aria-label') || ''} ${(el as HTMLInputElement).value || ''}`)
            .catch(() => '');
          if (highStakesBtnRe.test(btnLabel)) {
            continue;
          }
          await btn.click({ timeout: 5000 }).catch(() => {});
          clicked = true;
          break;
        }
      }
      if (!clicked && (await firstBoxLoc.isVisible({ timeout: 200 }).catch(() => false))) {
        await firstBoxLoc.press('Enter').catch(() => {});
      }
    }

    await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    // Wait up to 20s for post-2FA redirect & hydration; break IMMEDIATELY on errors/blocks or ready content (works for banks AND non-banks!)
    const afterDeadline = Date.now() + 20000;
    let authState = await this.inspectAuthState();
    let interstitialDismissals = 0;
    let authenticatedTicks = 0;
    while (Date.now() < afterDeadline) {
      if (authState.state === 'login_error' || authState.state === 'waf_blocked' || authState.state === 'captcha' || authState.state === 'login_form') {
        break;
      }
      if (authState.state === 'interstitial' && interstitialDismissals < 3) {
        interstitialDismissals += 1;
        authState = await this.dismissPostLoginInterstitials(expectedBaseDomain);
        await page.waitForTimeout(800);
        continue;
      }
      if (authState.state === 'authenticated') {
        authenticatedTicks += 1;
        const dashReady = await page
          .evaluate(() => {
            const parts: string[] = [];
            const roots: Array<Document | ShadowRoot> = [document];
            while (roots.length > 0) {
              const r = roots.pop()!;
              const t = (r instanceof Document ? r.body?.innerText : r.textContent) || '';
              if (t) parts.push(t);
              r.querySelectorAll('*').forEach((el) => {
                if (el.shadowRoot) roots.push(el.shadowRoot);
              });
            }
            const combined = parts.join(' ').replace(/\s+/g, ' ').trim();
            return {
              len: combined.length,
              hasFinancial: /\$[\d,]+/.test(combined) || /total assets|balance|holdings|accounts|welcome|secure/i.test(combined),
            };
          })
          .catch(() => ({ len: 0, hasFinancial: false }));
        if ((dashReady.len > 180 && dashReady.hasFinancial) || (dashReady.len > 220 && authenticatedTicks >= 2)) {
          await page.waitForTimeout(900);
          break;
        }
      }
      await page.waitForTimeout(1000);
      await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
      authState = await this.inspectAuthState();
    }
    const frame = await this.captureFrame('Submitted security code', true);
    return { authState, frame, filled: true };
  }

  /**
   * Waits cleanly after the user taps "I approved it on my phone" on a mobile-push 2FA challenge
   * (e.g. Vanguard app push approval), dismisses post-login interstitials, and waits for dashboard paint.
   */
  async waitForPushTwoFactorApproval(
    trustDevice = true,
    expectedBaseDomain?: string,
    expectedChallengeHost?: string
  ): Promise<{
    authState: Awaited<ReturnType<EphemeralVMManager['inspectAuthState']>>;
    frame: BrowserFrame;
  }> {
    const page = await this.ensureBooted();
    this.touchActivity();
    this.assertLiveTwoFactorDomain(page, expectedBaseDomain, expectedChallengeHost);

    if (trustDevice) {
      let checked = false;
      for (const sel of [
        'input[type="checkbox"][name*="remember" i]',
        'input[type="checkbox"][id*="remember" i]',
        'input[type="checkbox"][name*="trust" i]',
        'input[type="checkbox"][id*="trust" i]',
      ]) {
        for (const frame of this.getTrustedAuthFrames(page)) {
          const cb = frame.locator(`${sel} >> visible=true`).first();
          if (await cb.isVisible({ timeout: 200 }).catch(() => false)) {
            await cb.check().catch(() => {});
            checked = true;
            break;
          }
        }
        if (checked) break;
      }
    }

    await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    const deadline = Date.now() + 18000;
    let authState = await this.inspectAuthState();
    let interstitialAttempts = 0;
    while (Date.now() < deadline) {
      if (authState.state === 'interstitial' && interstitialAttempts < 3) {
        interstitialAttempts += 1;
        authState = await this.dismissPostLoginInterstitials(expectedBaseDomain);
        await page.waitForTimeout(900);
        continue;
      }
      if (authState.state === 'authenticated') {
        await page.waitForTimeout(1000);
        break;
      }
      if (authState.state !== 'two_factor') break;
      await page.waitForTimeout(1000);
      await page.waitForLoadState('domcontentloaded', { timeout: 2500 }).catch(() => {});
      authState = await this.inspectAuthState();
    }

    const frame = await this.captureFrame('Confirmed mobile approval', true);
    return { authState, frame };
  }

  async extractPageContext(options?: { skipHydrationWait?: boolean }): Promise<{
    url: string;
    title: string;
    visibleText: string;
    searchResults: Array<{ index: number; title: string; url: string; snippet: string }>;
    listingLinks?: Array<{ title: string; url: string; summary: string }>;
    elements: DOMElementSnapshot[];
  }> {
    const isTransientNavErr = (err: unknown): boolean => {
      const m = err instanceof Error ? err.message : String(err);
      return /execution context was destroyed|cannot find context|most likely because of a navigation|context is not available|frame was detached/i.test(
        m
      );
    };

    for (let attempt = 0; attempt < 3; attempt++) {
      const page = await this.ensureBooted();
      try {
        if (attempt > 0) {
          await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(550);
        }
        const url = page.url();
        const title = await page.title().catch(() => '');

        const data = await page.evaluate(() => {
      // Clear stale [data-haven-idx] across BOTH light DOM and all open ShadowRoot trees (prevents stale shadow clicks!)
      const cleanVisited = new Set<Document | ShadowRoot>();
      const cleanRoots: Array<Document | ShadowRoot> = [document];
      while (cleanRoots.length > 0) {
        const r = cleanRoots.shift()!;
        if (cleanVisited.has(r)) continue;
        cleanVisited.add(r);
        r.querySelectorAll('[data-haven-idx]').forEach((el) => el.removeAttribute('data-haven-idx'));
        r.querySelectorAll<HTMLElement>('*').forEach((el) => {
          if (el.shadowRoot && !cleanVisited.has(el.shadowRoot)) cleanRoots.push(el.shadowRoot);
        });
      }

      const host = window.location.hostname.toLowerCase();
      const isGoogleSearch = host.includes('google.com') && window.location.pathname.startsWith('/search');
      const isBraveSearch = host.includes('search.brave.com');
      const isDdgSearch = host.includes('duckduckgo.com');
      const isMojeekSearch = host.includes('mojeek.com');
      const isSearchEngine = isGoogleSearch || isBraveSearch || isDdgSearch || isMojeekSearch;
      const searchResults: Array<{ index: number; title: string; url: string; snippet: string }> = [];
      let visibleText = '';

      if (isGoogleSearch || isDdgSearch || isMojeekSearch) {
        // Extract Google / DuckDuckGo / Mojeek organic external links cleanly (skipping internal chrome, maps, privacy footers)
        const seenUrls = new Set<string>();
        const scopeRoot = isGoogleSearch
          ? document.querySelector('#search, #rso, main') || document
          : isMojeekSearch
            ? document.querySelector('.results-standard, main')
            : document;
        const allLinks = scopeRoot ? Array.from(scopeRoot.querySelectorAll<HTMLAnchorElement>('a[href]')) : [];
        let rIdx = 1;
        for (const link of allLinks) {
          let href = link.href;
          // Unwrap Google redirect URLs (/url?q=https://...&) when present
          if (isGoogleSearch && /\/url\?/.test(href)) {
            const gMatch = href.match(/[?&](?:q|url)=([^&]+)/i);
            if (gMatch?.[1]) {
              try {
                href = decodeURIComponent(gMatch[1]);
              } catch {
                // keep original
              }
            }
          }
          // Unwrap DuckDuckGo HTML redirect URLs (?uddg=https%3A%2F%2F...)
          const ddgMatch = href.match(/[?&]uddg=([^&]+)/i);
          if (ddgMatch?.[1]) {
            try {
              href = decodeURIComponent(ddgMatch[1]);
            } catch {
              // keep original
            }
          }
          if (!/^https?:\/\//i.test(href)) continue;
          if (
            seenUrls.has(href) ||
            /(\.|^)(google\.com|googleusercontent\.com|gstatic\.com|googleapis\.com|youtube\.com\/redirect|duckduckgo\.com|mojeek\.com|maps\.apple\.com|here\.com)/i.test(
              href
            )
          ) {
            continue;
          }
          const h3 = link.querySelector('h3');
          const heading = (h3?.textContent || link.innerText || link.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 110);
          if (heading.length < 10) continue;
          const container = link.closest('div.g, div.MjjYud, li, article, section, div.result, div');
          const desc = (container?.textContent || heading)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 260);
          seenUrls.add(href);
          link.setAttribute('data-haven-idx', String(rIdx));
          searchResults.push({ index: rIdx, title: heading, url: href, snippet: desc });
          rIdx++;
          if (searchResults.length >= 8) break;
        }
        // Leave visibleText empty so our live visible-DOM walker below extracts rich instant
        // cards (Weather Widget, Local Store Hours, Live Sports Scoreboard) + clean snippets!
      }

      if (isBraveSearch) {
        // Clean extraction specifically for Brave Search: answer widgets + organic results!
        const lines: string[] = [];

        // Extract top instant answer / sports / weather / infobox widgets if present
        const widgets = document.querySelectorAll<HTMLElement>(
          '#infobox, [data-type="infobox"], [data-type="sports"], [data-type="weather"], [data-type="faq"], [class*="widget"], [class*="answer"], [class*="scoreboard"], [class*="weather"], [class*="summarizer"]'
        );
        widgets.forEach((w) => {
          const style = window.getComputedStyle(w);
          if (style.display === 'none' || style.visibility === 'hidden') return;
          const txt = (w.innerText || '')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.length > 1)
            .join(' · ')
            .slice(0, 800);
          if (txt && txt.length > 18 && !lines.some((l) => l.includes(txt.slice(0, 40)))) {
            lines.push(`INSTANT ANSWER: ${txt}`);
          }
        });

        // Extract organic search result cards cleanly (with selector-independent fallback for mobile/desktop layouts)
        const cards = document.querySelectorAll<HTMLElement>(
          '#results .snippet, [data-type="web"], [data-pos]'
        );
        const seenUrls = new Set<string>();
        let rIdx = 1;
        for (const card of Array.from(cards)) {
          const link = card.querySelector<HTMLAnchorElement>('a[href^="http"]');
          if (!link) continue;
          const href = link.href;
          if (seenUrls.has(href) || href.includes('search.brave.com') || href.includes('brave.com/')) continue;
          const heading = (
            card.querySelector('.title, h2, h3, .heading-serpresult')?.textContent ||
            link.innerText ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 110);
          const desc = (
            card.querySelector('.snippet-description, .description, p')?.textContent ||
            card.innerText ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 280);
          if (!heading || heading.length < 4) continue;
          seenUrls.add(href);
          link.setAttribute('data-haven-idx', String(rIdx));
          searchResults.push({ index: rIdx, title: heading, url: href, snippet: desc });
          lines.push(`[${rIdx}] ${heading} (${href})\n    ${desc}`);
          rIdx++;
          if (searchResults.length >= 8) break;
        }

        // Selector-independent fallback: catch Brave mobile result links even if wrapper classes change
        if (searchResults.length === 0) {
          const root = document.querySelector('main, #results') || document.body;
          const allLinks = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href^="http"]'));
          for (const link of allLinks) {
            const href = link.href;
            if (
              seenUrls.has(href) ||
              href.includes('search.brave.com') ||
              href.includes('brave.com/') ||
              href.includes('brave.software')
            ) {
              continue;
            }
            const heading = (link.innerText || link.textContent || '')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 110);
            if (heading.length < 10) continue;
            const container = link.closest('article, section, li, div');
            const desc = (container?.textContent || heading)
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 280);
            seenUrls.add(href);
            link.setAttribute('data-haven-idx', String(rIdx));
            searchResults.push({ index: rIdx, title: heading, url: href, snippet: desc });
            lines.push(`[${rIdx}] ${heading} (${href})\n    ${desc}`);
            rIdx++;
            if (searchResults.length >= 8) break;
          }
        }
        visibleText = lines.join('\n\n').slice(0, 3800);
      }

      if (!visibleText) {
        // Live DOM visible-text walker: respects real CSS visibility, pierces open Shadow DOM,
        // and falls back from <main> to document.body if <main> was empty!
        const primaryRoot = document.querySelector<HTMLElement>(
          'main, article, [role="main"], #main-content, #main, #content'
        );
        const walkRoots: HTMLElement[] = [];
        if (primaryRoot) walkRoots.push(primaryRoot);
        if (document.body && primaryRoot !== document.body) walkRoots.push(document.body);

        const SKIP_TAGS = new Set([
          'SCRIPT',
          'STYLE',
          'NOSCRIPT',
          'SVG',
          'IFRAME',
          'TEMPLATE',
          'CANVAS',
          'AUDIO',
          'VIDEO',
          'NAV',
          'FOOTER',
          'SELECT',
          'OPTION',
        ]);
        const BLOCK_TAGS = new Set([
          'DIV',
          'P',
          'SECTION',
          'ARTICLE',
          'LI',
          'TR',
          'H1',
          'H2',
          'H3',
          'H4',
          'H5',
          'H6',
          'TABLE',
          'UL',
          'OL',
          'DL',
          'DT',
          'DD',
          'BLOCKQUOTE',
          'HR',
          'BR',
        ]);
        const NOISE_ATTR = /onetrust|cookie|consent|skip-link|carousel-nav|dropdown-menu/i;
        const SKIP_ROLES = new Set(['navigation', 'listbox', 'tablist', 'menu', 'menubar']);

        for (const sourceRoot of walkRoots) {
          const chunks: string[] = [];
          let totalChars = 0;

          // Iterative stack traversal (avoids named helper functions that tsx/esbuild wraps in __name)
          const stack: Array<{ node: Node; compact: boolean; closeLine?: boolean }> = [
            { node: sourceRoot, compact: false },
          ];

          while (stack.length > 0 && totalChars <= 8000) {
            const item = stack.pop()!;
            if (item.closeLine) {
              if (chunks.length > 0 && chunks[chunks.length - 1] !== '\n') chunks.push('\n');
              continue;
            }

            const node = item.node;
            if (node.nodeType === Node.TEXT_NODE) {
              const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
              if (!t) continue;
              if (chunks.length > 0 && chunks[chunks.length - 1] !== '\n') chunks.push(' ');
              chunks.push(t);
              totalChars += t.length;
              continue;
            }

            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const el = node as HTMLElement;
            const tag = el.tagName;

            if (SKIP_TAGS.has(tag)) continue;
            if (tag === 'HEADER' && sourceRoot === document.body) continue;
            const role = el.getAttribute('role') || '';
            if (SKIP_ROLES.has(role)) continue;
            const idClass = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
            if (NOISE_ATTR.test(idClass)) continue;

            // Preserve WCAG-accessible currency/balance labels even inside sr-only / aria-hidden containers
            // (Capital One, Chase, Amazon, Stripe split "$6,172.12" across aria-hidden spans + sr-only text!)
            const rawElText = (el.textContent || '').trim();
            const isSrOnly = /\b(sr-only|visually-hidden|cdk-visually-hidden)\b/i.test(idClass);
            if (isSrOnly && !/\d/.test(rawElText)) continue;
            if (el.getAttribute('aria-hidden') === 'true' && !/\$|\d[\d,]*\.\d{2}/.test(rawElText)) continue;

            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
              continue;
            }

            const rect = el.getBoundingClientRect();
            // Skip collapsed filter/accordion dropdowns (overflow:hidden with 0px height) so 70-item make/category dropdowns
            // don't push real listings out of visibleText!
            if (!isSrOnly && rect.height === 0 && (style.overflow === 'hidden' || style.overflowY === 'hidden')) {
              continue;
            }
            // Skip off-screen horizontally scrolled picker tabs / hidden carousel items (except sr-only numbers!)
            if (!isSrOnly && rect.width > 0 && rect.height > 0 && (rect.right < -20 || rect.left > window.innerWidth + 20)) {
              continue;
            }

            if (tag === 'BR' || tag === 'HR') {
              if (!item.compact && chunks.length > 0 && chunks[chunks.length - 1] !== '\n') {
                chunks.push('\n');
              }
              continue;
            }

            const isFlexRow =
              (style.display === 'flex' || style.display === 'inline-flex' || style.display === 'grid') &&
              !style.flexDirection.startsWith('column') &&
              rect.height > 0 &&
              rect.height < 110;
            const isTableRow = tag === 'TR';
            const startsNewLine = !item.compact && (BLOCK_TAGS.has(tag) || isTableRow || isFlexRow);
            const childCompact = item.compact || isTableRow || isFlexRow;

            if (startsNewLine) {
              if (chunks.length > 0 && chunks[chunks.length - 1] !== '\n') chunks.push('\n');
              stack.push({ node, compact: false, closeLine: true });
            }

            const children = el.childNodes;
            for (let i = children.length - 1; i >= 0; i--) {
              stack.push({ node: children[i], compact: childCompact });
            }
            // Pierce open Shadow DOM roots (critical for Vanguard, Capital One, and modern Web Component dashboards!)
            if (el.shadowRoot) {
              const shadowChildren = el.shadowRoot.childNodes;
              for (let i = shadowChildren.length - 1; i >= 0; i--) {
                stack.push({ node: shadowChildren[i], compact: childCompact });
              }
            }
          }

          const rawLines = chunks
            .join('')
            .replace(/\$\s+([\d,]+)\s*\.\s*(\d{2})\b/g, '$$$1.$2')
            .replace(/\$\s+([\d,]+)\s+(\d{2})\b/g, '$$$1.$2')
            .replace(/\$\s+([\d,]+)/g, '$$$1')
            .split('\n')
            .map((line) => line.replace(/\s+/g, ' ').trim())
            .filter((line) => line.length > 1);

          const deduped: string[] = [];
          for (const line of rawLines) {
            if (deduped[deduped.length - 1] !== line) deduped.push(line);
          }
          visibleText = deduped.join('\n').slice(0, 5200);
          if (visibleText.length >= 40) break;
        }

        // Last-resort fallback if walker produced nothing
        if (!visibleText && document.body) {
          visibleText = (document.body.innerText || '')
            .split('\n')
            .map((l) => l.replace(/\s+/g, ' ').trim())
            .filter((l) => l.length > 1)
            .join('\n')
            .slice(0, 4200);
        }
      }

      const elements: Array<{
        index: number;
        tag: string;
        type?: string;
        text: string;
        href?: string;
        placeholder?: string;
        ariaLabel?: string;
        isSensitive: boolean;
        valuePreview?: string;
        options?: Array<{ value: string; text: string }>;
      }> = [];

      // If on a search engine page and we already tagged clean organic results [1]..[8], expose those cleanly!
      if (isSearchEngine && searchResults.length > 0) {
        for (const r of searchResults) {
          elements.push({
            index: r.index,
            tag: 'a',
            text: r.title,
            href: r.url,
            isSensitive: false,
          });
        }
        return { visibleText, searchResults, elements };
      }

      // Collect interactive controls across BOTH light DOM and open Shadow DOM (Vanguard, Capital One, brokerage tickets!)
      const INTERACTIVE_SEL =
        'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="tab"], [role="radio"], [role="option"], [role="combobox"], [role="menuitem"], [role="switch"]';
      const rawCandidates: Array<{ el: HTMLElement; root: Document | ShadowRoot }> = [];
      const seenEls = new Set<HTMLElement>();
      const visitedRoots = new Set<Document | ShadowRoot>();
      const rootsToScan: Array<Document | ShadowRoot> = [document];
      while (rootsToScan.length > 0 && rawCandidates.length < 220) {
        const root = rootsToScan.shift()!;
        if (visitedRoots.has(root)) continue;
        visitedRoots.add(root);
        root.querySelectorAll<HTMLElement>(INTERACTIVE_SEL).forEach((el) => {
          if (!seenEls.has(el)) {
            seenEls.add(el);
            rawCandidates.push({ el, root });
          }
        });
        root.querySelectorAll<HTMLElement>('*').forEach((el) => {
          if (el.shadowRoot && !visitedRoots.has(el.shadowRoot)) rootsToScan.push(el.shadowRoot);
        });
      }

      // Prioritize form controls, tabs, radios, dropdowns, and buttons ahead of top-bar nav links
      // so brokerage header navs never push trade-ticket fields past the element cap!
      const formAndActionCandidates = rawCandidates.filter(({ el }) => el.tagName.toLowerCase() !== 'a');
      const linkCandidates = rawCandidates.filter(({ el }) => el.tagName.toLowerCase() === 'a');
      const candidates = [...formAndActionCandidates, ...linkCandidates];

      const NOISE_LABEL =
        /^(privacy policy|terms of (use|service)|cookie|manage cookies|skip to|sign in|log in|advertise|careers|help center|facebook|twitter|instagram|youtube|tiktok)$/i;

      let idx = 1;
      for (const { el, root } of candidates) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        if (rect.bottom < -120 || rect.top > window.innerHeight * 2.2) continue;

        const style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;

        const tag = el.tagName.toLowerCase();
        const role = (el.getAttribute('role') || '').toLowerCase();
        const inputEl = el as HTMLInputElement;
        const type = inputEl.type || (role ? role : undefined);
        if (tag === 'input' && type === 'hidden') continue;

        const ariaLabel = el.getAttribute('aria-label')?.trim() || undefined;
        let resolvedFormLabel = '';
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          resolvedFormLabel = labelledBy
            .split(/\s+/)
            .map((id) => {
              const target =
                ('getElementById' in root && typeof root.getElementById === 'function'
                  ? root.getElementById(id)
                  : null) || document.getElementById(id);
              return target?.textContent?.trim() || '';
            })
            .filter(Boolean)
            .join(' ');
        }
        if (!resolvedFormLabel && (tag === 'input' || tag === 'select' || tag === 'textarea')) {
          if (el.id) {
            const lbl =
              Array.from(root.querySelectorAll<HTMLLabelElement>('label')).find((l) => l.htmlFor === el.id) ||
              Array.from(document.querySelectorAll<HTMLLabelElement>('label')).find((l) => l.htmlFor === el.id);
            if (lbl?.textContent) resolvedFormLabel = lbl.textContent.trim();
          }
          if (!resolvedFormLabel) {
            const wrapLbl = el.closest('label');
            if (wrapLbl?.textContent) resolvedFormLabel = wrapLbl.textContent.trim();
          }
        }

        const isButtonInput = tag === 'input' && /^(?:submit|button|image|reset)$/i.test(type || '');
        const isTextualInput = !isButtonInput && (tag === 'input' || tag === 'select' || tag === 'textarea');
        const imgAlt = tag === 'input' && type === 'image' ? (inputEl.alt || '').trim() : '';
        const rawLabel = (
          isButtonInput
            ? imgAlt || (inputEl.value || '').trim() || ariaLabel || resolvedFormLabel || inputEl.name || el.id || ''
            : isTextualInput
              ? resolvedFormLabel || ariaLabel || inputEl.placeholder || inputEl.name || el.id || ''
              : el.innerText || ariaLabel || resolvedFormLabel || inputEl.placeholder || inputEl.value || ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 95);

        const href = tag === 'a' ? (el as HTMLAnchorElement).href : undefined;
        if (tag === 'a' && !rawLabel && !ariaLabel) continue;
        if (href && href.startsWith('javascript:')) continue;
        if (rawLabel && NOISE_LABEL.test(rawLabel)) continue;

        // Never mark clickable submit/button/image inputs as sensitive — their visible value is the button label
        // (e.g. <input type="submit" id="card_action" value="Pay $500 Now">), which MUST remain readable for approval & read-only safety gates!
        const isSensitive =
          !isButtonInput &&
          (type === 'password' ||
            el.dataset.sensitive === 'true' ||
            inputEl.autocomplete === 'one-time-code' ||
            inputEl.maxLength === 1 ||
            /card|cvv|cvc|ssn|pass|email|phone|plate|otp|mfa|2fa|one.?time|verification.?code|security.?code|auth.?code|pin\b|token/i.test(
              `${el.id || ''} ${inputEl.name || ''} ${inputEl.placeholder || ''} ${ariaLabel || ''} ${resolvedFormLabel || ''}`
            ));

        el.setAttribute('data-haven-idx', String(idx));

        let options: Array<{ value: string; text: string }> | undefined;
        let rawVal = '';
        if (tag === 'select') {
          const selEl = el as HTMLSelectElement;
          options = Array.from(selEl.options)
            .slice(0, 15)
            .map((o) => ({ value: o.value, text: o.text.trim().slice(0, 48) }));
          rawVal = selEl.selectedOptions?.[0]?.text?.trim() || selEl.value || '';
        } else if (
          (tag === 'input' && (type === 'radio' || type === 'checkbox')) ||
          role === 'tab' ||
          role === 'radio' ||
          role === 'option' ||
          role === 'switch'
        ) {
          const isSelected =
            Boolean(inputEl.checked) ||
            el.getAttribute('aria-selected') === 'true' ||
            el.getAttribute('aria-checked') === 'true';
          if (isSelected) rawVal = 'selected';
        } else if (role === 'combobox') {
          rawVal = ('value' in inputEl && inputEl.value ? String(inputEl.value) : el.innerText || '').trim();
        } else if ('value' in inputEl && tag !== 'button') {
          rawVal = String(inputEl.value || '');
        }

        elements.push({
          index: idx++,
          tag,
          type,
          ...(role ? { role } : {}),
          text: rawLabel,
          href: href ? href.slice(0, 1024) : undefined,
          placeholder: inputEl.placeholder || undefined,
          ariaLabel,
          isSensitive,
          valuePreview: isSensitive && rawVal ? '[SEALED]' : rawVal.slice(0, isButtonInput ? 95 : 40),
          options,
        });

        if (elements.length >= 44) break;
      }

      // Extract concrete individual listing/item links (cars, apartments, products, rentals, businesses)
      // across BOTH light DOM and open Shadow DOM, plus universal schema.org JSON-LD structured listings
      // and SPA card deep-link attributes (data-fav-id / data-href / data-url) so Haven gets exact asking prices
      // and verified direct item URLs across modern web apps!
      const listingLinks: Array<{ title: string; url: string; summary: string }> = [];
      const structuredListingLines: string[] = [];
      if (!isSearchEngine) {
        const seenListingUrls = new Set<string>();
        const currentBase = `${window.location.origin}${window.location.pathname}`.replace(/\/+$/, '');
        const currentFullBase = `${window.location.origin}${window.location.pathname}${window.location.search}`;

        // Pass 1: Build quick lookup map of card-level deep-link URLs by SKU/ID/title from DOM cards
        // (supports JS-routed SPAs like iSeeCars `data-fav-id` -> `#id=...`, `data-href`, `data-url`, `data-link`)
        const cardDeepLinksByToken = new Map<string, { url: string; text: string }>();
        const spaCardLinks: Array<{ title: string; url: string; summary: string }> = [];
        const cardEls = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-fav-id], [data-href], [data-url], [data-listing-url], [class*="listing-card"], [class*="car-card"], [class*="result-card"]'
          )
        ).slice(0, 120);
        for (const cel of cardEls) {
          if (cel.closest('header, nav, footer')) continue;
          let resolvedUrl = '';
          const favEl = cel.hasAttribute('data-fav-id') ? cel : cel.querySelector<HTMLElement>('[data-fav-id]');
          const favId = favEl?.getAttribute('data-fav-id')?.trim() || '';
          const rawDataHref =
            cel.getAttribute('data-listing-url') ||
            cel.getAttribute('data-url') ||
            cel.getAttribute('data-href') ||
            '';
          if (rawDataHref && !rawDataHref.startsWith('#') && !/^javascript:/i.test(rawDataHref)) {
            try {
              const abs = new URL(rawDataHref, window.location.href).toString();
              if (/^https?:\/\//i.test(abs) && abs.split('#')[0].replace(/\/+$/, '') !== currentBase) {
                resolvedUrl = abs;
              }
            } catch {
              // ignore malformed data-href
            }
          }
          if (!resolvedUrl && favId && favId.length >= 6 && favId.length <= 80 && !/\s/.test(favId)) {
            resolvedUrl = `${currentFullBase}#id=${encodeURIComponent(favId)}`;
          }
          if (!resolvedUrl) continue;

          const cardRoot =
            cel.closest<HTMLElement>(
              '[class*="listing-card"], [class*="car-card"], [class*="result-card"], article, li'
            ) || cel.parentElement || cel;
          const cardText = (cardRoot.innerText || cardRoot.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 1800);
          if (cardText.length < 12) continue;

          const favElemId = favEl?.id || cel.id || '';
          const skuMatch = favElemId.match(/(\d{7,16})/);
          if (skuMatch) {
            cardDeepLinksByToken.set(skuMatch[1], { url: resolvedUrl, text: cardText });
          }
          const headingText = (
            cardRoot.querySelector('h1, h2, h3, h4, h5, h6, [class*="title"], [class*="name"]')?.textContent || ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);
          const cleanTitle =
            headingText.length >= 6
              ? headingText
              : cardText.match(/\b(?:199\d|20[0-2]\d)\s+[A-Z][A-Za-z0-9-]+\s+[A-Za-z0-9 .-]{2,40}/)?.[0]?.trim() ||
                cardText.slice(0, 220);
          if (cleanTitle.length >= 6) {
            cardDeepLinksByToken.set(cleanTitle.toLowerCase(), { url: resolvedUrl, text: cardText });
            spaCardLinks.push({ title: cleanTitle, url: resolvedUrl.slice(0, 1024), summary: cardText });
          }
        }

        // Pass 2: Universal schema.org JSON-LD structured listings (exact asking prices, specs, mileage, URLs!)
        const ldScripts = Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]')).slice(0, 45);
        const ldQueue: unknown[] = [];
        for (const sc of ldScripts) {
          const rawJson = (sc.textContent || '').trim();
          if (!rawJson || rawJson.length > 150_000) continue;
          try {
            ldQueue.push(JSON.parse(rawJson));
          } catch {
            // ignore invalid JSON-LD
          }
        }
        const ldTypeRe =
          /^(?:Vehicle|Car|Motorcycle|Product|Offer|Apartment|SingleFamilyResidence|Residence|RealEstateListing|House|Condominium|Hotel|Motel|LodgingBusiness|JobPosting|Event|LocalBusiness|Restaurant)$/i;
        const seenLdKeys = new Set<string>();
        while (ldQueue.length > 0 && structuredListingLines.length < 22) {
          const cur = ldQueue.shift();
          if (!cur || typeof cur !== 'object') continue;
          if (Array.isArray(cur)) {
            for (const el of cur.slice(0, 30)) ldQueue.push(el);
            continue;
          }
          const rec = cur as Record<string, unknown>;
          if (Array.isArray(rec['@graph'])) {
            for (const g of (rec['@graph'] as unknown[]).slice(0, 30)) ldQueue.push(g);
          }
          if (Array.isArray(rec.itemListElement)) {
            for (const it of (rec.itemListElement as unknown[]).slice(0, 30)) {
              if (it && typeof it === 'object' && 'item' in (it as Record<string, unknown>)) {
                ldQueue.push((it as Record<string, unknown>).item);
              } else {
                ldQueue.push(it);
              }
            }
          }
          const rawType = Array.isArray(rec['@type']) ? String(rec['@type'][0] || '') : String(rec['@type'] || '');
          if (!ldTypeRe.test(rawType)) continue;

          const brandObj = rec.brand as Record<string, unknown> | string | undefined;
          const brandName = typeof brandObj === 'string' ? brandObj : String(brandObj?.name || '');
          const nameVal = String(
            rec.name ||
              rec.title ||
              [rec.vehicleModelDate || rec.modelDate, brandName, rec.model].filter(Boolean).join(' ')
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);
          if (!nameVal || nameVal.length < 4) continue;

          const offersRaw = Array.isArray(rec.offers) ? rec.offers[0] : rec.offers;
          const offerObj = offersRaw && typeof offersRaw === 'object' ? (offersRaw as Record<string, unknown>) : null;
          const rawPrice = offerObj?.price ?? rec.price;
          const numPrice = typeof rawPrice === 'number' ? rawPrice : Number(String(rawPrice || '').replace(/[^0-9.]/g, ''));
          const priceStr = Number.isFinite(numPrice) && numPrice > 0 ? `$${Math.round(numPrice).toLocaleString('en-US')}` : '';

          const rawMiles =
            rec.mileageFromOdometer && typeof rec.mileageFromOdometer === 'object'
              ? (rec.mileageFromOdometer as Record<string, unknown>).value
              : rec.mileageFromOdometer;
          const numMiles = typeof rawMiles === 'number' ? rawMiles : Number(String(rawMiles || '').replace(/[^0-9]/g, ''));
          const milesStr = Number.isFinite(numMiles) && numMiles > 0 ? `${Math.round(numMiles).toLocaleString('en-US')} mi` : '';

          const addrObj = rec.address && typeof rec.address === 'object' ? (rec.address as Record<string, unknown>) : null;
          const locStr = addrObj
            ? [addrObj.addressLocality, addrObj.addressRegion].filter(Boolean).join(', ')
            : '';
          const skuStr = String(rec.sku || rec.productID || '').trim();
          const vinStr = String(rec.vehicleIdentificationNumber || '').trim();

          let itemUrl = String(rec.url || offerObj?.url || '').trim();
          if (itemUrl && !/^https?:\/\//i.test(itemUrl)) {
            try {
              itemUrl = new URL(itemUrl, window.location.href).toString();
            } catch {
              itemUrl = '';
            }
          }
          let matchedCardText = '';
          if ((!itemUrl || itemUrl.split('#')[0].replace(/\/+$/, '') === currentBase) && skuStr && cardDeepLinksByToken.has(skuStr)) {
            const hit = cardDeepLinksByToken.get(skuStr)!;
            itemUrl = hit.url;
            matchedCardText = hit.text;
          } else if (!itemUrl) {
            const lowerName = nameVal.toLowerCase().replace(/\s*-\s*[\d,]+\s*mi.*$/i, '').trim();
            const hit = cardDeepLinksByToken.get(lowerName);
            if (hit) {
              itemUrl = hit.url;
              matchedCardText = hit.text;
            }
          }

          const ldKey = `${nameVal.toLowerCase()}|${priceStr}|${milesStr}|${skuStr}`;
          if (seenLdKeys.has(ldKey)) continue;
          seenLdKeys.add(ldKey);

          const parts = [nameVal];
          if (priceStr) parts.push(`Asking Price: ${priceStr}`);
          else parts.push('Asking Price: Not listed');
          if (milesStr) parts.push(milesStr);
          if (locStr) parts.push(locStr);
          if (vinStr) parts.push(`VIN: ${vinStr}`);
          structuredListingLines.push(`- ${parts.join(' | ')}`);

          if (itemUrl && /^https?:\/\//i.test(itemUrl) && !seenListingUrls.has(itemUrl)) {
            seenListingUrls.add(itemUrl);
            listingLinks.push({
              title: priceStr ? `${nameVal} — ${priceStr}` : nameVal,
              url: itemUrl.slice(0, 1024),
              summary: matchedCardText || parts.join(' | ').slice(0, 1800),
            });
          }
        }

        // Pass 3: Add any remaining SPA card deep links (e.g. FSBO cards without JSON-LD price)
        for (const cl of spaCardLinks) {
          if (listingLinks.length >= 22) break;
          if (seenListingUrls.has(cl.url)) continue;
          seenListingUrls.add(cl.url);
          listingLinks.push(cl);
        }

        // Pass 4: Standard <a href> listing links across BOTH light DOM and open Shadow DOM
        const listingNavNoiseRe =
          /^(privacy|terms|cookie|sign in|log in|register|sell|finance|research|awards|articles|news|blog|reviews|advertise|careers|help|contact|about|home|back to|saved|favorites|menu|skip to|next|previous|filter|sort)/i;
        const listingNavPathRe =
          /\/(privacy|terms|legal|cookies?|login|signin|sign-in|register|signup|about|careers|contact|help|support|faq|awards|articles|news|blog|editorial|press|advertise|sitemap|account|saved|my-)/i;
        const detailPathHintRe =
          /\/(vehicledetail|vehicle|listing|detail|view\/d\/|cto\/d\/|ctd\/d\/|Cars\/link|homedetails|apartments|property|product|dp\/|ip\/|item|inventory\/used|inventory\/new|vdp|classifieds|car-for-sale|for-sale\/[a-z0-9-]+\/\d)/i;
        const cardDataRe =
          /(\$[\d,]{3,7}|\b\d{1,3},\d{3}\s*(?:mi|miles)\b|\b(?:199\d|20[0-2]\d)\b|\b\d+\s*(?:bed|bd|br|bath|ba|sq\s*ft)\b)/i;

        // Collect all <a> across document + open Shadow DOM (preferring main/results regions, skipping header/nav/footer)
        const listingRoots: Array<Document | ShadowRoot> = [document];
        const visitedListingRoots = new Set<Document | ShadowRoot>();
        const allAnchors: HTMLAnchorElement[] = [];
        while (listingRoots.length > 0 && allAnchors.length < 450) {
          const r = listingRoots.shift()!;
          if (visitedListingRoots.has(r)) continue;
          visitedListingRoots.add(r);
          r.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
            if (a.closest('header, nav, footer')) return;
            allAnchors.push(a);
          });
          r.querySelectorAll<HTMLElement>('*').forEach((el) => {
            if (el.shadowRoot && !visitedListingRoots.has(el.shadowRoot)) {
              listingRoots.push(el.shadowRoot);
            }
          });
        }

        const spaHashRe =
          /^#(?:(?:id|listing|item|vehicle|vdp)=[a-z0-9._~%-]{4,128}|\/(?:car|vehicle|listing|item|detail|product)\/[a-z0-9._~/%-]{2,128})$/i;
        for (const a of allAnchors) {
          if (listingLinks.length >= 22) break;
          const href = (a.href || '').trim();
          if (!/^https?:\/\//i.test(href)) continue;
          const hashIdx = href.indexOf('#');
          const rawHash = hashIdx >= 0 ? href.slice(hashIdx) : '';
          const cleanBase = (hashIdx >= 0 ? href.slice(0, hashIdx) : href).replace(/\/+$/, '');
          const hasSpaHash = Boolean(rawHash && spaHashRe.test(rawHash));
          const dedupKey = hasSpaHash ? `${cleanBase}${rawHash}` : cleanBase;
          if (!cleanBase || (!hasSpaHash && cleanBase === currentBase)) continue;
          if (seenListingUrls.has(dedupKey) || seenListingUrls.has(href)) continue;
          if (listingNavPathRe.test(href)) continue;

          const st = window.getComputedStyle(a);
          if (st.display === 'none' || st.visibility === 'hidden') continue;

          const rawTitle = (a.innerText || a.getAttribute('aria-label') || a.getAttribute('title') || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);
          if (rawTitle.length < 6 || listingNavNoiseRe.test(rawTitle)) continue;

          const card = a.closest(
            'article, li, [class*="vehicle"], [class*="listing"], [class*="result"], [class*="card"], [data-testid*="listing"], [data-testid*="card"], [data-testid*="vehicle"], section'
          );
          const rawCard = ((card?.textContent || a.parentElement?.textContent || rawTitle) || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 1800);
          const hasPrice = /\$[\d,]{3,7}/.test(`${rawTitle} ${rawCard}`);
          const hasCardData = cardDataRe.test(`${rawTitle} ${rawCard}`);
          const hasDetailPath = detailPathHintRe.test(href) || hasSpaHash;
          if (!hasDetailPath && !(hasPrice && rawTitle.length >= 10)) continue;
          if (!hasCardData && !hasDetailPath) continue;

          seenListingUrls.add(dedupKey);
          listingLinks.push({
            title: rawTitle,
            url: href.slice(0, 1024),
            summary: rawCard,
          });
        }
      }

      if (structuredListingLines.length >= 2) {
        visibleText = `STRUCTURED LISTINGS ON THIS PAGE (verified schema.org asking prices & specs):\n${structuredListingLines.join('\n')}\n\n${visibleText}`.slice(
          0,
          7500
        );
      }

          return { visibleText, searchResults, listingLinks, elements };
        });

        // Modern React / Auth0 / Web-Component SPAs (like Vanguard login) often hydrate 1-2s after domcontentloaded:
        // if an HTTP page appears empty on the first pass, wait briefly once for hydration before giving up!
        if (
          !options?.skipHydrationWait &&
          attempt === 0 &&
          /^https?:\/\//i.test(url) &&
          data.visibleText.trim().length < 60
        ) {
          await page.waitForTimeout(1400);
          continue;
        }

        return { url, title, ...data };
      } catch (err) {
        if (isTransientNavErr(err) && attempt < 2) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Could not read page after repeated reloads');
  }

  /**
   * Clicks the best-matching visible listing card on the currently open search/results page
   * to resolve its real individual item URL (handling direct `<a href>`, SPA `#id=` deep-link modals,
   * popup tabs, and "View on Dealer Site" / "View Listing" buttons without following finance/ad links).
   */
  async clickMatchingListingCard(targetTerms: string[]): Promise<{
    found: boolean;
    url: string;
    dealerUrl?: string;
    title: string;
    detailText: string;
  }> {
    const terms = targetTerms
      .map((t) => String(t || '').trim().toLowerCase())
      .filter((t) => t.length >= 2)
      .slice(0, 10);
    if (terms.length === 0) {
      return { found: false, url: '', title: '', detailText: '' };
    }

    const page = await this.ensureBooted();
    const startUrl = page.url();
    const matchInfo = await page.evaluate((searchTerms: string[]) => {
      // Clear any stale target/CTA markers across document & open Shadow DOM before matching fresh!
      const clearRoots: Array<Document | ShadowRoot> = [document];
      const clearedRoots = new Set<Document | ShadowRoot>();
      const candidates: HTMLElement[] = [];
      const seenCand = new Set<HTMLElement>();
      const cardSel =
        '[class*="listing-card"], [class*="car-card"], [class*="result-card"], [class*="vehicle"], article, li, a[href]';

      while (clearRoots.length > 0 && candidates.length < 400) {
        const root = clearRoots.shift()!;
        if (clearedRoots.has(root)) continue;
        clearedRoots.add(root);
        root.querySelectorAll<HTMLElement>('[data-haven-target-card], [data-haven-dealer-cta]').forEach((old) => {
          old.removeAttribute('data-haven-target-card');
          old.removeAttribute('data-haven-dealer-cta');
        });
        root.querySelectorAll<HTMLElement>(cardSel).forEach((el) => {
          if (!seenCand.has(el)) {
            seenCand.add(el);
            candidates.push(el);
          }
        });
        root.querySelectorAll<HTMLElement>('*').forEach((el) => {
          if (el.shadowRoot && !clearedRoots.has(el.shadowRoot)) {
            clearRoots.push(el.shadowRoot);
          }
        });
      }

      let bestEl: HTMLElement | null = null;
      let bestScore = 0;
      let bestLen = Infinity;

      for (const el of candidates) {
        if (el.closest('header, nav, footer')) continue;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 12) continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt.length < 12 || txt.length > 1400) continue;
        const lowerTxt = txt.toLowerCase();
        const tokens = new Set<string>();
        for (const hTok of lowerTxt.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || []) {
          tokens.add(hTok);
          if (hTok.includes('-')) {
            tokens.add(hTok.replace(/-/g, ''));
            for (const part of hTok.split('-')) {
              if (part) tokens.add(part);
            }
          }
        }
        let score = 0;
        for (const t of searchTerms) {
          if (tokens.has(t) || (t.includes('-') && tokens.has(t.replace(/-/g, '')))) {
            score += /^\d{4}$/.test(t) ? 2 : 1;
          }
        }
        if (score < Math.min(2, searchTerms.length)) continue;
        if (score > bestScore || (score === bestScore && txt.length < bestLen)) {
          bestScore = score;
          bestLen = txt.length;
          bestEl = el;
        }
      }
      if (!bestEl) return { found: false, directHref: '', cardText: '', inShadow: false };

      bestEl.scrollIntoView({ block: 'center', inline: 'nearest' });
      const cardText = (bestEl.innerText || bestEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 3000);
      const favEl = bestEl.hasAttribute('data-fav-id') ? bestEl : bestEl.querySelector<HTMLElement>('[data-fav-id]');
      const favId = favEl?.getAttribute('data-fav-id')?.trim() || '';
      const baseNoHash = `${window.location.origin}${window.location.pathname}`.replace(/\/+$/, '');

      // Check ALL a[href] (including relative `/vehicledetail/...` resolved via `.href`!) and prefer clicking the title anchor!
      let clickTarget: HTMLElement = bestEl;
      let directHref = '';
      const cardAnchors: HTMLAnchorElement[] =
        bestEl.tagName === 'A'
          ? [bestEl as HTMLAnchorElement]
          : Array.from(bestEl.querySelectorAll<HTMLAnchorElement>('a[href]'));
      for (const a of cardAnchors) {
        const resolved = (a.href || '').trim();
        if (!/^https?:\/\//i.test(resolved)) continue;
        const aText = (a.innerText || '').replace(/\s+/g, ' ').trim();
        // Skip utility/finance/legal links by URL path or short CTA label — NEVER skip full-card <a> wrappers
        // whose card text mentions "Save $500" or "Financing available"!
        if (
          /\/(?:financ|auto-?loan|credit|save|favorite|share|privacy|terms|login|signin|sign-in)(?:\/|$|[?#])/i.test(resolved) ||
          (aText.length < 36 &&
            /^(?:save|favorite|share|finance|apply for financing|get pre-?qualified|privacy|terms|sign in|log in)\b/i.test(
              aText
            ))
        ) {
          continue;
        }
        const aBase = resolved.split('#')[0].replace(/\/+$/, '');
        if (aBase !== baseNoHash || /#(?:id|listing|item|vehicle|vdp)=/i.test(resolved)) {
          directHref = resolved;
          if (aText.length >= 4) {
            clickTarget = a;
            break;
          }
        }
      }
      if (!directHref && favId && favId.length >= 6 && favId.length <= 80 && !/\s/.test(favId)) {
        directHref = `${window.location.origin}${window.location.pathname}${window.location.search}#id=${encodeURIComponent(favId)}`;
      }
      clickTarget.setAttribute('data-haven-target-card', '1');
      const inShadow = clickTarget.getRootNode() instanceof ShadowRoot;
      return { found: true, directHref, cardText, inShadow };
    }, terms);

    if (!matchInfo.found) {
      return { found: false, url: startUrl, title: await page.title().catch(() => ''), detailText: '' };
    }

    const ctx = page.context();
    let popupPage: Page | null = null;
    this.suppressAutoAdoptPopups = true;
    try {
      const clickPromise = matchInfo.inShadow
        ? page
            .evaluate(() => {
              const roots: Array<Document | ShadowRoot> = [document];
              while (roots.length > 0) {
                const r = roots.shift()!;
                const t = r.querySelector<HTMLElement>('[data-haven-target-card="1"]');
                if (t) {
                  t.click();
                  return;
                }
                r.querySelectorAll<HTMLElement>('*').forEach((el) => {
                  if (el.shadowRoot) roots.push(el.shadowRoot);
                });
              }
            })
            .catch(() => {})
        : page.locator('[data-haven-target-card="1"]').first().click({ timeout: 4500 }).catch(() => {});

      const [pop] = await Promise.all([ctx.waitForEvent('page', { timeout: 3500 }).catch(() => null), clickPromise]);
      popupPage = pop;
      if (!popupPage && !page.isClosed()) {
        await page.waitForTimeout(1800).catch(() => {});
      }

      let resolvedUrl = matchInfo.directHref || startUrl;
      let dealerUrl: string | undefined;
      let resolvedTitle = '';
      let detailText = matchInfo.cardText;

      if (popupPage) {
        try {
          await popupPage.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
          const pUrl = popupPage.url();
          if (/^https?:\/\//i.test(pUrl) && pUrl !== startUrl) {
            resolvedUrl = pUrl;
            dealerUrl = pUrl;
          }
          resolvedTitle = await popupPage.title().catch(() => '');
          const pText = await popupPage.evaluate(() => (document.body?.innerText || '').slice(0, 4000)).catch(() => '');
          if (pText.trim().length > 40) detailText = pText.trim();
        } finally {
          if (!popupPage.isClosed() && popupPage !== this.page) {
            await popupPage.close().catch(() => {});
          }
        }
      } else if (!page.isClosed()) {
        const afterUrl = page.url();
        if (/^https?:\/\//i.test(afterUrl) && afterUrl !== startUrl) {
          resolvedUrl = afterUrl;
        }
        // Only scan for dealer CTA links inside a genuine open dialog/modal (NEVER document.body or generic cards!)
        const modalInfo = await page
          .evaluate(() => {
            const modalCandidates = Array.from(
              document.querySelectorAll<HTMLElement>(
                '[role="dialog"], [aria-modal="true"], [class*="modal"].show, [class*="modal"].in, [class*="modal"][style*="display: block"], [class*="modal"][style*="display: flex"]'
              )
            ).filter((m) => {
              const st = window.getComputedStyle(m);
              const r = m.getBoundingClientRect();
              return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 120 && r.height > 120;
            });
            const modal = modalCandidates[modalCandidates.length - 1];
            if (!modal) return { modalText: '', ctaHref: '', hasClickableCta: false };

            const modalText = (modal.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 3500);
            const links = Array.from(modal.querySelectorAll<HTMLAnchorElement>('a[href]'));
            const skipAdRe = /(financ|auto loan|insurance|warranty|credit|subscribe|sign in|log in|privacy|terms)/i;
            const ctaRe = /(view on dealer|dealer site|view listing|see listing|original listing|visit dealer|go to listing)/i;
            let ctaHref = '';
            let hasClickableCta = false;
            for (const a of links) {
              const label = (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
              if (!ctaRe.test(label) || skipAdRe.test(label)) continue;
              hasClickableCta = true;
              a.setAttribute('data-haven-dealer-cta', '1');
              if (/^https?:\/\//i.test(a.href) && !a.href.endsWith('#')) {
                ctaHref = a.href;
              }
              break;
            }
            return { modalText, ctaHref, hasClickableCta };
          })
          .catch(() => ({ modalText: '', ctaHref: '', hasClickableCta: false }));

        if (modalInfo.modalText.length > 60) {
          detailText = `${matchInfo.cardText}\n${modalInfo.modalText}`.slice(0, 4000);
        }
        if (modalInfo.ctaHref) {
          dealerUrl = modalInfo.ctaHref;
        } else if (modalInfo.hasClickableCta) {
          const [dealerPop] = await Promise.all([
            ctx.waitForEvent('page', { timeout: 4000 }).catch(() => null),
            page.locator('[data-haven-dealer-cta="1"]').first().click({ timeout: 3000 }).catch(() => {}),
          ]);
          if (dealerPop) {
            try {
              await dealerPop.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
              const dUrl = dealerPop.url();
              if (/^https?:\/\//i.test(dUrl) && !dUrl.startsWith('about:')) {
                dealerUrl = dUrl;
              }
            } finally {
              if (!dealerPop.isClosed() && dealerPop !== this.page) {
                await dealerPop.close().catch(() => {});
              }
            }
          }
        }
      }

      return {
        found: true,
        url: resolvedUrl,
        ...(dealerUrl ? { dealerUrl } : {}),
        title: resolvedTitle || (!page.isClosed() ? await page.title().catch(() => '') : ''),
        detailText,
      };
    } finally {
      this.suppressAutoAdoptPopups = false;
    }
  }

  async wipePersistentProfile(): Promise<boolean> {
    this.lifecycleGen += 1;
    return this.withLifecycleLock(async () => {
      return this.shredUnlocked('Wiped saved desktop browser profile', { wipeProfile: true });
    });
  }

  async shred(reason = 'Cleared private browser session', options?: { wipeProfile?: boolean }): Promise<boolean> {
    this.lifecycleGen += 1;
    return this.withLifecycleLock(async () => {
      return this.shredUnlocked(reason, options);
    });
  }

  private async shredUnlocked(
    reason = 'Cleared private browser session',
    options?: { wipeProfile?: boolean; preserveModeFlags?: boolean }
  ): Promise<boolean> {
    const oldVmId = this.state.vmId;
    const wipeProfile = Boolean(options?.wipeProfile);
    if (!oldVmId && !this.context && !this.activeSession) {
      this.state.status = 'sleeping';
      if (!options?.preserveModeFlags) {
        this.state.silent = false;
        this.forceEphemeral = false;
      }
      this.emitState();
      if (wipeProfile && this.remoteWorker) {
        return this.remoteWorker.wipeProfile(this.workspaceId);
      }
      return true;
    }

    const session = this.activeSession;
    const isPersistent = Boolean(session?.persistentProfile);
    this.state.status = 'shredding';
    this.emitState();

    let remoteWipeOk = true;
    try {
      if (this.context) {
        await this.context.unroute('**/*').catch(() => {});
      }
      if (session) {
        await session.release({ wipeCookies: wipeProfile || !isPersistent }).catch(() => {});
      } else {
        if (this.page && !this.page.isClosed()) {
          await this.page.close().catch(() => {});
        }
        if (this.context) {
          await this.context.clearCookies().catch(() => {});
          await this.context.close().catch(() => {});
        }
      }
      if (wipeProfile && this.remoteWorker) {
        remoteWipeOk = await this.remoteWorker.wipeProfile(this.workspaceId);
      }
    } finally {
      this.activeSession = null;
      this.sessionEphemeral = false;
      this.sessionSilentMode = false;
      this.browser = null;
      this.page = null;
      this.context = null;
      this.lastNavigationStatus = null;
      this.lastNavigationStatusUrl = '';
      this.state.vmId = null;
      this.state.status = 'sleeping';
      this.state.bootedAt = null;
      this.state.idleSecondsRemaining = null;
      this.state.currentUrl = null;
      this.state.currentTitle = null;
      this.state.activeDomains = [];
      this.state.lastFrame = null;
      if (!options?.preserveModeFlags) {
        this.state.silent = false;
        this.forceEphemeral = false;
      }
      this.state.memoryWipedCount += 1;
      this.emitState();

      const fullyErased = (wipeProfile && remoteWipeOk) || !isPersistent;
      this.vault.recordAudit({
        category: 'vm_lifecycle',
        summary: fullyErased
          ? `Erased private browser (${oldVmId || 'session'}) — nothing kept`
          : wipeProfile && !remoteWipeOk
            ? `Closed private browser (${oldVmId || 'session'}) — remote profile wipe pending`
            : `Closed private browser (${oldVmId || 'session'}) — RAM freed`,
        detail: fullyErased
          ? `${reason} · Cookies, history, and RAM wiped clean`
          : wipeProfile && !remoteWipeOk
            ? `${reason} · Active browser closed, but remote worker could not confirm profile deletion`
            : `${reason} · Browser stopped cleanly with isolated trusted-device profile preserved`,
      });
    }
    return remoteWipeOk;
  }

  async shutdown() {
    if (this.idleTimer) clearInterval(this.idleTimer);
    await this.shred('Server shutdown', { wipeProfile: false });
  }
}
