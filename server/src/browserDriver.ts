import crypto from 'node:crypto';
import fs from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';

export type BrowserBackendKind = 'remote_desktop_vm' | 'local';

export interface BrowserViewport {
  width: number;
  height: number;
}

export interface BrowserSessionAcquireOptions {
  workspaceId: string;
  ephemeral: boolean;
  viewport: BrowserViewport;
  viewportMode: 'desktop' | 'mobile';
  timeZone?: string;
}

export interface AcquiredBrowserSession {
  kind: BrowserBackendKind;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  /** True when the session uses a persistent isolated per-workspace Chrome profile on a dedicated desktop VM */
  persistentProfile: boolean;
  /** True ONLY when the remote Linux VM verified kernel-level iptables/ip6tables SSRF egress blocking on UID haven-chrome */
  osEgressGuard?: boolean;
  regionLabel: string;
  isolationLabel: string;
  /** Cleanly releases the session (idempotent — duplicate callers await the same in-flight teardown) */
  release: (options?: { wipeCookies?: boolean }) => Promise<void>;
}

export interface RemoteWorkerHealth {
  ok: boolean;
  url: string;
  activeSessions?: number;
  maxSessions?: number;
  freeMemMb?: number;
  totalMemMb?: number;
  headful?: boolean;
  osEgressGuard?: boolean;
  error?: string;
}

