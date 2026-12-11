import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.WORKER_PORT || 8787);
const BIND_HOST = process.env.WORKER_HOST || '0.0.0.0';
const WORKER_SECRET = (process.env.HAVEN_BROWSER_WORKER_SECRET || '').trim();
const PROFILE_SALT = (process.env.HAVEN_PROFILE_SALT || 'haven-profile-v1').trim();
const PROFILES_DIR = path.resolve(process.env.HAVEN_PROFILES_DIR || '/var/lib/haven-browser/profiles');
const EPHEMERAL_DIR = path.resolve(process.env.HAVEN_EPHEMERAL_DIR || '/run/haven-browser/ephemeral');
const RUN_AS_USER = (process.env.CHROME_RUN_AS_USER || '').trim();
const CHROME_LAUNCH_HELPER = process.env.HAVEN_CHROME_LAUNCH || '/usr/local/sbin/haven-chrome-launch';
const XVFB_LAUNCH_HELPER = process.env.HAVEN_XVFB_LAUNCH || '/usr/local/sbin/haven-xvfb-launch';
const CHROME_CTL_HELPER = process.env.HAVEN_CHROME_HELPER || '/usr/local/sbin/haven-chrome-helper';
const DEFAULT_TZ = (process.env.HAVEN_DEFAULT_TZ || 'America/Los_Angeles').trim();
const MAX_SESSIONS = Math.max(1, Number(process.env.MAX_SESSIONS || 10));
const SESSION_IDLE_TTL_MS = Math.max(60_000, Number(process.env.SESSION_IDLE_TTL_MS || 12 * 60_000));
const SESSION_ORPHAN_TTL_MS = Math.max(15_000, Number(process.env.SESSION_ORPHAN_TTL_MS || 90_000));
const SESSION_MAX_AGE_MS = Math.max(120_000, Number(process.env.SESSION_MAX_AGE_MS || 45 * 60_000));
const DISPLAY_MIN = Number(process.env.XVFB_DISPLAY_MIN || 100);
const DISPLAY_MAX = Number(process.env.XVFB_DISPLAY_MAX || 199);
const FORCE_NO_SANDBOX = process.env.CHROME_NO_SANDBOX === '1' || process.env.CHROME_NO_SANDBOX === 'true';
const HEADLESS_FALLBACK = process.env.CHROME_HEADLESS === '1' || process.env.CHROME_HEADLESS === 'true';
const OS_EGRESS_GUARD_ENABLED = process.env.HAVEN_OS_EGRESS_GUARD === '1';
const OS_EGRESS_GUARD_MARKER = '/run/haven-browser/egress-guard.active';

const HOST_PROXY_CONF_PATH = process.env.HAVEN_BROWSER_PROXY_CONF || '/etc/haven-browser-proxy.conf';

function isPublicProxyIp(ip) {
  const clean = String(ip || '').replace(/^\[|\]$/g, '').toLowerCase();
  const ver = net.isIP(clean);
  if (ver === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    if (a === 169 && b === 254) return false; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF protocol / TEST-NET-1
    if (a === 192 && b === 168) return false; // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return false; // benchmark
    if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
    if (a >= 224) return false; // multicast / reserved
    return true;
  }
  if (ver === 6) {
    if (clean === '::' || clean === '::1') return false;
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice(7);
      if (net.isIP(mapped) === 4) return isPublicProxyIp(mapped);
      return false;
    }
    // Block IPv4-compatible ::/96 (e.g. ::a9fe:a9fe, ::7f00:1), NAT64 64:ff9b::/96 & 64:ff9b:1::/48,
    // discard 100::/64, documentation 2001:db8::/32, ULA fc00::/7, link-local fe80::/10, multicast ff00::/8
    if (/^::[0-9a-f]{1,4}(?::[0-9a-f]{1,4})?$/i.test(clean)) return false;
    if (/^(?:0+:){6}/i.test(clean)) return false;
    if (/^64:ff9b(?::1)?:/i.test(clean)) return false;
    if (/^100::/i.test(clean)) return false;
    if (/^2001:db8:/i.test(clean)) return false;
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(clean)) return false;
    return true;
  }
  return false;
}

