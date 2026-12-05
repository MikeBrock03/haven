# Haven — Project Rules & Context (`AGENTS.md`)

You are working on **Haven**, a privacy-first personal AI assistant that acts like a smart everyday DM app — helping users manage Google Calendar, Gmail, finances, proactive reminders, personal memory, live lookups, and real multi-step website actions (including brokerage trade staging) with strict human-in-the-loop safety.

Before starting major feature work or architectural changes, read:
- **Master Project Brain:** `docs/BRAIN.md` (everything built so far, architecture map, goals, active tracks, and live auto-synced git/codebase snapshot)
- **Workspace Lessons Learned:** `docs/LESSONS_LEARNED.md` (hard-won security, LLM write-pipeline, prompt-injection, GCS FUSE, concurrency, timezone, and React session-race guardrails from past blind reviews & deploys)
- **Website-Native Browser Execution Track:** `docs/BROWSER_EXECUTION_ARCHITECTURE.md` (dedicated GCE persistent desktop Chrome VM, `BrowserDriver`, Mac tunnel, Chrome Extension, mobile `WKWebView`, and WAF realities)

## Core Product Principles
1. **Website-First Agent Principle:** Haven should be able to go into websites directly as a human would (staging Buy/Sell trades, navigating portals, filling forms) — not merely hunt for third-party APIs. Official connectors (Google OAuth, Plaid) complement this for instant reliability and read-only views, never replace the goal of real website agency.
2. **Privacy & Zero AI Training:** Hosted mode runs **100% open-weights models** on Groq API (Zero Data Retention, zero training on user data) with PII scrubbing before LLM calls; local mode supports true on-device inference via Ollama (`127.0.0.1:11434`). Passwords, cards, OAuth tokens, and Plaid tokens stay AES-256-GCM encrypted per workspace and NEVER enter LLM prompts.
3. **Human-in-the-Loop Safety:**
   - **High-stakes actions ALWAYS require an explicit Yes/No approval card:** sending emails, placing/submitting trades or payments (`isHighStakesSubmitClick`), deleting 2+ calendar events or 2+ emails.
   - **Single low-risk reversible actions execute immediately:** adding a calendar event, deleting 1 clearly-matched calendar event, trashing 1 clearly-matched email.
4. **Everyday Warm DM UX:** Clear, scannable, warm consumer language — zero technical jargon (`AES-256`, raw stack traces, internal refs) in user-facing UI or chat copy. Never invent personal data; never bypass CAPTCHAs or WAF protections.

## Multi-Conversation Sync Protocol (IMPORTANT)
Multiple Antigravity conversations actively develop Haven in parallel in this same workspace (e.g. Browser Execution, Personal Memory & Proactivity, Core Assistant).
1. **Automatic Live Sync Is Active:**
   - **Antigravity lifecycle hooks** (`.agents/hooks.json` + `.agents/hooks/sync-context.mjs`) automatically inject recent commits at `SessionStart` and notify this conversation on `PreInvocation` whenever *another* conversation commits new code or leaves uncommitted working-tree changes.
   - **Git pre-commit hook** (`.githooks/pre-commit` → `scripts/sync-brain.mjs --stage`) automatically refreshes the `AUTO-SYNC` snapshot inside `docs/BRAIN.md` on every commit without leaving a dirty working tree. Run `npm run brain:sync` anytime to refresh manually.
2. **Safe Parallel Editing Rules:**
   - Before editing high-traffic shared files (`server/src/agentOrchestrator.ts`, `server/src/index.ts`, `server/src/llmProviders.ts`, `client/src/App.tsx`, `client/src/types.ts`), run `git status --short` and `git log -n 5 --oneline`, and **re-read the file from disk** so you never clobber another conversation's changes.
   - **NEVER run `git add -A` or `git add .`** — always stage ONLY the specific files your conversation modified (`git add path/to/file1 path/to/file2`) so you never accidentally commit another conversation's half-finished edits.
   - Commit clean, self-contained milestones frequently and push to `origin main` so all other conversations immediately pick up your changes.
   - When you finish a major feature milestone, also add a concise bullet to the curated narrative sections of `docs/BRAIN.md` (above `<!-- AUTO-SYNC:START -->`) so strategic context stays sharp alongside the auto-synced inventory.

