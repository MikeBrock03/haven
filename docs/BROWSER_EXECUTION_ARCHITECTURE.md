# Haven — Website-Native Browser Execution Architecture

*Track A Deep Dive · Created November 30, 2026*

## 1. Guiding Principle
Haven should operate on real websites **the same way a person does** — navigating portals, filling order tickets, staging Buy/Sell trades, booking travel, and handling errands — **not just hunting for third-party APIs**.

Official connectors (Google OAuth, Plaid) are great for instant read-only visibility and background sync, but real-world agency (e.g., staging a Buy/Sell order on Vanguard, which has **no** third-party trading API anywhere) requires driving the live website cleanly with mandatory Yes/No human confirmation before final submission.

---

## 2. What Already Works Today (Verified in `b0a8b40`)
- **Full Buy & Sell Trade Staging Engine (`vmManager.ts`, `agentOrchestrator.ts`, `llmProviders.ts`):**
  - Shadow DOM + light DOM extraction (`44` prioritized form/action controls, ARIA `tab`/`radio`/`option`/`combobox`/`switch`, safe `label.htmlFor` lookup, active `selected` state, cross-step `[data-haven-idx]` cleanup).
  - Strict ~1ms dropdown account selector (normalizes `···4321` vs `...4321`, skips blank/disabled placeholders, enforces digit-mask safety so `···9999` never silently selects `···1122`).
  - 14-step action budget, bounded anti-laziness guard, safe auto-advance of non-executing `"Preview Order"` / `"Review Order"` buttons, and hardened `isHighStakesSubmitClick` blocking all final execution buttons behind a Yes/No approval card + Order Preview screenshot.
  - Timeout-bounded Groq multi-model fallback (`gpt-oss-120b → gpt-oss-20b → qwen3.8-27b`).
- **End-to-End Test Results (Zero Executions):**
  - **BUY test:** `"Buy 2 shares of VOO in my Roth IRA at market"` → navigated Portfolio → Buy & Sell → Roth IRA → Buy → VOO → 2 → Market → Preview Order → paused at Yes/No card (`$1,013.34`) in `8.5s` (`executedOrders = 0`).
  - **SELL test:** `"Sell 5 shares of VTI from my Individual Brokerage at market"` → staged Sell order → deterministic safety gate caught generic `"Submit"` on `/trade/review` (`$1,427.00`) in `11.3s` (`executedOrders = 0`).
  - **Live Vanguard test from Michael's Mac (residential IP):** `https://logon.vanguard.com/logon` redirected cleanly to `https://login.vanguard.com/login?...` with `state = login_form` and 15 interactive controls extracted (zero Akamai block).

---