function sanitizeBrowserProxyUrl(raw) {
  const val = String(raw || '').trim();
  if (!val || /[\s;\u0000-\u001f\u007f]/.test(val)) return '';
  try {
    const u = new URL(val);
    if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(u.protocol)) return '';
    // Never accept inline credentials (leaks in /proc/<pid>/cmdline and breaks Chromium --proxy-server auth)
    if (u.username || u.password) return '';
    // Reject paths, queries, or hashes (Chrome --proxy-server expects scheme://host[:port] only)
    if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return '';
    const rawHost = u.hostname.toLowerCase().replace(/\.+$/, '');
    const bareHost = rawHost.replace(/^\[|\]$/g, '');
    if (!bareHost) return '';
    if (
      bareHost === 'localhost' ||
      bareHost.endsWith('.localhost') ||
      bareHost.endsWith('.local') ||
      bareHost.endsWith('.internal') ||
      bareHost.endsWith('.home.arpa') ||
      bareHost === 'metadata.google.internal'
    ) {
      return '';
    }
    const ipVer = net.isIP(bareHost);
    if (ipVer !== 0) {
      if (!isPublicProxyIp(bareHost)) return '';
    } else if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(bareHost)) {
      return '';
    }
    if (u.port) {
      const p = Number(u.port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) return '';
    }
    const hostPart = ipVer === 6 ? `[${bareHost}]` : bareHost;
    return `${u.protocol}//${hostPart}${u.port ? `:${u.port}` : ''}`;
  } catch {
    return '';
  }
}

const BROWSER_PROXY_URL = sanitizeBrowserProxyUrl(process.env.HAVEN_BROWSER_PROXY_URL);
if (RUN_AS_USER && process.env.HAVEN_BROWSER_PROXY_URL) {
  console.warn(
    '[BrowserWorker] Ignoring HAVEN_BROWSER_PROXY_URL in isolated RUN_AS_USER mode — configure /etc/haven-browser-proxy.conf instead.'
  );
}

function hasHostProxyConfigured() {
  // In isolated RUN_AS_USER mode, haven-chrome-launch ONLY reads /etc/haven-browser-proxy.conf (never env),
  // so only check BROWSER_PROXY_URL when launching Chrome directly (!RUN_AS_USER).
  if (!RUN_AS_USER && BROWSER_PROXY_URL) return true;
  try {
    if (!fs.existsSync(HOST_PROXY_CONF_PATH)) return false;
    const line = fs
      .readFileSync(HOST_PROXY_CONF_PATH, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    return Boolean(line);
  } catch {
    // Fail-closed: if proxy conf exists but cannot be inspected, assume proxy may be active
    return fs.existsSync(HOST_PROXY_CONF_PATH);
  }
}

function isOsEgressGuardActive() {
  // CRITICAL SSRF DEFENSE (P0-1): When Chrome uses an upstream proxy (--proxy-server=...), kernel OUTPUT
  // iptables rules only see the public proxy IP — NOT the tunneled inner destination! Return false so
  // Playwright keeps context.route + routeWebSocket + Service-Worker SSRF filtering active!
  if (hasHostProxyConfigured()) {
    return false;
  }
  if (process.platform !== 'linux' || RUN_AS_USER !== 'haven-chrome' || !OS_EGRESS_GUARD_ENABLED) {
    return false;
  }
  try {
    const st = fs.lstatSync(OS_EGRESS_GUARD_MARKER);
    if (!st.isFile() || st.uid !== 0) return false;
    const raw = fs.readFileSync(OS_EGRESS_GUARD_MARKER, 'utf8').trim();
    return /^uid=\d+$/.test(raw);
  } catch {
    return false;
  }
}

if (WORKER_SECRET.length < 24) {
  console.error('[BrowserWorker] FATAL: HAVEN_BROWSER_WORKER_SECRET must be set (>= 24 chars).');
  process.exit(1);
}

const SECRET_DIGEST = crypto.createHash('sha256').update(WORKER_SECRET).digest();

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const CHROME_BIN = findChromeBinary();
if (!CHROME_BIN) {
  console.error('[BrowserWorker] FATAL: Could not find Google Chrome binary.');
  process.exit(1);
}

if (!RUN_AS_USER) {
  fs.mkdirSync(PROFILES_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(EPHEMERAL_DIR, { recursive: true, mode: 0o700 });
}

function isAuthorizedHeader(authHeader) {
  if (!authHeader || typeof authHeader !== 'string') return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const tokenDigest = crypto.createHash('sha256').update(match[1].trim()).digest();
  return crypto.timingSafeEqual(tokenDigest, SECRET_DIGEST);
}

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isLoopbackHostHeader(host) {
  if (!host || typeof host !== 'string') return false;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host.trim());
}

function safeParseRequestUrl(rawUrl) {
  try {
    return new URL(rawUrl || '/', 'http://localhost');
  } catch {
    return null;
  }
}

function sanitizeTimeZone(rawTz) {
  const candidate = String(rawTz || DEFAULT_TZ).trim();
  if (/^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(candidate)) {
    return candidate;
  }
  return DEFAULT_TZ;
}

function workspaceProfileHash(workspaceId) {
  return crypto.createHash('sha256').update(`${PROFILE_SALT}:${String(workspaceId)}`).digest('hex').slice(0, 32);
}

async function runHelper(args) {
  if (!RUN_AS_USER) {
    throw new Error('runHelper called without CHROME_RUN_AS_USER');
  }
  await execFileAsync('sudo', ['-n', '-u', RUN_AS_USER, CHROME_CTL_HELPER, ...args], {
    timeout: 15_000,
  });
}

async function ensureProfileDir(kind, name) {
  if (RUN_AS_USER) {
    await runHelper(['mkdir', kind, name]);
    return path.join(kind === 'profiles' ? PROFILES_DIR : EPHEMERAL_DIR, name);
  }
  const base = kind === 'profiles' ? PROFILES_DIR : EPHEMERAL_DIR;
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

async function cleanProfileLocks(kind, name) {
  if (RUN_AS_USER) {
    await runHelper(['clean-locks', kind, name]).catch(() => {});
    return;
  }
  const base = kind === 'profiles' ? PROFILES_DIR : EPHEMERAL_DIR;
  const dir = path.join(base, name);
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      fs.rmSync(path.join(dir, f), { force: true });
    } catch {
      // ignore
    }
  }
}