export interface RemoteWorkerConfig {
  workerUrls: string[];
  secret: string;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

export function getRemoteWorkerConfigFromEnv(): RemoteWorkerConfig | null {
  const rawUrls = (process.env.HAVEN_BROWSER_WORKER_URL || '').trim();
  const secret = (process.env.HAVEN_BROWSER_WORKER_SECRET || '').trim();
  if (!rawUrls || !secret) return null;
  const workerUrls = rawUrls
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter((u) => /^https?:\/\//i.test(u));
  if (!workerUrls.length) return null;
  return { workerUrls, secret };
}

export function findLocalChromeExecutable(): string | undefined {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean) as string[];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

/**
 * Sticky-routes a workspaceId to a consistent worker URL so banks see the same
 * clean regional IP for a given user even when scaling out to a multi-VM worker pool.
 */
export function selectStickyWorkerUrl(workerUrls: string[], workspaceId: string): string {
  if (workerUrls.length === 1) return workerUrls[0];
  const digest = crypto.createHash('sha256').update(workspaceId || 'default').digest();
  const idx = digest.readUInt32BE(0) % workerUrls.length;
  return workerUrls[idx];
}

function toWebSocketUrl(httpBaseUrl: string, cdpPath: string): string {
  const base = httpBaseUrl.replace(/\/+$/, '');
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const cleanPath = cdpPath.startsWith('/') ? cdpPath : `/${cdpPath}`;
  return `${wsBase}${cleanPath}`;
}

export class RemoteBrowserWorkerClient {
  private readonly workerUrls: string[];
  private readonly secret: string;

  constructor(config: RemoteWorkerConfig) {
    this.workerUrls = config.workerUrls;
    this.secret = config.secret;
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.secret}`,
      ...(extra || {}),
    };
  }

  getWorkerUrlForWorkspace(workspaceId: string): string {
    return selectStickyWorkerUrl(this.workerUrls, workspaceId);
  }

  async checkHealth(timeoutMs = 3000): Promise<RemoteWorkerHealth[]> {
    return Promise.all(
      this.workerUrls.map(async (url): Promise<RemoteWorkerHealth> => {
        try {
          const res = await fetch(`${url}/health`, {
            method: 'GET',
            headers: this.authHeaders(),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) {
            return { ok: false, url, error: `HTTP ${res.status}` };
          }
          const data = (await res.json()) as Record<string, unknown>;
          return {
            ok: Boolean(data.ok),
            url,
            activeSessions: typeof data.activeSessions === 'number' ? data.activeSessions : undefined,
            maxSessions: typeof data.maxSessions === 'number' ? data.maxSessions : undefined,
            freeMemMb: typeof data.freeMemMb === 'number' ? data.freeMemMb : undefined,
            totalMemMb: typeof data.totalMemMb === 'number' ? data.totalMemMb : undefined,
            headful: typeof data.headful === 'boolean' ? data.headful : undefined,
            osEgressGuard: typeof data.osEgressGuard === 'boolean' ? data.osEgressGuard : undefined,
          };
        } catch (err) {
          return {
            ok: false,
            url,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })
    );
  }

  private async createSessionOnWorker(
    workerUrl: string,
    params: { workspaceId: string; ephemeral: boolean; viewport: BrowserViewport; timeZone?: string }
  ): Promise<{
    workerUrl: string;
    sessionId: string;
    wsUrl: string;
    ephemeral: boolean;
    osEgressGuard: boolean;
    chromeVersion: string;
  }> {
    const res = await fetch(`${workerUrl}/sessions`, {
      method: 'POST',
      headers: this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        workspaceId: params.workspaceId,
        ephemeral: params.ephemeral,
        viewport: params.viewport,
        ...(params.timeZone ? { timeZone: params.timeZone } : {}),
      }),
      signal: AbortSignal.timeout(22_000),
    });

    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      sessionId?: string;
      cdpPath?: string;
      ephemeral?: boolean;
      osEgressGuard?: boolean;
      chromeVersion?: string;
      error?: string;
    };

    if (!res.ok || !body.ok || !body.sessionId || !body.cdpPath) {
      throw new Error(body.error || `Browser worker returned HTTP ${res.status}`);
    }

    return {
      workerUrl,
      sessionId: body.sessionId,
      wsUrl: toWebSocketUrl(workerUrl, body.cdpPath),
      ephemeral: Boolean(body.ephemeral),
      osEgressGuard: body.osEgressGuard === true,
      chromeVersion: body.chromeVersion || 'Chrome',
    };
  }

  async createSession(params: {
    workspaceId: string;
    ephemeral: boolean;
    viewport: BrowserViewport;
    timeZone?: string;
  }): Promise<{
    workerUrl: string;
    sessionId: string;
    wsUrl: string;
    ephemeral: boolean;
    osEgressGuard: boolean;
    chromeVersion: string;
  }> {
    const primary = this.getWorkerUrlForWorkspace(params.workspaceId);
    // Ephemeral lookups can safely fail over across other workers in the pool on 503/network errors;
    // persistent profiles stay sticky to their assigned worker so trusted-device profiles remain consistent.
    const candidates = params.ephemeral
      ? [primary, ...this.workerUrls.filter((u) => u !== primary)]
      : [primary];

    let lastErr: unknown = null;
    for (const workerUrl of candidates) {
      try {
        return await this.createSessionOnWorker(workerUrl, params);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'Failed to create browser session'));
  }

  async closeSession(workerUrl: string, sessionId: string): Promise<boolean> {
    try {
      const res = await fetch(`${workerUrl}/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(8_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Fans out profile wipe across ALL configured worker URLs so pool resizing can never leave
   * orphaned persistent profiles behind on another VM. Returns true ONLY if every worker confirmed wipe.
   */
  async wipeProfile(workspaceId: string): Promise<boolean> {
    const results = await Promise.all(
      this.workerUrls.map(async (workerUrl) => {
        try {
          const res = await fetch(`${workerUrl}/profiles/wipe`, {
            method: 'POST',
            headers: this.authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ workspaceId }),
            signal: AbortSignal.timeout(10_000),
          });
          return res.ok;
        } catch {
          return false;
        }
      })
    );
    return results.length > 0 && results.every(Boolean);
  }

  async acquireSession(opts: BrowserSessionAcquireOptions): Promise<AcquiredBrowserSession> {
    const created = await this.createSession({
      workspaceId: opts.workspaceId,
      ephemeral: opts.ephemeral,
      viewport: opts.viewport,
      timeZone: opts.timeZone,
    });

    let browser: Browser | null = null;
    try {
      browser = await chromium.connectOverCDP(created.wsUrl, {
        headers: this.authHeaders(),
        timeout: 15_000,
      });

      const context = browser.contexts()[0] || (await browser.newContext({ viewport: opts.viewport }));
      // Close any stray restored tabs and start from one fresh blank tab so prior screens never flash
      const existingPages = context.pages();
      let page: Page;
      if (existingPages.length > 0) {
        page = existingPages[0];
        for (let i = 1; i < existingPages.length; i++) {
          await existingPages[i].close().catch(() => {});
        }
        if (page.url() !== 'about:blank') {
          await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
        }
      } else {
        page = await context.newPage();
      }
      await page.setViewportSize(opts.viewport).catch(() => {});

      // Only bypass Service Workers via CDP when the worker does NOT have verified Linux kernel iptables egress blocking
      // (on hardened GCE Linux VMs, kernel iptables on UID haven-chrome already blocks private/loopback/metadata traffic from Service Workers too!).
      let swBypassCdp: Awaited<ReturnType<BrowserContext['newCDPSession']>> | null = null;
      if (!created.osEgressGuard) {
        try {
          swBypassCdp = await context.newCDPSession(page);
          await swBypassCdp.send('Network.enable').catch(() => {});
          await swBypassCdp.send('Network.setBypassServiceWorker', { bypass: true }).catch(() => {});
        } catch {
          swBypassCdp = null;
        }
      }

      const persistentProfile = !created.ephemeral;
      let releasePromise: Promise<void> | null = null;

      return {
        kind: 'remote_desktop_vm',
        browser,
        context,
        page,
        persistentProfile,
        osEgressGuard: created.osEgressGuard,
        regionLabel: 'dedicated-desktop-vm',
        isolationLabel: persistentProfile
          ? 'Dedicated private desktop browser · Isolated per account'
          : 'Disappearing private browser · Zero host cookies',
        release: (releaseOpts) => {
          if (releasePromise) return releasePromise;
          releasePromise = (async () => {
            try {
              if (swBypassCdp) {
                await withTimeout(swBypassCdp.detach(), 1000, undefined);
                swBypassCdp = null;
              }
              if (releaseOpts?.wipeCookies) {
                await withTimeout(context.clearCookies(), 3000, undefined);
              }
              if (browser) {
                await withTimeout(browser.close(), 3000, undefined);
              }
            } finally {
              await this.closeSession(created.workerUrl, created.sessionId);
            }
          })();
          return releasePromise;
        },
      };
    } catch (err) {
      if (browser) {
        await withTimeout(browser.close(), 2500, undefined);
      }
      await this.closeSession(created.workerUrl, created.sessionId);
      throw err;
    }
  }
}

/**
 * Shared local Playwright backend (used on Mac dev or as automatic fallback when remote worker is unset).
 * Uses a single-flight launch mutex and closes the Chromium binary once zero contexts remain so
 * workspaces never leak zombie Chromium processes on Cloud Run.
 */
export class LocalPlaywrightBackend {
  private browser: Browser | null = null;
  private launchPromise: Promise<Browser> | null = null;
  private activeContexts = 0;
  private pendingAcquires = 0;

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    if (this.launchPromise) {
      return this.launchPromise;
    }
    const executablePath = findLocalChromeExecutable();
    this.launchPromise = chromium
      .launch({
        headless: true,
        executablePath,
        args: [
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--disable-blink-features=AutomationControlled',
          '--disable-background-networking',
          '--disable-sync',
          '--no-first-run',
        ],
      })
      .then((b) => {
        this.browser = b;
        b.once('disconnected', () => {
          if (this.browser === b) this.browser = null;
        });
        return b;
      })
      .finally(() => {
        this.launchPromise = null;
      });
    return this.launchPromise;
  }

