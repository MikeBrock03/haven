# Haven — Master Project Brain

*Last updated: November 30, 2026 · Latest shipped commit: `b0a8b40` · Cloud Run revision: `haven-00028-5cl` · Passed 30 blind adversarial review rounds.*

---

## 1. Vision & Product Philosophy
**Haven** is a private, everyday personal AI assistant designed as a single clean DM thread (think texting a super-capable, trustworthy assistant — usable by anyone from tech-savvy founders to parents/elders).

### Guiding Principles
1. **Act on real websites like a human (Website-First Agency):** Don't rely solely on hunting for APIs. Haven should navigate real websites, fill forms, stage Buy/Sell brokerage orders, manage bookings, and complete errands — pausing with a clear Yes/No card + screenshot right before any irreversible submission.
2. **Privacy & Open-Weights Models (Zero AI Training):**
   - **Hosted mode** runs 100% open-weights models (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`) via Groq Cloud API (Zero Data Retention, zero training on user data — never OpenAI/Google consumer APIs).
   - **Local mode** supports true on-device inference via Ollama (`127.0.0.1:11434`).
   - All vaults, sessions, memories, profiles, learned contacts, OAuth tokens, and Plaid items are **AES-256-GCM encrypted per isolated workspace**; PII is redacted before model calls, and credentials never touch the LLM.
3. **Persistent, Non-Lazy Execution:** Never bail out early on transient page navigations, partial addresses, multi-leg trips, or single-provider search glitches. Retry intelligently, cross-check context, and verify answers.
4. **Calibrated Safety Friction:**
   - **Instant (no nagging):** Adding a calendar event, deleting 1 clearly-matched calendar event, trashing 1 clearly-matched email.
   - **Mandatory 1-tap Yes/No card:** Sending/replying to emails, removing 2+ calendar events or 2+ emails, submitting any financial trade, transfer, or payment.

---

## 2. Live Deployment & Environments
- **Web App (GitHub Pages):** `https://mikebrock03.github.io/haven/`
- **Backend API (Cloud Run, 24/7):** `https://haven-vm6dhoxxxq-uc.a.run.app` (GCP project `links-434007`, region `us-central1`)
- **GitHub Repository:** `https://github.com/MikeBrock03/haven` (`main` branch)
- **Active Cloud Integrations:**
  - **Groq API:** Hosted open-weights inference + native `browser_search`
  - **Google OAuth:** Live Calendar (read/write) & Gmail (read/send/trash) *(currently in Google Testing mode — OAuth verification pending for broad public launch)*
  - **Plaid Production (`PLAID_ENV=production`):** Live `transactions` + `investments` (OAuth `redirect_uri: https://mikebrock03.github.io/haven/` registered; supports Vanguard `ins_115616`, Chase, Capital One, Fidelity, Schwab, Robinhood, etc.)

---

## 3. Everything Built & Shipped So Far

### A. Multi-User Auth, Isolation & Beta Testing Tools
- Email-first registration & sign-in (`workspaceManager.ts`, `index.ts`), legacy handle compatibility, unified IP rate limiting & lockout.
- Isolated encrypted per-user workspaces (`workspaces/<id>/`).
- **Tester Feedback Modal & Owner Inbox** (`FeedbackModal.tsx`, `feedbackStore.ts`, `PrivacyDrawer.tsx`): Testers submit bugs/feature requests right in-app; encrypted at rest and visible only to the owner.
- **Encrypted Recovery Backup & Restore (`.haven` files):** Export/import full encrypted personal workspace across devices.

### B. Smart Google Calendar & Gmail + Learned Contacts Memory
- **Encrypted Learned Contacts (`connectors.ts`, `realIntegrations.ts`):**
  - Syncs 40 upcoming calendar events (with attendees), 15 Inbox emails, and 20 Sent emails in parallel.
  - Learns real people (filtering automated/bot/noreply addresses), scores by frequency + recency idempotently, and persists encrypted.
  - Saying `"email Michael"` or `"invite Camilo"` resolves across Learned Contacts → Inbox/Sent/Memory → live wider Gmail history (`searchGmailForContact`, strict word-prefix matching), and disambiguates ties cleanly.
- **Holistic Calendar & Gmail Actions (`agentOrchestrator.ts`, `llmProviders.ts`):**
  - Routes complex calendar/email/trip/contact turns to `openai/gpt-oss-120b` with stable `[E1]..[E35]` and `[M1]..[M15]` handles.
  - **Multi-event trip awareness:** Cancelling a multi-leg trip catches outbound, connection, hotel, and return legs together (with a 1-tap Yes/No safety card whenever `>= 2` events or `>= 2` emails are being removed).
  - **Full `update_calendar_event` (`GET`-then-`PATCH`):** Preserves existing rooms, `self`, >10 attendees, and RSVP statuses; supports date-only reschedules (keeping original clock time) and all-day/multi-day events; never silently drops ambiguous/unresolved invitees.
  - **Strict email validation & smart typo/TLD repair:** Repairs obvious missing TLDs (`michael@gmail` → `michael@gmail.com`) and typos (`@gamil.com` → `@gmail.com`) visibly on the Yes/No card; checks Learned Contacts for unknown partial domains (`john@mycompany`) and asks cleanly if unresolved.
  - **OAuth & timezone resilience:** Accurate local-timezone conversion under Cloud Run UTC, opt-in neighborhood/city location awareness with travel-time context, `401`/`403` immediate reconnect prompts, partial-outage cache protection, and single-connector disconnect isolation.

### C. Plaid Production — Banks, Credit Cards & Investments
- Multi-bank encrypted token storage (`.haven-plaid-items.enc`), incremental `/transactions/sync` with atomic cursor commits, per-bank `ITEM_LOGIN_REQUIRED` recovery, and OAuth redirect resumption (`?oauth_state_id=...` + auto-resume pending chat prompts).
- **Investments Support (`optional_products: ['investments']`):** Fetches `/investments/holdings/get` (ETFs, stocks, tickers, share counts, market value, cost basis) and 45-day `/investments/transactions/get`, encrypted and persisted across restarts/reloads.

### D. Fast, Persistent Live Web Search
- Tiered zero-CAPTCHA lookup stack:
  1. Clean RSS News fast-path (~0.3s)
  2. Official ESPN public live sports JSON scoreboard fast-path (~0.2s, guarded against non-sports/past-date false positives)
  3. **Groq native `browser_search`** (`openai/gpt-oss-120b` → `openai/gpt-oss-20b`, ~2–4s, zero datacenter CAPTCHAs)
  4. **Hardened Playwright fallback** (`Brave → Google → DuckDuckGo HTML → Mojeek`, simplified-query retry, navigation-safe `extractPageContext()` retries, 3-round self-correcting `assessAndSynthesizeLookup`, immediate VM shred).

### E. Website-Native Browser Agent & Brokerage Trade Staging
- **Shadow DOM & Brokerage Form Mastery (`vmManager.ts`):**
  - Pierces open Shadow DOM roots for both text and interactive controls; clears stale `[data-haven-idx]` across BOTH light DOM and Shadow DOM between steps.
  - Captures ARIA `tab`, `radio`, `option`, `combobox`, `menuitem`, `switch`; resolves `<label for>` / `aria-labelledby` safely; reports active `selected` state; prioritizes form controls ahead of top-bar nav links (44-element cap).
  - Strict, ~1ms `selectElementByIndex` with punctuation normalization (`···4321` vs `...4321`), account-mask digit safety (never picks wrong account), and disabled/blank placeholder filtering.
  - Clean `waf_blocked` detection (`errors.edgesuite.net` / Akamai / Cloudflare 403, strictly scoped to top-frame non-form pages so 403 child analytics iframes never kill valid logins) with ~1s short-circuit and immediate VM shred.
- **Trade Staging & Hard Yes/No Approval Gate (`agentOrchestrator.ts`, `llmProviders.ts`):**
  - 14-step action budget, bounded anti-laziness guard (prevents premature `"done"` before filling empty trade fields), safe auto-advance of strictly non-executing `"Preview Order"` / `"Review Order"` buttons, and bulletproof `isHighStakesSubmitClick` checking text + `aria-label` independently across all brokerage submit variants.
  - Timeout-bounded Groq multi-model fallback chain (`openai/gpt-oss-120b → openai/gpt-oss-20b → qwen/qwen3.8-27b`) so multi-step actions never crash on single-model burst limits.
  - Verified end-to-end in real Chromium on both **BUY** (`2 VOO` in Roth IRA, `8.5s`) and **SELL** (`5 VTI` in Individual Brokerage, `11.3s`) with live Order Preview screenshots and `0` trades executed.

---

## 4. Active Workstreams & Roadmap (Split Across Focused Conversations)

| Track | Focus Area | Status / Next Milestones | Reference Doc |
| :--- | :--- | :--- | :--- |
| **Track A** | **Website-Native Browser Execution** | Solve Cloud Run datacenter IP blocks on strict banks (Vanguard, Chase, Capital One): 1) Mac + Cloudflare Tunnel script for immediate mobile testing, 2) Haven Chrome Extension for desktop web users (like Meta Muse), 3) Native iOS `WKWebView` app for consumer phone scale. | `docs/BROWSER_EXECUTION_ARCHITECTURE.md` |
| **Track B** | **Assistant Intelligence & Memory** | Deeper cross-turn / cross-app memory (preferences, family, recurring trips), calendar/email polish, proactive reminders & follow-ups. | `AGENTS.md` |
| **Track C** | **Beta Launch & Public Verification** | Submit Google OAuth app verification (remove "unverified app" screen), triage tester feedback from Owner Inbox, refine onboarding & mobile PWA polish. | `AGENTS.md` |
| **Track D** | **Privacy & On-Device Compute** | Streamlined local Ollama setup, Mac companion app, clear privacy transparency. | `docs/BROWSER_EXECUTION_ARCHITECTURE.md` |

---

## 5. Available Tools, Scripts & Workspace Skills
- **Workspace Rules:** `AGENTS.md` (auto-loaded in every Haven conversation)
- **Workspace Skills (`.agents/skills/`):**
  - `haven-deploy-and-verify` — Build, push to GitHub Pages, deploy Cloud Run, run isolated disposable-tester live checks, and clean up.
  - `haven-blind-review` — Blind adversarial security, reliability, and UX audit checklist before shipping.
- **Existing Scripts (`scripts/`):**
  - `scripts/dev.mjs` — Local dev runner (`server` + `client`)
  - `scripts/deploy-cloud-run.sh` — Cloud Run deploy helper
  - `scripts/setup-permanent-tunnel.sh` — Cloudflare Tunnel setup helper for Mac/home hosting
  - `scripts/haven-supervisor.mjs` — Local supervisor daemon