## Production Infrastructure & Key Paths
- **Repo:** `/Users/michaelbrockman/.gemini/antigravity/scratch/haven` (`https://github.com/MikeBrock03/haven`, branch `main`)
- **Frontend (GitHub Pages):** `https://mikebrock03.github.io/haven/` (auto-deploys on push to `main` via `.github/workflows/deploy-pages.yml`)
- **Backend (Cloud Run):** `https://haven-vm6dhoxxxq-uc.a.run.app` (GCP project `links-434007`, region `us-central1`, service `haven`)
- **Dedicated Browser VM (GCE):** `haven-browser-vm` (`us-central1-a`, static IP `34.134.102.125`, private VPC `10.128.0.3`, persistent desktop Chrome worker)
- **Core Server Modules (`server/src/`):**
  - `index.ts` — Express API, WebSocket sync, multi-user auth, Google OAuth, Plaid, Push notifications, Feedback inbox, Recovery Backup
  - `agentOrchestrator.ts` — Turn routing, Google/Plaid actions, direct site logins, `runRealBrowserTask`, trade safety gates, active tasks, post-turn self-correction
  - `browserDriver.ts` — Driver abstraction (`LocalPlaywrightDriver` vs `RemoteBrowserWorkerDriver` over GCE private VPC)
  - `vmManager.ts` — Browser session orchestration, Shadow DOM extraction, dropdown matching, `waf_blocked` detection, 4-engine search fallback
  - `llmProviders.ts` — Groq open-weights multi-model fallback (`gpt-oss-120b -> gpt-oss-20b -> qwen3.8-27b`), native `browser_search`, local Ollama
  - `connectors.ts` — Encrypted Calendar/Gmail/Plaid/InvestmentHoldings/LearnedContacts store & prompt context
  - `realIntegrations.ts` — Google Calendar/Gmail APIs (`GET`-then-`PATCH`, contact search), Plaid Production (`transactions` + `investments`)
  - `memoryStore.ts`, `pushService.ts`, `cryptoHelper.ts`, `vault.ts`, `profileStore.ts`, `workspaceManager.ts`, `feedbackStore.ts` — Encrypted per-workspace persistence, personal memory, and always-on proactive outreach
- **Dedicated Browser Worker (`browser-worker/`):** `server.mjs`, `provision-vm.sh`, `package.json`
- **Automated Tests (`server/tests/`):** `memoryAndProactive.test.ts`, `browserDriver.test.ts`
- **Core Client Modules (`client/src/`):**
  - `App.tsx`, `types.ts`, `components/MessageCards.tsx`, `components/MemoryView.tsx`, `components/PersonalizeView.tsx`, `components/PrivacyDrawer.tsx`, `components/RealConnectModal.tsx`, `components/FeedbackModal.tsx`

## Non-Negotiable Engineering Guardrails
- **NEVER commit secrets or runtime state:** `.env`, `*.enc`, `.haven-*`, `workspaces/`, `*.haven` are gitignored — always check `git status --short` before committing.
- **NEVER pollute Michael's owner workspace or leave test accounts behind on Cloud Run:** Test live against disposable tester accounts (`POST /api/auth/register`) and ALWAYS delete them in a `finally` block (`DELETE /api/admin/testers/:id`).
- **Shell PATH & Git Push on this Mac:**
  - Prepend `export PATH="/Users/michaelbrockman/google-cloud-sdk/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"`.
  - Push using `unset GITHUB_TOKEN GH_TOKEN && git -c credential.helper= -c credential.helper='!/opt/homebrew/bin/gh auth git-credential' push origin main`.
- **Workspace Skills:** Use `.agents/skills/haven-blind-review/SKILL.md` before shipping non-trivial changes and `.agents/skills/haven-deploy-and-verify/SKILL.md` when deploying to Cloud Run + GitHub Pages.
