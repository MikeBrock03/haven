# Haven — Master Project Brain

*Curated architecture & roadmap maintained across all Haven conversations · Live commits & codebase inventory below auto-sync on every commit via `.githooks/pre-commit` + `scripts/sync-brain.mjs`.*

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
- **Dedicated Browser VM (GCE):** `haven-browser-vm` (`e2-standard-2`, `us-central1-a`, static external IP `34.134.102.125`, private VPC `10.128.0.3`, persistent desktop Chrome + Xvfb per session)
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

### C. Personal Memory, Linked-Markdown Brain, High-Signal Proactivity & Consolidation (`855651c`, `11fea01`, `33908ab`, `d9c87f7`, `c955b25`)
- **Personal Memory & Linked-Markdown Brain (`memoryStore.ts`, `brainStore.ts`, `server/brain/*.md`, `MemoryView.tsx`, `BrainInspectorModal.tsx`):** Encrypted personal memory with zero fake starter rules, smart clarifying follow-ups, interlinked system guides (`SOUL.md`, `PROACTIVE.md`, `REFLECTION.md`), per-workspace `MEMORY.md` / `USER.md` / linked `.md` notes, 1–2 hop spreading-activation associative recall, everyday connected-card chips, and a discreet buried Markdown Brain Inspector.
- **Autonomous Brain Consolidation Sweep (`c955b25`):** Daily silent "sleep consolidation" (plus rate-limited `POST /api/brain/sweep` & buried `Tidy & link` control) that prunes outdated one-off meetings/events, upgrades robotic phrasing, merges duplicates safely, and weaves semantic cross-links while strictly protecting manual notes, user-edited Markdown overrides, lessons, active tasks, pending follow-ups, and family/pet identity boundaries.
- **High-Signal Always-On Proactivity & Self-Correction (`11fea01`, `d9c87f7`):** Always-on Calendar/Gmail/Task/Date/Finance outreach with strict promo/bulk/routine filtering, daily pacing & unanswered backoff, literal clickable action options + Ignore/auto-mute, Web Push (`pushService.ts`, `sw.js`), and silent-by-default post-turn self-correction — backed by 51 automated unit & adversarial regression tests (`server/tests/memoryAndProactive.test.ts`).

### D. Plaid Production — Banks, Credit Cards & Investments
- Multi-bank encrypted token storage (`.haven-plaid-items.enc`), incremental `/transactions/sync` with atomic cursor commits, per-bank `ITEM_LOGIN_REQUIRED` recovery, and OAuth redirect resumption (`?oauth_state_id=...` + auto-resume pending chat prompts).
- **Investments Support (`optional_products: ['investments']`):** Fetches `/investments/holdings/get` (ETFs, stocks, tickers, share counts, market value, cost basis) and 45-day `/investments/transactions/get`, encrypted and persisted across restarts/reloads.

### E. Fast, Persistent Live Web Search
- Tiered zero-CAPTCHA lookup stack:
  1. Clean RSS News fast-path (~0.3s)
  2. Official ESPN public live sports JSON scoreboard fast-path (~0.2s, guarded against non-sports/past-date false positives)
  3. **Groq native `browser_search`** (`openai/gpt-oss-120b` → `openai/gpt-oss-20b`, ~2–4s, zero datacenter CAPTCHAs)
  4. **Hardened Playwright fallback** (`Brave → Google → DuckDuckGo HTML → Mojeek`, simplified-query retry, navigation-safe `extractPageContext()` retries, 3-round self-correcting `assessAndSynthesizeLookup`, immediate VM shred).
- **Google AI Overview–Style Inline Source Citations (`citations.ts`, `llmProviders.ts`, `agentOrchestrator.ts`, `RichText.tsx`, `citationSite.ts`, `MessageCards.tsx`):**
  - Renders a subtle clickable inline website pill (`[site logo] Reddit 🔗`, `[site logo] CarGurus 🔗`, or stacked logos + `+N` for multi-source sentences) right after sentences/bullets stating concrete checkable public web facts — opening a viewport-clamped compact source popover with each site's logo, simple general website title + domain, article title, snippet, and new-tab links — while keeping casual chat, advice, drafting, Gmail/Calendar/Memory, and authenticated portals citation-free.
  - Wired across Groq `browser_search` (Harmony cursor & `executed_tools` extraction), direct RSS headlines (per-article links), ESPN live scores, Playwright/Brave/Wikipedia synthesis, auto-verified public factual lookups (`isVerifiablePublicFactQuery`), post-turn verified web corrections, and encrypted disk persistence / `.haven` backup reload — backed by strict URL/SSRF/shortener/private-portal/pre-slice-redaction guardrails, cookieless registrable-domain favicon cascade (DuckDuckGo IP3 → cookieless `gstatic.com` → monogram), and automated regression tests in `server/tests/citations.test.ts`.

