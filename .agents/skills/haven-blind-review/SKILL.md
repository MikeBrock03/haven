---
name: haven-blind-review
description: >-
  Run a strict blind adversarial code review on Haven diffs before shipping to
  production. Use after implementing non-trivial backend, browser-agent,
  security, OAuth/Plaid, or safety-gate changes in Haven.
---

# Haven Blind Adversarial Review Protocol

Before deploying non-trivial changes to Haven, spawn or message a fresh blind adversarial reviewer (using `define_subagent` / `invoke_subagent`) to inspect `git diff <base>..<head>` with zero anchoring bias, cross-checking against `docs/LESSONS_LEARNED.md`.

## Mandatory Audit Checklist
1. **Security, Prompt Injection & Workspace Isolation:**
   - Zero plaintext PII, credentials, OAuth tokens, Plaid items, or holdings written to disk or exposed to LLM prompts; **redact BEFORE slicing/truncating** everywhere.
   - Untrusted external data (Calendar/Gmail) entering any LLM write/proactive pipeline must be fenced (`<untrusted_external_context>` with breakout-tag neutralization) and verified-contact filtered (`sentCount > 0 || calendarCount > 0 || source === 'chat'` — never trusting inbound-only OAuth senders).
   - Autonomous memory/brain writes must validate against **pre-batch snapshots** AND surviving post-update state (protecting manual notes, user-edited Markdown overrides, `lesson` immutability, pet/family vs self identity isolation, directional content preservation, pending `followUpAt`, and cycle/cascade-free merges).
   - Zero cross-workspace leakage; strict domain pinning before vault autofill; no SSRF/XSS on redirects or OAuth callbacks.
2. **Financial & Irreversible Action Safety Gates:**
   - Every trade/order/payment final submit button (`isHighStakesSubmitClick`) requires an explicit Yes/No approval card (check `text` and `ariaLabel` independently; never auto-click `"Review & Confirm"` or `"Submit"` on Preview screens).
   - Dropdown selection (`selectElementByIndex`) never silently selects the wrong account number (`···9999` vs `···1122`), blank placeholders, or disabled options.
   - Deleting 2+ calendar events or 2+ emails requires a 1-tap Yes/No confirmation card; single deletions undergo match/temporal sanity validation.
3. **Sync, Cloud Run GCS FUSE & Persistence Resilience:**
   - New fields added to encrypted stores (`LocalConnectorsStore`, `EncryptedBrainStore`, `EncryptedVault`, etc.) MUST survive restart, `reloadFromDisk()`, and `.haven` Recovery Backup restore (and reset cleanly on legacy backup restore or disconnect).
   - Batch writes stay within GCS FUSE's 1-write/sec limit, flush via `flushAllPendingFileWritesAsync()` before HTTP 200, release rate-limit locks before flush, and use `getZonedParts` + `Date.UTC` for local timezone math under Cloud Run UTC.
   - Google/Plaid `401`/`403`/`ITEM_LOGIN_REQUIRED` errors surface reconnect prompts cleanly without wiping healthy cached data; partial outages preserve cache; disconnected connectors are never silently re-enabled.
4. **Browser VM, LLM Reliability & Client Auth Races:**
   - Shadow DOM `[data-haven-idx]` attributes are cleared across steps; `waf_blocked` checks are strictly scoped to top-frame non-form pages (403 child iframes never kill valid logins).
   - Completed/failed/rejected browser tasks shred the VM cleanly.
   - Cloud LLM calls respect overall timeouts, never burn dedupe/sweep timestamps on error/malformed JSON, and advance cleanly across fallback models on `429`/`503`/`404`/timeout.
   - Client handlers check session epoch & `pinRequiredRef` **before** `401`, distinguish `429` auth lockouts (`pinRequired`) from action cooldowns, bump fetch sequences on mutations, and use sequence refs/timer cleanup on modal close/unmount.

## Ship Gate
- Fix **all P0 blockers and P1 bugs**, add targeted tests proving each fix, commit & push, and re-review until the reviewer returns **`APPROVE (SHIP-READY)`** with **0 P0 / 0 P1**.
