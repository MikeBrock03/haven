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

## 6. Open Decisions for This Track
1. Do we want to wire up a **1-command Mac Cloudflare Tunnel dev mode** right now so Michael can test live Vanguard Buy/Sell staging from his iPhone today?
2. Should we design & build the **Stage 2 `BrowserDriver` bridge + Haven Chrome Extension** next so web-app testers can drive Vanguard/Chase directly from their own Chrome?
3. What UX should show when a user on mobile web (without the Chrome Extension yet) asks for a Vanguard trade vs. a read-only balance check?