### F. Website-Native Browser Agent, Trade Staging & Dedicated Desktop Chrome VM (`b0a8b40`, `dacf877`)
- **Shadow DOM & Brokerage Form Mastery (`vmManager.ts`):**
  - Pierces open Shadow DOM roots for both text and interactive controls; clears stale `[data-haven-idx]` across BOTH light DOM and Shadow DOM between steps.
  - Captures ARIA `tab`, `radio`, `option`, `combobox`, `menuitem`, `switch`; resolves `<label for>` / `aria-labelledby` safely; reports active `selected` state; prioritizes form controls ahead of top-bar nav links (44-element cap).
  - Strict, ~1ms `selectElementByIndex` with punctuation normalization (`···4321` vs `...4321`), account-mask digit safety (never picks wrong account), and disabled/blank placeholder filtering.
  - Clean `waf_blocked` detection (`errors.edgesuite.net` / Akamai / Cloudflare 403, strictly scoped to top-frame non-form pages) with ~1s short-circuit and immediate VM shred.
- **Trade Staging & Hard Yes/No Approval Gate (`agentOrchestrator.ts`, `llmProviders.ts`):**
  - 14-step action budget, bounded anti-laziness guard, safe auto-advance of strictly non-executing `"Preview Order"` / `"Review Order"` buttons, and bulletproof `isHighStakesSubmitClick` checking text + `aria-label` independently across all brokerage submit variants.
  - Timeout-bounded Groq multi-model fallback chain (`openai/gpt-oss-120b → openai/gpt-oss-20b → qwen/qwen3.8-27b`).
  - Verified end-to-end in real Chromium on both **BUY** (`2 VOO` in Roth IRA) and **SELL** (`5 VTI` in Individual Brokerage) with live Order Preview screenshots and `0` trades executed.
- **Dedicated Persistent Desktop Chrome VM Worker & `BrowserDriver` Layer (`dacf877`):**
  - Added `server/src/browserDriver.ts` (`LocalPlaywrightDriver` + `RemoteBrowserWorkerDriver`) and `browser-worker/` (`server.mjs`, `provision-vm.sh`) deployed to dedicated GCE VM `haven-browser-vm` (`34.134.102.125`, private VPC `10.128.0.3`) with split OS users (`haven-worker` / `haven-chrome`), per-session isolated Xvfb displays, and persistent per-workspace Chrome profiles.
  - Verified clean HTTP 200 login loads on **Vanguard, Capital One, Fidelity, Schwab, and United** from `haven-browser-vm` (zero Akamai `Access Denied`).
  - Covered by automated unit tests (`server/tests/browserDriver.test.ts`) and deploy helper (`scripts/deploy-browser-worker.sh`).

### G. Conversational Context Resilience & Autonomous Resourcefulness
- **Zero-Amnesia Multi-Turn Context & Outage Handling (`llmProviders.ts`, `agentOrchestrator.ts`):**
  - Preserves substantive multi-turn history (`extractSubstantiveHistory`, filtering welcome/card noise and preventing queued-message off-by-one), memory, connectors, and 30-minute TTL `RecentAuthenticatedSiteContext` across structured JSON retries, plain-text fallback (`buildFallbackChatMessages` + `synthesizeContextPreservingChatReply`), and longer anaphoric follow-ups (`resolveEffectiveGoal`).
  - Deterministically rescues context-amnesia replies and surfaces explicit connection-hiccup messages (`fallbackFailed`) instead of blank or generic placeholders during upstream LLM outages; supports generous `num_ctx: 8192` on `local_ollama`.
- **Resourceful Before Asking (`SOUL.md`, `REFLECTION.md`, `connectors.ts`, `agentOrchestrator.ts`):**
  - Always surfaces `SAVED WEBSITES & ACCOUNTS ON THIS DEVICE` in connector context alongside Plaid (so Plaid never masks saved websites).
  - Automatically reopens recently authenticated sessions for strictly read-only deep navigation (`assessAuthenticatedPageSufficiency` + `readOnlyNavigation`) when an overview lacks requested detail (e.g., clicking into Balances & Holdings on Vanguard instead of asking the user for their allocation), deterministically rescues lazy replies that ask the human for fetchable site data, and presents a 1-tap confirmation card on cold post-restart sessions.