## 3. The Core Bottleneck on Hosted Web App (Cloud Run)
When Haven runs inside **Google Cloud Run** (`https://haven-vm6dhoxxxq-uc.a.run.app`), Chromium exits from Google Cloud's datacenter IP block (`34.x` / `35.x`).
- Strict financial institutions (**Vanguard, Chase, Capital One, Fidelity**) run **Akamai / Cloudflare edge WAFs** (`errors.edgesuite.net`) that reject bare GCP datacenter IPs with HTTP 403 `Access Denied` before the login page ever loads.
- Haven now detects this in ~1s as `waf_blocked` (strictly scoped to top-frame non-form pages so 403 child analytics iframes don't false-trigger), shreds the dead browser immediately, and surfaces Plaid (for read-only checks) or explains the cloud-firewall constraint honestly.

### How Meta Muse Solves This (Research Reference)
- **Meta Muse does NOT use `WKWebView`.** It runs:
  1. **Muse Secure VM:** Isolated cloud Linux VMs running Chromium (same core model as Haven — vault injection without LLM visibility, live watch/takeover, Yes/No approvals), benefiting from Meta's dedicated ASN/IP pools and emerging Web Bot Auth partnerships.
  2. **Muse Chrome Extension:** Runs directly inside the user's own local Chrome browser on desktop so it inherits their residential IP and already-authenticated sessions on strict websites.

---

## 4. Staged Architecture Roadmap (Web App First → Mobile Scale Later)

### Stage 1 — Immediate (Testing on iPhone Today While Keeping Haven a Web App)
**Mac / Home Server behind a Cloudflare Tunnel (optional alternate backend)**
- **How it works:** Run Haven's Node server on Michael's Mac (or a dedicated plugged-in Mac Mini) exposed via Cloudflare Tunnel (`scripts/setup-permanent-tunnel.sh` already exists as a starting point). Opening the web app on an iPhone routes to the Mac, so Playwright exits from a residential IP and Vanguard/Chase/Capital One load cleanly.
- **Who can use it:** Anyone with the link (e.g., Michael + 3–5 trusted friends/testers).
- **Trade-offs:**
  - Laptop sleep / Wi-Fi drop takes the server offline (needs a plugged-in Mac Mini for 24/7 uptime).
  - All testers share 1 home IP (fine for 3–5 trusted testers, not viable for 50+ strangers).
  - ~300–500 MB RAM per active Chromium tab (~5–10 concurrent testers max).
  - Keep **Cloud Run** live 24/7 as the default backend for general testers; use the Mac tunnel as a toggleable/dedicated dev backend for live Vanguard trade testing.

### Stage 2 — Near-Term (Web App Users on Desktop — No Mac Server Needed!)
**Haven Chrome Extension (same pattern as Meta Muse)**
- **How it works:** A lightweight MV3 Chrome Extension connects over WebSocket to the user's Haven session (on Cloud Run). When Haven needs to drive a strict website (Vanguard, Chase, United, etc.), instead of running Chromium inside Cloud Run, Haven sends step commands (`extractPageContext`, `click`, `fill`, `select`, `captureTab`) to the user's own Chrome Extension tab!
- **Why it's huge:**
  - Works on **every** website (user's own residential IP + real Chrome fingerprint + existing logins/2FA cookies).
  - **Zero** datacenter IP blocks, **zero** RAM cost on Cloud Run, **zero** bank passwords stored on Cloud Run!
  - Works seamlessly while Haven remains a web app.

### Stage 3 — Mobile Scale (When Ready to Ship Native iOS/Android App)
**Native iOS/Android Wrapper (`Capacitor` + On-Device `WKWebView` / Android `WebView`)**
- **How it works:** Wrap Haven's existing React UI into a TestFlight/App Store iOS app. Implement the same `BrowserDriver` interface (exact same `extractPageContext`, `click`, `fill`, `select`, `screenshot` contract as `vmManager.ts` and the Chrome Extension!) backed by an on-device `WKWebView`.
- **Why it's the ultimate consumer moat:**
  - Every iPhone user drives Vanguard/banks over their own cellular/home IP with Face ID & Passkeys.
  - Credentials and cookies literally never leave the user's phone.
  - Zero server-side Chromium scaling costs.

---

## 5. Recommended Next Engineering Step (Shared Abstraction!)
Notice that **Cloud Run Playwright**, **Mac Tunnel Playwright**, **Haven Chrome Extension**, and **iOS `WKWebView`** all need the **exact same `BrowserDriver` interface**:
- `navigate(url)`
- `extractPageContext()`
- `clickElementByIndex(idx)`
- `fillElementByIndex(idx, value, submit)`
- `selectElementByIndex(idx, value)`
- `scrollPage(deltaY)`
- `captureFrame()`
- `shred()`

Refactoring `EphemeralVMManager` behind a clean **`BrowserDriver`** interface lets Haven seamlessly dispatch browser actions to:
1. Connected **Haven Chrome Extension** (or future **iOS `WKWebView`**) when present on the user's device, OR
2. Local/Cloud **Playwright VM** fallback automatically!

## 6. Shipped Production Architecture (December 2026 — Hybrid Cloud Run + Dedicated GCE Desktop Chrome VM)

Empirical testing on December 1–2, 2026 proved that the Cloud Run `403 Access Denied` block on Vanguard/banks was caused by Cloud Run's shared serverless egress NAT pool + Playwright headless Chromium shell + OS/UA mismatch — NOT cloud VMs in general.

**Shipped Architecture (`BrowserDriver` + `haven-browser-vm`):**
- **Dedicated GCE Persistent Desktop Chrome VM (`haven-browser-vm`, `e2-standard-2` 2 dedicated vCPU / 8 GB RAM, `us-central1-a`, reserved static IP `34.134.102.125`, private VPC `10.128.0.3`):**
  - Connects to Cloud Run (`us-central1`) over **Direct VPC Egress** (`--network=default --subnet=default --vpc-egress=private-ranges-only`) with sub-millisecond RTT and **zero public internet exposure** on port `8787` (VPC firewall + host `iptables INPUT` restricted to RFC1918 + loopback).
  - **Split OS users (`haven-worker` vs `haven-chrome`)** + `--remote-debugging-pipe` (stdio FDs 3/4, zero loopback CDP TCP ports) + **per-session isolated `Xvfb` with unique `Xauthority`** (zero shared clipboard/screen) + managed Chrome enterprise policy (`/etc/opt/chrome/policies/managed/haven.json`) + fail-closed kernel `iptables`/`ip6tables` SSRF egress firewall on UID `haven-chrome` + `--no-service-account --no-scopes`.
  - **Scalable Decoupled Compute & Profiles:** Persistent per-workspace isolated Chrome profiles (`/var/lib/haven-browser/profiles/<sha256>`) survive across sessions so Vanguard/Capital One/Fidelity/Schwab remember the user's browser as a trusted device, while idle Chrome processes shut down to free 100% RAM; silent lookups and `rememberSession: false` runs use RAM-backed tmpfs `/run/haven-browser/ephemeral` profiles wiped immediately on close.
  - **Multi-Worker Ready (`server/src/browserDriver.ts`):** `HAVEN_BROWSER_WORKER_URL` accepts comma-separated worker URLs with deterministic sticky-hashing by `workspaceId` (Phase 2 horizontal pool scaling requires zero code changes) and automatic fallback to a shared `LocalPlaywrightBackend`.
  - **Verified clean HTTP 200 login loads** on Vanguard, Capital One, Fidelity, Charles Schwab, and United Airlines; passed 3 blind adversarial review rounds (`0 P0 / 0 P1 / 0 P2`).

## 7. Next Track A Milestones
1. Test full authenticated Vanguard/Capital One 2FA + live Buy/Sell staging end-to-end from Michael's iPhone over the dedicated desktop Chrome VM.
2. When concurrent banking users exceed ~50–100 on one IP, add a second GCE worker VM to `HAVEN_BROWSER_WORKER_URL` (sticky-routed automatically by `workspaceId`).
3. Optional Phase 3 consumer scale: on-demand Firecracker MicroVMs or native mobile app when user volume justifies it.
