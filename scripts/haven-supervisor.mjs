#!/usr/bin/env node
/**
 * Haven Self-Healing Tunnel & Watchdog Supervisor
 * Managed natively by macOS launchd (com.haven.tunnel.plist).
 *
 * Modes (in priority order):
 * 1. Permanent Named Cloudflare Tunnel (~/.cloudflared/haven-config.yml + HAVEN_PERMANENT_URL in server/.env)
 * 2. Permanent Tailscale Funnel (HAVEN_PERMANENT_URL=https://*.ts.net in server/.env)
 * 3. Self-Healing HTTP/2 Cloudflare Tunnel (auto-publishes live URL to GitHub Pages endpoint.json &
 *    HAVEN_API_BASE_URL whenever a reboot/network switch rotates the quick tunnel!)
 *
 * Continuously health-checks local Haven (:4310), Ollama (:11434), and the public HTTPS URL every 25s,
 * automatically recovering crashed services or zombie tunnels after sleep/Wi-Fi changes.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_ENV_PATH = path.join(REPO_ROOT, 'server', '.env');
const ENDPOINT_JSON_PATH = path.join(REPO_ROOT, 'client', 'public', 'endpoint.json');
const LOG_DIR = path.join(os.homedir(), 'Library', 'Logs', 'Haven');
const STATUS_PATH = path.join(LOG_DIR, 'supervisor-status.json');
const CLOUDFLARED_CONFIG = path.join(os.homedir(), '.cloudflared', 'haven-config.yml');
const CLOUDFLARED_BIN = fs.existsSync('/opt/homebrew/bin/cloudflared')
  ? '/opt/homebrew/bin/cloudflared'
  : '/usr/local/bin/cloudflared';
const GH_BIN = fs.existsSync('/opt/homebrew/bin/gh') ? '/opt/homebrew/bin/gh' : '/usr/local/bin/gh';
const TAILSCALE_BIN = fs.existsSync('/opt/homebrew/bin/tailscale')
  ? '/opt/homebrew/bin/tailscale'
  : fs.existsSync('/Applications/Tailscale.app/Contents/MacOS/Tailscale')
    ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
    : 'tailscale';
const TAILSCALE_SOCKET = path.join(os.homedir(), '.tailscale', 'tailscaled.sock');

function tailscaleArgs(extra) {
  return fs.existsSync(TAILSCALE_SOCKET) ? [`--socket=${TAILSCALE_SOCKET}`, ...extra] : extra;
}

const PORT = Number(process.env.PORT || 4310);
const LOCAL_HEALTH_URL = `http://127.0.0.1:${PORT}/api/health`;
const OLLAMA_HEALTH_URL = 'http://127.0.0.1:11434/api/tags';

fs.mkdirSync(LOG_DIR, { recursive: true });

function log(msg) {
  console.log(`[${new Date().toISOString()}] [haven-supervisor] ${msg}`);
}

function readEnvFile() {
  const map = {};
  if (!fs.existsSync(SERVER_ENV_PATH)) return map;
  for (const line of fs.readFileSync(SERVER_ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) map[m[1]] = m[2].trim();
  }
  return map;
}

function updateServerEnv(updates) {
  const existing = fs.existsSync(SERVER_ENV_PATH) ? fs.readFileSync(SERVER_ENV_PATH, 'utf8') : '';
  const lines = existing ? existing.split(/\r?\n/) : [];
  const pending = new Map(Object.entries(updates));
  const nextLines = lines.map((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && pending.has(m[1])) {
      const val = pending.get(m[1]);
      pending.delete(m[1]);
      return `${m[1]}=${val}`;
    }
    return line;
  });
  for (const [k, v] of pending.entries()) {
    nextLines.push(`${k}=${v}`);
  }
  const out = nextLines.filter((l, i, arr) => i < arr.length - 1 || l.trim() !== '').join('\n') + '\n';
  fs.writeFileSync(SERVER_ENV_PATH, out, { mode: 0o600 });
}

function writeStatus(status) {
  try {
    fs.writeFileSync(STATUS_PATH, JSON.stringify({ ...status, updatedAt: new Date().toISOString() }, null, 2));
  } catch {
    // non-fatal
  }
}

async function checkHttpOk(url, timeoutMs = 6000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

async function kickstartLaunchAgent(label) {
  const uid = process.getuid ? process.getuid() : 501;
  try {
    log(`Kickstarting launchd service gui/${uid}/${label}...`);
    await execFileAsync('/bin/launchctl', ['kickstart', '-k', `gui/${uid}/${label}`], { timeout: 10000 });
  } catch (err) {
    log(`Could not kickstart ${label}: ${err.message}`);
  }
}

let lastPublishedUrl = '';
try {
  if (fs.existsSync(ENDPOINT_JSON_PATH)) {
    const parsed = JSON.parse(fs.readFileSync(ENDPOINT_JSON_PATH, 'utf8'));
    if (parsed?.apiBase) lastPublishedUrl = String(parsed.apiBase).trim().replace(/\/+$/, '');
  }
} catch {
  // ignore
}

async function publishEndpointIfChanged(liveUrl, mode) {
  const cleanUrl = liveUrl.trim().replace(/\/+$/, '');
  if (!cleanUrl) return;
  try {
    updateServerEnv({ PUBLIC_BASE_URL: cleanUrl });
  } catch (err) {
    log(`Failed updating PUBLIC_BASE_URL in server/.env: ${err.message}`);
  }

  if (cleanUrl === lastPublishedUrl) {
    return;
  }

  const payload =
    JSON.stringify(
      {
        apiBase: cleanUrl,
        mode,
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    ) + '\n';

  // Publish live endpoint.json & repo variable directly via GitHub API BEFORE updating local
  // client/public/endpoint.json so a transient offline error never causes supervisor restarts to
  // permanently skip publishing!
  const cleanEnv = { ...process.env };
  delete cleanEnv.GITHUB_TOKEN;
  delete cleanEnv.GH_TOKEN;

  try {
    await execFileAsync(
      GH_BIN,
      ['variable', 'set', 'HAVEN_API_BASE_URL', '--repo', 'MikeBrock03/haven', '--body', cleanUrl],
      { env: cleanEnv, timeout: 15000 }
    );

    let sha = '';
    try {
      const { stdout } = await execFileAsync(
        GH_BIN,
        ['api', 'repos/MikeBrock03/haven/contents/client/public/endpoint.json', '--jq', '.sha'],
        { env: cleanEnv, timeout: 15000 }
      );
      sha = stdout.trim();
    } catch {
      // file may not exist on remote yet
    }

    const args = [
      'api',
      '--method',
      'PUT',
      'repos/MikeBrock03/haven/contents/client/public/endpoint.json',
      '-f',
      `message=Auto-update live Haven backend endpoint (${mode})`,
      '-f',
      `content=${Buffer.from(payload, 'utf8').toString('base64')}`,
    ];
    if (sha) {
      args.push('-f', `sha=${sha}`);
    }
    await execFileAsync(GH_BIN, args, { env: cleanEnv, timeout: 20000 });

    // Only write local endpoint.json & mark lastPublishedUrl AFTER GitHub accepted the update!
    try {
      fs.writeFileSync(ENDPOINT_JSON_PATH, payload, 'utf8');
    } catch (err) {
      log(`Failed writing local endpoint.json: ${err.message}`);
    }
    lastPublishedUrl = cleanUrl;
    log(`Auto-published live endpoint ${cleanUrl} (${mode}) to GitHub Pages!`);
  } catch (err) {
    log(`Warning: Could not auto-publish endpoint.json to GitHub (${err.message}) — will retry on next watchdog tick.`);
  }
}

// Hold lightweight idle-sleep assertion while supervisor runs so Mac doesn't drop friends mid-chat on AC power
let caffeinateProc = null;
try {
  caffeinateProc = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
} catch {
  // ignore
}

let tunnelProc = null;
let currentMode = 'quick_cloudflare';
let currentPublicUrl = '';
let publicFailStreak = 0;
let serverFailStreak = 0;
let ollamaFailStreak = 0;
let ollamaWarmed = false;
let restartingTunnel = false;

function determineMode() {
  const env = readEnvFile();
  const rawPerm = (env.HAVEN_PERMANENT_URL || '').trim().replace(/\/+$/, '');
  const perm = rawPerm && !/^https?:\/\//i.test(rawPerm) ? `https://${rawPerm}` : rawPerm;
  if (perm && fs.existsSync(CLOUDFLARED_CONFIG)) {
    return { mode: 'named_cloudflare', permanentUrl: perm };
  }
  if (perm) {
    try {
      if (/\.ts\.net$/i.test(new URL(perm).hostname)) {
        return { mode: 'tailscale_funnel', permanentUrl: perm };
      }
    } catch {
      // ignore malformed HAVEN_PERMANENT_URL
    }
  }
  return { mode: 'quick_cloudflare', permanentUrl: '' };
}

function stopTunnelChild() {
  if (tunnelProc && !tunnelProc.killed) {
    try {
      tunnelProc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  tunnelProc = null;
}

async function startTunnel() {
  if (restartingTunnel) return;
  restartingTunnel = true;
  try {
    stopTunnelChild();
    publicFailStreak = 0;

    const { mode, permanentUrl } = determineMode();
    currentMode = mode;

    if (mode === 'tailscale_funnel') {
      currentPublicUrl = permanentUrl;
      log(`Ensuring permanent Tailscale Funnel for ${permanentUrl} -> 127.0.0.1:${PORT}`);
      await execFileAsync(TAILSCALE_BIN, tailscaleArgs(['funnel', '--bg', String(PORT)]), { timeout: 15000 }).catch((err) => {
        log(`tailscale funnel error: ${err.message}`);
      });
      await publishEndpointIfChanged(permanentUrl, mode);
      writeStatus({ mode, publicUrl: currentPublicUrl, healthy: true });
      return;
    }

    if (mode === 'named_cloudflare') {
      currentPublicUrl = permanentUrl;
      log(`Starting PERMANENT Named Cloudflare Tunnel (${permanentUrl})...`);
      const child = spawn(
        CLOUDFLARED_BIN,
        ['tunnel', '--config', CLOUDFLARED_CONFIG, '--protocol', 'http2', '--no-autoupdate', 'run'],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      tunnelProc = child;
      child.stderr.on('data', (buf) => {
        const line = buf.toString('utf8').trim();
        if (line && /ERR|Registered tunnel connection|failed/i.test(line)) {
          log(`[cloudflared] ${line.slice(0, 220)}`);
        }
      });
      child.on('exit', (code, sig) => {
        if (tunnelProc === child) {
          log(`Named Cloudflare tunnel exited (code=${code}, sig=${sig}) — restarting in 3s...`);
          tunnelProc = null;
          setTimeout(() => void startTunnel(), 3000);
        }
      });
      await publishEndpointIfChanged(permanentUrl, mode);
      writeStatus({ mode, publicUrl: currentPublicUrl, healthy: true });
      return;
    }

    // Mode 3: Self-healing HTTP/2 Cloudflare Quick Tunnel with auto-publish failover!
    log(`Starting self-healing HTTP/2 Cloudflare Tunnel -> http://127.0.0.1:${PORT}...`);
    const child = spawn(
      CLOUDFLARED_BIN,
      ['tunnel', '--protocol', 'http2', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate'],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    tunnelProc = child;

    const handleOutput = (buf) => {
      const text = buf.toString('utf8');
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m && m[0] !== currentPublicUrl) {
        const nextUrl = m[0];
        currentPublicUrl = nextUrl;
        log(`Tunnel assigned live URL: ${nextUrl}`);
        // Wait for DNS + TLS edge propagation before publishing!
        void (async () => {
          for (let i = 0; i < 15; i++) {
            await new Promise((r) => setTimeout(r, 2000));
            if (currentPublicUrl !== nextUrl) return;
            if (await checkHttpOk(`${nextUrl}/api/health`, 5000)) {
              log(`Verified end-to-end HTTPS health on ${nextUrl}`);
              await publishEndpointIfChanged(nextUrl, 'quick_cloudflare');
              writeStatus({ mode: currentMode, publicUrl: currentPublicUrl, healthy: true });
              return;
            }
          }
          log(`Tunnel ${nextUrl} did not pass health check within 30s — rotating.`);
          if (currentPublicUrl === nextUrl) void startTunnel();
        })();
      }
    };

    child.stdout.on('data', handleOutput);
    child.stderr.on('data', handleOutput);
    child.on('exit', (code, sig) => {
      if (tunnelProc === child) {
        log(`Cloudflare tunnel exited (code=${code}, sig=${sig}) — restarting in 3s...`);
        tunnelProc = null;
        setTimeout(() => void startTunnel(), 3000);
      }
    });
  } finally {
    restartingTunnel = false;
  }
}

async function watchdogTick() {
  const localOk = await checkHttpOk(LOCAL_HEALTH_URL, 4000);
  if (localOk) {
    serverFailStreak = 0;
  } else {
    serverFailStreak++;
    log(`Local Haven health check failed (${serverFailStreak}/3)`);
    if (serverFailStreak >= 3) {
      serverFailStreak = 0;
      await kickstartLaunchAgent('com.haven.server');
    }
  }

  const ollamaOk = await checkHttpOk(OLLAMA_HEALTH_URL, 4000);
  if (ollamaOk) {
    ollamaFailStreak = 0;
    if (!ollamaWarmed) {
      ollamaWarmed = true;
      void fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: process.env.OLLAMA_MODEL || 'qwen2.5:7b', prompt: '', keep_alive: -1 }),
        signal: AbortSignal.timeout(30000),
      }).catch(() => {
        ollamaWarmed = false;
      });
    }
  } else {
    ollamaWarmed = false;
    ollamaFailStreak++;
    log(`Local Ollama health check failed (${ollamaFailStreak}/3)`);
    if (ollamaFailStreak >= 3) {
      ollamaFailStreak = 0;
      await kickstartLaunchAgent('com.haven.ollama');
    }
  }

  let publicOk = false;
  if (currentPublicUrl) {
    publicOk = await checkHttpOk(`${currentPublicUrl}/api/health`, 7000);
    if (publicOk) {
      publicFailStreak = 0;
      // Retry publishing to GitHub automatically if an earlier publish failed while offline!
      if (currentPublicUrl !== lastPublishedUrl) {
        await publishEndpointIfChanged(currentPublicUrl, currentMode);
      }
    } else if (localOk) {
      publicFailStreak++;
      log(`Public tunnel health check failed (${publicFailStreak}/3) on ${currentPublicUrl}`);
      if (publicFailStreak >= 3) {
        publicFailStreak = 0;
        if (currentMode === 'tailscale_funnel') {
          log('Permanent Tailscale Funnel check failed 3x — kickstarting com.haven.tailscaled & re-enabling Funnel!');
          await kickstartLaunchAgent('com.haven.tailscaled');
          await new Promise((r) => setTimeout(r, 3000));
        } else {
          log('Public tunnel appears wedged (e.g. sleep/network change) — auto-restarting tunnel!');
        }
        void startTunnel();
      }
    }
  }

  writeStatus({
    mode: currentMode,
    publicUrl: currentPublicUrl || null,
    localServerHealthy: localOk,
    ollamaHealthy: ollamaOk,
    publicTunnelHealthy: publicOk,
  });
}

// Wait briefly for local Haven server on boot, then start tunnel + 25s continuous watchdog
async function boot() {
  log('Haven supervisor starting...');
  for (let i = 0; i < 15; i++) {
    if (await checkHttpOk(LOCAL_HEALTH_URL, 2000)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  // Pre-warm local Ollama model in GPU memory so first chat message responds in ~2s instead of 20s cold-load!
  void fetch('http://127.0.0.1:11434/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: process.env.OLLAMA_MODEL || 'qwen2.5:7b', prompt: '', keep_alive: -1 }),
    signal: AbortSignal.timeout(30000),
  }).catch(() => {});
  await startTunnel();
  setInterval(() => {
    void watchdogTick();
  }, 25_000);
}

process.on('SIGINT', () => {
  stopTunnelChild();
  if (caffeinateProc) try { caffeinateProc.kill(); } catch {}
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopTunnelChild();
  if (caffeinateProc) try { caffeinateProc.kill(); } catch {}
  process.exit(0);
});

void boot();