  getActiveContextCount(): number {
    return this.activeContexts;
  }

  hasRunningBrowser(): boolean {
    return Boolean(this.browser && this.browser.isConnected());
  }

  async acquireSession(opts: BrowserSessionAcquireOptions): Promise<AcquiredBrowserSession> {
    // Guard against concurrent release() closing this.browser while we await ensureBrowser()/newContext()!
    this.pendingAcquires += 1;
    let browser: Browser;
    let context: BrowserContext;
    try {
      browser = await this.ensureBrowser();
      const isDarwin = process.platform === 'darwin';
      const chromeVer = browser.version().replace(/^[^0-9]*/, '') || '158.0.0.0';
      // Match native OS platform honestly: never claim macOS or iPhone Safari from a Linux Chromium binary!
      const userAgent = isDarwin
        ? `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`
        : `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;

      context = await browser.newContext({
        viewport: opts.viewport,
        isMobile: opts.viewportMode === 'mobile',
        hasTouch: opts.viewportMode === 'mobile',
        ignoreHTTPSErrors: false,
        serviceWorkers: 'block',
        locale: 'en-US',
        timezoneId: opts.timeZone || 'America/Los_Angeles',
        userAgent,
      });

      this.activeContexts += 1;
    } catch (err) {
      this.pendingAcquires = Math.max(0, this.pendingAcquires - 1);
      if (this.activeContexts === 0 && this.pendingAcquires === 0) {
        await this.closeBrowserIfIdle();
      }
      throw err;
    }
    this.pendingAcquires = Math.max(0, this.pendingAcquires - 1);
    let page: Page;
    try {
      await context
        .addInitScript(() => {
          try {
            Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
          } catch {
            // ignore
          }
        })
        .catch(() => {});
      page = await context.newPage();
    } catch (err) {
      this.activeContexts = Math.max(0, this.activeContexts - 1);
      await context.close().catch(() => {});
      if (this.activeContexts === 0) {
        await this.closeBrowserIfIdle();
      }
      throw err;
    }

    let releasePromise: Promise<void> | null = null;

    return {
      kind: 'local',
      browser,
      context,
      page,
      persistentProfile: false,
      regionLabel: 'local-isolated',
      isolationLabel: 'Disappearing private browser · Zero host cookies',
      release: () => {
        if (releasePromise) return releasePromise;
        releasePromise = (async () => {
          try {
            await withTimeout(context.clearCookies(), 2500, undefined);
            await withTimeout(context.close(), 2500, undefined);
          } finally {
            this.activeContexts = Math.max(0, this.activeContexts - 1);
            if (this.activeContexts === 0) {
              await this.closeBrowserIfIdle();
            }
          }
        })();
        return releasePromise;
      },
    };
  }

  private async closeBrowserIfIdle(): Promise<void> {
    if (this.activeContexts > 0 || this.pendingAcquires > 0 || this.launchPromise) return;
    const b = this.browser;
    this.browser = null;
    if (b && b.isConnected()) {
      await withTimeout(b.close(), 3000, undefined);
    }
  }

  async shutdown(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    this.activeContexts = 0;
    if (b && b.isConnected()) {
      await withTimeout(b.close(), 3000, undefined);
    }
  }
}

export const sharedLocalPlaywrightBackend = new LocalPlaywrightBackend();