- **Universal Multi-Tenant & ccTLD Domain Pinning + Hardened Approval & VM Lifecycle (`vault.ts`, `vmManager.ts`, `agentOrchestrator.ts`, `index.ts`, `App.tsx`, `BrowserModal.tsx`, `MessageCards.tsx`, `RealConnectModal.tsx`):**
  - Exact-host pinning at arbitrary subdomain depth across cloud/PaaS/SaaS/IdP platforms (`MULTI_TENANT_PLATFORM_ROOTS`, `SHARED_MULTI_TENANT_SUFFIX_RE`, regional `blogspot.*`), global 2-part and 3-part ccTLD public-suffix isolation, bare-TLD rejection, and IPv4/IPv6 literal safety.
  - Strictly read-only navigation firewall (`isWriteOrTransactionalClick`, `isAllowedReadOnlyUrl`, form/toggle/select/input blocks), action-mode domain pinning & `$`-qualified payment/transfer approval gates (`isHighStakesSubmitClick`), `<untrusted_external_context>` fence preservation across truncation (`truncatePreservingUntrustedFences`), synchronized `/api/vm/takeover` / `/api/vm/input` / `/api/vm/shred` / backup-restore locking, and deadlock-free message-queue draining — verified by **30 automated tests** in `server/tests/conversationalResilience.test.ts` (81/81 tests passing alongside `memoryAndProactive.test.ts`).

---

## 4. Active Workstreams & Roadmap (Synced Across Parallel Conversations)

| Track | Focus Area | Status / Next Milestones | Reference Doc |
| :--- | :--- | :--- | :--- |
| **Track A** | **Website-Native Browser Execution** | **Shipped:** Dedicated GCE desktop Chrome VM (`haven-browser-vm`) + `BrowserDriver` (`dacf877`, clean HTTP 200 on Vanguard/Capital One/Fidelity/Schwab/United). **Next:** Cloud Run VPC connector wiring, live interactive login/2FA/trade verification on GCE VM, Chrome Extension & mobile `WKWebView` roadmap. | `docs/BROWSER_EXECUTION_ARCHITECTURE.md` |
| **Track B** | **Personal Memory & Always-On Proactivity** | **Shipped:** Linked-Markdown Brain (`33908ab`), high-signal proactivity & clickable action options (`d9c87f7`), autonomous daily Brain Consolidation Sweep (`c955b25`, 51/51 tests). **Next:** Live user tuning, richer multi-hop episodic context, and proactive scheduling polish. | `AGENTS.md`, `docs/LESSONS_LEARNED.md` |
| **Track C** | **Beta Launch & Public Verification** | Submit Google OAuth app verification (remove "unverified app" screen), triage tester feedback from Owner Inbox, refine onboarding & mobile PWA polish. | `AGENTS.md` |
| **Track D** | **Privacy & On-Device Compute** | Streamlined local Ollama setup, Mac companion mode, clear privacy transparency. | `docs/BROWSER_EXECUTION_ARCHITECTURE.md` |

---

## 5. Available Tools, Auto-Sync Hooks & Workspace Skills
- **Workspace Rules & Guardrails:** `AGENTS.md` (auto-loaded in every Haven conversation, includes Multi-Conversation Sync Protocol) and `docs/LESSONS_LEARNED.md` (distilled engineering, security, LLM-pipeline, GCS FUSE, and UI lessons across all tracks)
- **Cross-Conversation Auto-Sync:**
  - `.agents/hooks.json` + `.agents/hooks/sync-context.mjs` — Real-time Antigravity lifecycle hooks (`SessionStart`, `PreInvocation`, `PostToolUse`) that notify every open Haven conversation whenever another conversation commits or edits files (zero noise when idle).
  - `.githooks/pre-commit` + `scripts/sync-brain.mjs` (`npm run brain:sync`) — Automatically updates the `AUTO-SYNC` section below on every commit with zero dirty working tree.
- **Workspace Skills (`.agents/skills/`):**
  - `haven-deploy-and-verify` — Build, push to GitHub Pages, deploy Cloud Run, run isolated disposable-tester live checks, and clean up.
  - `haven-blind-review` — Blind adversarial security, reliability, and UX audit checklist before shipping.
- **Key Scripts (`scripts/`):**
  - `scripts/sync-brain.mjs` — Auto-syncs `docs/BRAIN.md` from git history & tracked files
  - `scripts/deploy-browser-worker.sh` — Deploys `browser-worker/` to `haven-browser-vm`
  - `scripts/deploy-cloud-run.sh` — Cloud Run deploy helper
  - `scripts/setup-permanent-tunnel.sh` — Cloudflare Tunnel setup helper for Mac/home hosting
  - `scripts/dev.mjs` & `scripts/haven-supervisor.mjs` — Local dev runner & supervisor daemon

---

## 6. Live Auto-Synced State

<!-- AUTO-SYNC:START -->
> Auto-synced from git on `feat/deep-browser-research` (`13423ad`, 2026-12-11) via `scripts/sync-brain.mjs`.