async function wipeProfileDir(kind, name) {
  if (RUN_AS_USER) {
    await runHelper(['wipe', kind, name]);
    return true;
  }
  const base = kind === 'profiles' ? PROFILES_DIR : EPHEMERAL_DIR;
  const dir = path.join(base, name);
  const existed = fs.existsSync(dir);
  if (existed) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return existed;
}

async function pruneStaleEphemeralOnStartup() {
  try {
    if (RUN_AS_USER) {
      await runHelper(['prune-ephemeral']);
      return;
    }
    if (fs.existsSync(EPHEMERAL_DIR)) {
      for (const entry of fs.readdirSync(EPHEMERAL_DIR)) {
        if (entry.startsWith('sess-') || entry.startsWith('xvfb-')) {
          fs.rmSync(path.join(EPHEMERAL_DIR, entry), { recursive: true, force: true });
        }
      }
    }
  } catch (err) {
    console.warn('[BrowserWorker] Startup ephemeral prune warning:', err?.message || err);
  }
}

/** @type {Map<string, any>} */
const sessions = new Map();
/** @type {Set<number>} */
const usedDisplays = new Set();
/** @type {Map<string, Promise<void>>} */
const workspaceLocks = new Map();
let reservedSlots = 0;

function withWorkspaceLock(key, fn) {
  const prev = workspaceLocks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  workspaceLocks.set(key, chained);
  return prev
    .catch(() => {})
    .then(fn)
    .finally(() => {
      release();
      if (workspaceLocks.get(key) === chained) {
        workspaceLocks.delete(key);
      }
    });
}

function allocateDisplay() {
  for (let d = DISPLAY_MIN; d <= DISPLAY_MAX; d++) {
    if (usedDisplays.has(d)) continue;
    if (fs.existsSync(`/tmp/.X11-unix/X${d}`) || fs.existsSync(`/tmp/.X${d}-lock`)) continue;
    usedDisplays.add(d);
    return d;
  }
  return null;
}

function isProcAlive(proc) {
  return Boolean(proc && proc.exitCode === null && proc.signalCode === null);
}

async function terminateProcessGroup(proc, helperKillArgs, graceMs = 3000) {
  if (!isProcAlive(proc)) return;

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    proc.once('exit', finish);

    const sendSig = async (sig) => {
      if (RUN_AS_USER && helperKillArgs) {
        await runHelper([...helperKillArgs, sig]).catch(() => {});
      } else if (proc.pid) {
        try {
          process.kill(-proc.pid, sig === 'KILL' ? 'SIGKILL' : 'SIGTERM');
        } catch {
          try {
            proc.kill(sig === 'KILL' ? 'SIGKILL' : 'SIGTERM');
          } catch {
            // already dead
          }
        }
      }
    };

    void sendSig('TERM');

    const timer = setTimeout(async () => {
      if (isProcAlive(proc)) {
        await sendSig('KILL');
      }
      setTimeout(finish, 400);
    }, graceMs);
  });
}

/**
 * Starts a dedicated isolated per-session Xvfb with unique MIT-MAGIC-COOKIE-1 Xauthority
 * (NO -ac flag and NO shared clipboard/display across workspaces!).
 */
