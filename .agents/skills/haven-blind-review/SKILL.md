---
name: haven-blind-review
description: >-
  Run a strict blind adversarial code review on Haven diffs before shipping to
  production. Use after implementing non-trivial backend, browser-agent,
  security, OAuth/Plaid, or safety-gate changes in Haven.
---

# Haven Blind Adversarial Review Protocol

Before deploying non-trivial changes to Haven, spawn or message a fresh blind adversarial reviewer (using `define_subagent` / `invoke_subagent`) to inspect `git diff <base>..<head>` with zero anchoring bias.

## Mandatory Audit Checklist
1. **Security & Workspace Isolation:**
   - Zero plaintext PII, credentials, OAuth tokens, Plaid items, or holdings written to disk or exposed to LLM prompts.
   - Zero cross-workspace leakage; strict domain pinning before vault autofill; no SSRF/XSS on redirects or OAuth callbacks.
2. **Financial & Irreversible Action Safety Gates:**
   - Every trade/order/payment final submit button (`isHighStakesSubmitClick`) requires an explicit Yes/No approval card (check `text` and `ariaLabel` independently; never auto-click `"Review & Confirm"` or `"Submit"` on Preview screens).
   - Dropdown selection (`selectElementByIndex`) never silently selects the wrong account number (`···9999` vs `···1122`), blank placeholders, or disabled options.
   - Deleting 2+ calendar events or 2+ emails requires a 1-tap Yes/No confirmation card; single deletions undergo match/temporal sanity validation.
3. **Sync & Persistence Resilience:**
   - New fields added to encrypted stores (`LocalConnectorsStore`, `EncryptedVault`, etc.) MUST survive restart, `reloadFromDisk()`, and `.haven` Recovery Backup restore, and clear properly on disconnect.
   - Google/Plaid `401`/`403`/`ITEM_LOGIN_REQUIRED` errors surface reconnect prompts cleanly without wiping healthy cached data; partial outages preserve cache; disconnected connectors are never silently re-enabled.
4. **Browser VM & LLM Reliability:**
   - Shadow DOM `[data-haven-idx]` attributes are cleared across steps; `waf_blocked` checks are strictly scoped to top-frame non-form pages (403 child iframes never kill valid logins).
   - Completed/failed/rejected browser tasks shred the VM cleanly.
   - Cloud LLM calls respect overall timeouts and advance cleanly across fallback models on `429`/`503`/`404`/timeout.

## Ship Gate
- Fix **all P0 blockers and P1 bugs**, add targeted tests proving each fix, commit & push, and re-review until the reviewer returns **`APPROVE (SHIP-READY)`** with **0 P0 / 0 P1**.