### Recent Shipped Commits (All Tracks)
- `13423ad` (2026-12-11) — Preserve explicit citation-grounded parallelGroq prices and prioritize priced listings _[docs, server, tests]_
- `423ab54` (2026-12-10) — Ground parallelGroq synthesis, strip truncated/looped links, and add ordinal + year-veto direct-link matching _[docs, server, tests]_
- `c3432f6` (2026-12-10) — Harden multi-site browser research, direct-link resolution, and anti-truncation synthesis _[browser-worker, docs, server, tests]_
- `79eefb2` (2026-12-10) — Add proactive task & reminder verification with auto-clear, relief DMs, and 1-tap undo _[client, server-brain, server, tests]_
- `df36dce` (2026-12-10) — Launch visible real browser immediately on broad shopping/listing research _[docs, server, tests]_
- `95c840e` (2026-12-10) — Fix deep browser search query sanitization, failover, and synthesis truncation _[docs, server, tests]_
- `7615e9d` (2026-12-10) — Migrate typography to rem/Dynamic Type and move Text Size under Settings Display _[client, docs, server-brain, server]_
- `7b1e293` (2026-12-10) — Show website title and site logo on inline citation badges and popover _[client, docs, server, tests]_
- `741a2c1` (2026-12-10) — Relentless multi-site real-browser research with verified clickable hyperlinks _[client, server, tests]_
- `8a223b1` (2026-12-10) — Remove duplicate sidebar Haven Hub entry and hide People & Pets from frontend UI _[client, docs, server-brain]_
- `4820fda` (2026-12-09) — Self-heal Groq 429/413 synthesis bursts via compact gpt-oss-20b and clamp qwen3.8 fallback OTPM _[docs, server]_
- `739f2d1` (2026-12-09) — Harden multi-source web persistence, Cloudflare auto-pivot, and Groq 400 tool_use_failed recovery _[docs, server-brain, server, tests]_
- `037dfab` (2026-12-09) — Refine Goals & Ideas side-menu views, chat-first goal sheet, better groupings, and single big-avatar Haven Hub _[client, docs, server-brain, server]_
- `d538b1f` (2026-12-09) — Haven Hub v2 polish: plain-text goals, relevant ideas, approvals history, conversational How I Think _[client, docs, server-brain, server]_
- `570b20e` (2026-12-09) — Add secure self-service password reset, 1-tap reset links, and owner reset codes _[client, server, tests]_

### Live Codebase Inventory (Tracked / Staged)
- **Server (`server/src/`, 24):** `activityStore.ts`, `agentOrchestrator.ts`, `brainStore.ts`, `browserDriver.ts`, `citations.ts`, `connectors.ts`, `conversationCompactor.ts`, `cryptoHelper.ts`, `feedbackStore.ts`, `ideasEngine.ts`, `index.ts`, `linkSafety.ts`, `llmProviders.ts`, `locationService.ts`, `memoryStore.ts`, `passwordResetEmail.ts`, `profileStore.ts`, `pushService.ts`, `realIntegrations.ts`, `timeUtils.ts`, `types.ts`, `vault.ts`, `vmManager.ts`, `workspaceManager.ts`
- **Server (`server/brain/`, 4):** `PROACTIVE.md`, `REFLECTION.md`, `SELF.md`, `SOUL.md`
- **Client UI (`client/src/components/`, 14):** `BrainInspectorModal.tsx`, `BrowserModal.tsx`, `EditorialBackdrop.tsx`, `FeedbackModal.tsx`, `GoalsView.tsx`, `HavenAvatar.tsx`, `HavenHubView.tsx`, `IdeasView.tsx`, `MessageCards.tsx`, `NavMenuDrawer.tsx`, `OnboardingFlow.tsx`, `RealConnectModal.tsx`, `RichText.tsx`, `WorkspaceViews.tsx`
- **Desktop Chrome VM Worker (`browser-worker/`):** `package.json`, `provision-vm.sh`, `server.mjs`
- **Automated Tests (`server/tests/`):** `activityStore.test.ts`, `browserDriver.test.ts`, `citations.test.ts`, `conversationalResilience.test.ts`, `goalsAndIdeas.test.ts`, `memoryAndProactive.test.ts`, `passwordReset.test.ts`, `selfAwarenessAndCompaction.test.ts`
- **Scripts (`scripts/`):** `deploy-browser-worker.sh`, `deploy-cloud-run.sh`, `dev.mjs`, `haven-supervisor.mjs`, `setup-permanent-tunnel.sh`, `sync-brain.mjs`
- **Brain Docs (`docs/`):** `BRAIN.md`, `BROWSER_EXECUTION_ARCHITECTURE.md`, `LESSONS_LEARNED.md`
- **Workspace Skills (`.agents/skills/`):** `haven-blind-review`, `haven-deploy-and-verify`
- **Lifecycle Sync Hooks (`.agents/hooks/`):** `sync-context.mjs`
<!-- AUTO-SYNC:END -->