async function startIsolatedXvfb(sessionId, displayNum, width, height) {
  if (HEADLESS_FALLBACK) return null;
  const xRunName = `xvfb-${sessionId}`;

  if (RUN_AS_USER) {
    await ensureProfileDir('ephemeral', xRunName);
    const proc = spawn(
      'sudo',
      ['-n', '-u', RUN_AS_USER, XVFB_LAUNCH_HELPER, String(displayNum), String(width), String(height), xRunName],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    let spawnErr = null;
    proc.on('error', (err) => {
      spawnErr = err;
    });
    let errTail = '';
    proc.stderr?.on('data', (c) => {
      errTail = (errTail + c.toString('utf8')).slice(-400);
    });
    const xSocket = `/tmp/.X11-unix/X${displayNum}`;
    const start = Date.now();
    while (Date.now() - start < 5000) {
      if (spawnErr) {
        throw new Error(`Isolated Xvfb :${displayNum} spawn failed: ${spawnErr.message}`);
      }
      if (!isProcAlive(proc)) {
        throw new Error(`Isolated Xvfb :${displayNum} exited during boot (${errTail.trim()})`);
      }
      if (fs.existsSync(xSocket)) {
        // Re-verify process survived socket check so a colliding display never passes!
        await new Promise((r) => setTimeout(r, 60));
        if (!isProcAlive(proc) || spawnErr) {
          throw new Error(`Isolated Xvfb :${displayNum} collided/exited (${errTail.trim()})`);
        }
        return { displayNum, xRunName, proc };
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    await terminateProcessGroup(proc, ['kill-xvfb', xRunName], 1000);
    await wipeProfileDir('ephemeral', xRunName).catch(() => {});
    throw new Error(`Timed out waiting for isolated Xvfb :${displayNum}`);
  }

  // Direct local Linux mode (no RUN_AS_USER): create isolated Xauthority + Xvfb without -ac
  const xRunDir = await ensureProfileDir('ephemeral', xRunName);
  const xauthFile = path.join(xRunDir, 'Xauthority');
  const cookie = crypto.randomBytes(16).toString('hex');
  await execFileAsync('xauth', ['-f', xauthFile, 'add', `:${displayNum}`, '.', cookie]).catch(() => {});
  const proc = spawn(
    'Xvfb',
    [`:${displayNum}`, '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp', ...(fs.existsSync(xauthFile) ? ['-auth', xauthFile] : [])],
    { detached: true, stdio: ['ignore', 'ignore', 'pipe'] }
  );
  let spawnErr = null;
  proc.on('error', (err) => {
    spawnErr = err;
  });
  const xSocket = `/tmp/.X11-unix/X${displayNum}`;
  const start = Date.now();
  while (Date.now() - start < 5000) {
    if (spawnErr) {
      throw new Error(`Local Xvfb :${displayNum} spawn failed: ${spawnErr.message}`);
    }
    if (!isProcAlive(proc)) {
      throw new Error(`Local Xvfb :${displayNum} failed to start`);
    }
    if (fs.existsSync(xSocket)) {
      await new Promise((r) => setTimeout(r, 60));
      if (!isProcAlive(proc) || spawnErr) {
        throw new Error(`Local Xvfb :${displayNum} collided/exited`);
      }
      return { displayNum, xRunName, xauthFile, proc };
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  await terminateProcessGroup(proc, null, 1000);
  await wipeProfileDir('ephemeral', xRunName).catch(() => {});
  throw new Error(`Timed out waiting for local Xvfb :${displayNum}`);
}

/**
 * Sets up Chrome --remote-debugging-pipe (FD 3 write / FD 4 read, NUL-delimited JSON-RPC).
 * Zero loopback CDP TCP ports are opened!
 */
const MAX_PIPE_BUFFER_BYTES = 64 * 1024 * 1024;

function attachCdpPipe(proc, onBrokenPipe) {
  const writeStream = proc.stdio[3];
  const readStream = proc.stdio[4];
  if (!writeStream || !readStream) {
    throw new Error('Chrome debugging pipe stdio FDs 3/4 unavailable');
  }

  let buffer = Buffer.alloc(0);
  let pipeBroken = false;
  /** @type {Set<(msg: string) => void>} */
  const listeners = new Set();
  /** @type {Set<(err: Error) => void>} */
  const errorListeners = new Set();

  const handlePipeFailure = (err) => {
    if (pipeBroken) return;
    pipeBroken = true;
    buffer = Buffer.alloc(0);
    const e = err instanceof Error ? err : new Error(String(err || 'Chrome CDP pipe broken'));
    for (const fn of errorListeners) {
      try {
        fn(e);
      } catch {
        // ignore
      }
    }
    if (onBrokenPipe) {
      try {
        onBrokenPipe(e);
      } catch {
        // ignore
      }
    }
  };

  // Prevent unhandled EPIPE / stream 'error' events from crashing the multi-tenant worker daemon!
  writeStream.on('error', handlePipeFailure);
  readStream.on('error', handlePipeFailure);
  writeStream.on('close', () => handlePipeFailure(new Error('Chrome CDP write pipe closed')));
  readStream.on('close', () => handlePipeFailure(new Error('Chrome CDP read pipe closed')));

  readStream.on('data', (chunk) => {
    if (pipeBroken) return;
    if (buffer.length + chunk.length > MAX_PIPE_BUFFER_BYTES) {
      handlePipeFailure(new Error('Chrome CDP frame exceeded 64MB buffer cap'));
      return;
    }
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    let nulIdx = buffer.indexOf(0);
    while (nulIdx !== -1) {
      const msgStr = buffer.subarray(0, nulIdx).toString('utf8');
      buffer = buffer.subarray(nulIdx + 1);
      if (msgStr) {
        for (const fn of listeners) {
          try {
            fn(msgStr);
          } catch {
            // ignore listener errors
          }
        }
      }
      nulIdx = buffer.indexOf(0);
    }
  });

  const sendRaw = (jsonStr) => {
    if (pipeBroken || writeStream.destroyed || !writeStream.writable) return false;
    if (typeof jsonStr !== 'string' || jsonStr.includes('\0')) return false;
    try {
      writeStream.write(jsonStr + '\0', 'utf8');
      return true;
    } catch (err) {
      handlePipeFailure(err);
      return false;
    }
  };

  const probeVersion = (timeoutMs = 15_000) =>
    new Promise((resolve, reject) => {
      const probeId = 900_000_001;
      let settled = false;
      const done = (err, res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        listeners.delete(onMsg);
        errorListeners.delete(onPipeErr);
        proc.off('exit', onExit);
        proc.off('error', onProcErr);
        if (err) reject(err);
        else resolve(res);
      };
      const onExit = (code) => done(new Error(`Chrome exited prematurely during boot (code ${code})`));
      const onProcErr = (err) => done(new Error(`Chrome spawn error: ${err.message}`));
      const onPipeErr = (err) => done(err);
      const onMsg = (msgStr) => {
        try {
          const parsed = JSON.parse(msgStr);
          if (parsed && parsed.id === probeId) {
            if (parsed.error) done(new Error(parsed.error.message || 'Browser.getVersion failed'));
            else done(null, parsed.result || {});
          }
        } catch {
          // ignore non-matching frames
        }
      };
      const timer = setTimeout(() => done(new Error('Timed out waiting for Chrome CDP pipe ready')), timeoutMs);
      listeners.add(onMsg);
      errorListeners.add(onPipeErr);
      proc.once('exit', onExit);
      proc.once('error', onProcErr);
      if (!sendRaw(JSON.stringify({ id: probeId, method: 'Browser.getVersion', params: {} }))) {
        done(new Error('Failed to write Browser.getVersion to Chrome CDP pipe'));
      }
    });

  return {
    sendRaw,
    onMessage: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    probeVersion,
    destroy: () => {
      pipeBroken = true;
      listeners.clear();
      errorListeners.clear();
      buffer = Buffer.alloc(0);
      try {
        writeStream.destroy();
      } catch {
        // ignore
      }
      try {
        readStream.destroy();
      } catch {
        // ignore
      }
    },
  };
}

async function closeSession(sessionId, reason = 'closed') {
  const session = sessions.get(sessionId);
  if (!session) return false;
  if (session.closingPromise) return session.closingPromise;

  session.closingPromise = (async () => {
    try {
      for (const sock of session.clientSockets) {
        try {
          if (sock.readyState === WebSocket.CONNECTING) sock.terminate();
          else sock.close(1000, reason);
        } catch {
          // ignore
        }
      }
      session.clientSockets.clear();

      session.pipe.destroy();

      await terminateProcessGroup(
        session.proc,
        ['kill-chrome', session.profileKind, session.profileName],
        3000
      );

      if (session.xvfb) {
        await terminateProcessGroup(
          session.xvfb.proc,
          ['kill-xvfb', session.xvfb.xRunName],
          1500
        );
        await wipeProfileDir('ephemeral', session.xvfb.xRunName).catch(() => {});
        usedDisplays.delete(session.xvfb.displayNum);
      }

      if (session.ephemeral) {
        await wipeProfileDir('ephemeral', session.profileName).catch(() => {});
      }
    } finally {
      // Keep session in map until Chrome process group & cleanup have completely exited!
      sessions.delete(sessionId);
    }
    console.log(
      `[BrowserWorker] Closed session ${sessionId} (${session.ephemeral ? 'ephemeral' : 'persistent'}, reason=${reason}, active=${sessions.size})`
    );
    return true;
  })();

  return session.closingPromise;
}

async function createSession({ workspaceId, ephemeral = false, viewport, timeZone }) {
  const isEphemeral = Boolean(ephemeral);
  const rawWs = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!isEphemeral && !rawWs) {
    const err = new Error('workspaceId is required for persistent browser sessions.');
    err.statusCode = 400;
    throw err;
  }
  const cleanWs = (rawWs || `ephemeral-${crypto.randomUUID()}`).slice(0, 128);
  const wsHash = workspaceProfileHash(cleanWs);
  const lockKey = isEphemeral ? `ephemeral:${crypto.randomUUID()}` : `ws:${wsHash}`;

  return withWorkspaceLock(lockKey, async () => {
    // For persistent desktop profiles, close (or await closing of) any prior session for this workspace FIRST!
    if (!isEphemeral) {
      const existingForWs = Array.from(sessions.values()).filter(
        (s) => !s.ephemeral && s.workspaceHash === wsHash
      );
      for (const old of existingForWs) {
        await closeSession(old.sessionId, 'replaced_by_new_session');
      }
    }

    // Only evict ORPHANED sessions (zero connected clients for >= 15s so freshly created sessions
    // completing their initial CDP WebSocket handshake are NEVER evicted!), preferring ephemeral first.
    if (sessions.size + reservedSlots >= MAX_SESSIONS) {
      const evictNow = Date.now();
      const orphanCandidates = Array.from(sessions.values())
        .filter(
          (s) =>
            !s.closingPromise &&
            s.clientSockets.size === 0 &&
            evictNow - (s.lastDisconnectedAt || s.createdAt) >= 15_000
        )
        .sort((a, b) => {
          if (a.ephemeral !== b.ephemeral) return a.ephemeral ? -1 : 1;
          return a.lastActivityAt - b.lastActivityAt;
        });
      if (orphanCandidates.length > 0) {
        await closeSession(orphanCandidates[0].sessionId, 'evicted_orphan_capacity');
      }
    }

    if (sessions.size + reservedSlots >= MAX_SESSIONS) {
      const err = new Error('Browser worker is at maximum active capacity — please retry in a moment.');
      err.statusCode = 503;
      throw err;
    }

    // Reserve slot synchronously BEFORE async spawn so concurrent bursts cannot OOM the VM!
    reservedSlots += 1;
    let slotTransferred = false;
    let xvfb = null;
    let proc = null;
    let pipe = null;
    const sessionId = `sess-${crypto.randomBytes(12).toString('hex')}`;
    const profileKind = isEphemeral ? 'ephemeral' : 'profiles';
    const profileName = isEphemeral ? sessionId : wsHash;
    const tz = sanitizeTimeZone(timeZone);

    try {
      const profileDir = await ensureProfileDir(profileKind, profileName);
      if (!isEphemeral) {
        await cleanProfileLocks(profileKind, profileName);
      }

      const width = Math.max(360, Math.min(1920, Number(viewport?.width) || 1280));
      const height = Math.max(500, Math.min(1200, Number(viewport?.height) || 800));

      if (!HEADLESS_FALLBACK) {
        const displayNum = allocateDisplay();
        if (displayNum === null) {
          const err = new Error('No free isolated X11 display available.');
          err.statusCode = 503;
          throw err;
        }
        try {
          xvfb = await startIsolatedXvfb(sessionId, displayNum, width, height);
        } catch (xErr) {
          usedDisplays.delete(displayNum);
          throw xErr;
        }
      }

      if (RUN_AS_USER) {
        proc = spawn(
          'sudo',
          [
            '-n',
            '-C',
            '5',
            '-u',
            RUN_AS_USER,
            CHROME_LAUNCH_HELPER,
            profileKind,
            profileName,
            String(xvfb ? xvfb.displayNum : 0),
            xvfb ? xvfb.xRunName : 'none',
            String(width),
            String(height),
            tz,
            HEADLESS_FALLBACK ? '1' : '0',
            FORCE_NO_SANDBOX ? '1' : '0',
          ],
          {
            stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
          }
        );
      } else {
        const args = [
          `--user-data-dir=${profileDir}`,
          '--remote-debugging-pipe',
          '--no-first-run',
          '--no-default-browser-check',
          '--no-restore-session-state',
          '--disable-session-crashed-bubble',
          '--disable-infobars',
          '--disable-dev-shm-usage',
          '--disable-background-networking',
          '--disable-sync',
          '--disable-translate',
          '--disable-features=TranslateUI',
          '--disable-blink-features=AutomationControlled',
          '--password-store=basic',
          '--use-mock-keychain',
          `--window-size=${width},${height}`,
        ];
        if (FORCE_NO_SANDBOX) args.push('--no-sandbox');
        if (HEADLESS_FALLBACK) args.push('--headless=new');
        if (BROWSER_PROXY_URL) args.push(`--proxy-server=${BROWSER_PROXY_URL}`);
        args.push('about:blank');

        const childEnv = {
          PATH: process.env.PATH || '/usr/bin:/bin',
          HOME: profileDir,
          XDG_CONFIG_HOME: path.join(profileDir, '.config'),
          XDG_CACHE_HOME: path.join(profileDir, '.cache'),
          TZ: tz,
          LANG: 'en_US.UTF-8',
          ...(xvfb ? { DISPLAY: `:${xvfb.displayNum}` } : {}),
          ...(xvfb?.xauthFile ? { XAUTHORITY: xvfb.xauthFile } : {}),
        };

        proc = spawn(CHROME_BIN, args, {
          env: childEnv,
          detached: true,
          stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
        });
      }

      // Prevent unhandled ChildProcess 'error' events (ENOENT/EAGAIN) from crashing the worker daemon
      proc.on('error', (spawnErr) => {
        console.error(`[BrowserWorker] Chrome spawn error for ${sessionId}:`, spawnErr.message);
      });

      let stderrTail = '';
      proc.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });

      try {
        pipe = attachCdpPipe(proc, () => {
          if (sessions.has(sessionId) && !sessions.get(sessionId)?.closingPromise) {
            void closeSession(sessionId, 'cdp_pipe_broken');
          }
        });
        var versionInfo = await pipe.probeVersion(15_000);
      } catch (probeErr) {
        const detail = stderrTail.trim() ? ` (${stderrTail.trim().slice(-240)})` : '';
        throw new Error(`${probeErr instanceof Error ? probeErr.message : String(probeErr)}${detail}`);
      }

      const now = Date.now();
      const session = {
        sessionId,
        workspaceHash: wsHash,
        ephemeral: isEphemeral,
        profileKind,
        profileName,
        profileDir,
        xvfb,
        proc,
        pipe,
        chromeVersion: versionInfo.product || 'Chrome',
        userAgent: versionInfo.userAgent || '',
        createdAt: now,
        lastActivityAt: now,
        lastDisconnectedAt: now,
        clientSockets: new Set(),
        closingPromise: null,
      };

      // Broadcast CDP events/responses from Chrome FD 4 to active WebSocket client(s)
      pipe.onMessage((msgStr) => {
        session.lastActivityAt = Date.now();
        for (const ws of session.clientSockets) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(msgStr);
          }
        }
      });

      sessions.set(sessionId, session);
      slotTransferred = true;
      reservedSlots = Math.max(0, reservedSlots - 1);

      proc.once('exit', () => {
        if (sessions.has(sessionId) && !session.closingPromise) {
          void closeSession(sessionId, 'chrome_exited');
        }
      });

      console.log(
        `[BrowserWorker] Started session ${sessionId} (${isEphemeral ? 'ephemeral' : 'persistent'}, transport=pipe, active=${sessions.size})`
      );
      return {
        ok: true,
        sessionId,
        cdpPath: `/cdp/${sessionId}`,
        chromeVersion: session.chromeVersion,
        ephemeral: session.ephemeral,
        osEgressGuard: isOsEgressGuardActive(),
      };
    } catch (err) {
      if (pipe) pipe.destroy();
      if (proc) {
        await terminateProcessGroup(proc, ['kill-chrome', profileKind, profileName], 1500);
      }
      if (xvfb) {
        await terminateProcessGroup(xvfb.proc, ['kill-xvfb', xvfb.xRunName], 1000);
        await wipeProfileDir('ephemeral', xvfb.xRunName).catch(() => {});
        usedDisplays.delete(xvfb.displayNum);
      }
      if (isEphemeral) {
        await wipeProfileDir('ephemeral', profileName).catch(() => {});
      }
      throw err;
    } finally {
      if (!slotTransferred) {
        reservedSlots = Math.max(0, reservedSlots - 1);
      }
    }
  });
}

async function wipeWorkspaceProfile(workspaceId) {
  const cleanWs = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!cleanWs) return { ok: false, error: 'workspaceId required' };
  const wsHash = workspaceProfileHash(cleanWs);
  return withWorkspaceLock(`ws:${wsHash}`, async () => {
    const matching = Array.from(sessions.values()).filter((s) => s.workspaceHash === wsHash);
    for (const s of matching) {
      await closeSession(s.sessionId, 'profile_wiped');
    }
    const existed = await wipeProfileDir('profiles', wsHash);
    console.log(`[BrowserWorker] Wiped profile ${wsHash.slice(0, 8)}… (existed=${existed})`);
    return { ok: true, wiped: true, existed };
  });
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON body must be an object'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  const url = safeParseRequestUrl(req.url);
  if (!url) {
    sendJson(res, 400, { ok: false, error: 'Malformed request URL' });
    return;
  }

  // Strictly loopback + valid Host header health probe for systemd / local diagnostics
  if (
    method === 'GET' &&
    url.pathname === '/healthz' &&
    isLoopbackAddress(req.socket.remoteAddress) &&
    isLoopbackHostHeader(req.headers.host)
  ) {
    sendJson(res, 200, { ok: true, activeSessions: sessions.size });
    return;
  }

  if (!isAuthorizedHeader(req.headers.authorization)) {
    sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    return;
  }

  try {
    if (method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        activeSessions: sessions.size,
        reservedSlots,
        maxSessions: MAX_SESSIONS,
        uptimeSec: Math.round(process.uptime()),
        freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
        totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
        chromeBinary: path.basename(CHROME_BIN),
        headful: !HEADLESS_FALLBACK,
        isolatedUser: Boolean(RUN_AS_USER),
        osEgressGuard: isOsEgressGuardActive(),
        egressProxyConfigured: hasHostProxyConfigured(),
        cdpTransport: 'pipe',
      });
      return;
    }

    if (method === 'POST' && url.pathname === '/sessions') {
      const body = await readJsonBody(req);
      const result = await createSession({
        workspaceId: body.workspaceId,
        ephemeral: Boolean(body.ephemeral),
        viewport: body.viewport,
        timeZone: body.timeZone,
      });
      sendJson(res, 201, result);
      return;
    }

    const sessionMatch = url.pathname.match(/^\/sessions\/([a-zA-Z0-9_-]+)$/);
    if (method === 'DELETE' && sessionMatch) {
      const closed = await closeSession(sessionMatch[1], 'client_requested');
      sendJson(res, 200, { ok: true, closed });
      return;
    }

    if (method === 'POST' && url.pathname === '/profiles/wipe') {
      const body = await readJsonBody(req);
      const result = await wipeWorkspaceProfile(body.workspaceId);
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    const code = Number(err?.statusCode) || 500;
    console.error(`[BrowserWorker] ${method} ${url.pathname} error:`, err?.message || err);
    sendJson(res, code, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

// Authenticated WebSocket CDP bridge directly over Chrome stdio FDs 3/4 (--remote-debugging-pipe)
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = safeParseRequestUrl(req.url);
  if (!url) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  const match = url.pathname.match(/^\/cdp\/([a-zA-Z0-9_-]+)$/);
  if (!match) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  if (!isAuthorizedHeader(req.headers.authorization)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  const sessionId = match[1];
  const initialSession = sessions.get(sessionId);
  if (!initialSession || initialSession.closingPromise) {
    socket.write('HTTP/1.1 404 Session Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (clientWs) => {
    // Re-check inside handleUpgrade callback in case closeSession started concurrently!
    const session = sessions.get(sessionId);
    if (!session || session.closingPromise) {
      clientWs.close(1001, 'Session closed');
      return;
    }

    clientWs.isAlive = true;
    session.lastActivityAt = Date.now();
    session.clientSockets.add(clientWs);

    clientWs.on('pong', () => {
      clientWs.isAlive = true;
      session.lastActivityAt = Date.now();
    });

    clientWs.on('message', (data) => {
      session.lastActivityAt = Date.now();
      const text = typeof data === 'string' ? data : data.toString('utf8');
      if (!session.pipe.sendRaw(text)) {
        clientWs.close(1011, 'Chrome debugging pipe closed');
      }
    });

    const detach = () => {
      session.clientSockets.delete(clientWs);
      if (session.clientSockets.size === 0) {
        session.lastDisconnectedAt = Date.now();
      }
    };

    clientWs.on('close', detach);
    clientWs.on('error', detach);
  });
});

// WebSocket ping/pong liveness heartbeat (detects crashed Cloud Run instances within ~60s!)
const heartbeat = setInterval(() => {
  for (const session of sessions.values()) {
    for (const ws of Array.from(session.clientSockets)) {
      if (ws.isAlive === false) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        session.clientSockets.delete(ws);
        if (session.clientSockets.size === 0) {
          session.lastDisconnectedAt = Date.now();
        }
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // ignore
      }
    }
  }
}, 30_000);
heartbeat.unref();

// Orphan, idle & max-age session reaper
const reaper = setInterval(() => {
  const now = Date.now();
  for (const session of Array.from(sessions.values())) {
    if (session.closingPromise) continue;
    const idleMs = now - session.lastActivityAt;
    const ageMs = now - session.createdAt;
    const orphanMs = session.clientSockets.size === 0 ? now - (session.lastDisconnectedAt || session.createdAt) : 0;
    if (orphanMs > SESSION_ORPHAN_TTL_MS) {
      void closeSession(session.sessionId, 'orphan_disconnected_timeout');
    } else if (idleMs > SESSION_IDLE_TTL_MS) {
      void closeSession(session.sessionId, 'idle_timeout');
    } else if (ageMs > SESSION_MAX_AGE_MS) {
      void closeSession(session.sessionId, 'max_age_timeout');
    }
  }
}, 15_000);
reaper.unref();

async function gracefulShutdown(signal) {
  console.log(`[BrowserWorker] Received ${signal} — closing ${sessions.size} active session(s)...`);
  clearInterval(heartbeat);
  clearInterval(reaper);
  await Promise.allSettled(Array.from(sessions.keys()).map((id) => closeSession(id, 'worker_shutdown')));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 4000).unref();
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));

await pruneStaleEphemeralOnStartup();

server.listen(PORT, BIND_HOST, () => {
  console.log(
    `[BrowserWorker] Listening on ${BIND_HOST}:${PORT} | chrome=${CHROME_BIN} | transport=pipe | headful=${!HEADLESS_FALLBACK} | runAs=${RUN_AS_USER || 'self'} | maxSessions=${MAX_SESSIONS}`
  );
});
