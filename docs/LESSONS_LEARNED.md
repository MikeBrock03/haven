# Haven — Workspace Lessons Learned

*Battle-tested engineering, security, reliability, and product lessons distilled from building, blind-reviewing, and deploying Haven. Consult this alongside `AGENTS.md` and `docs/BRAIN.md` before designing or modifying memory, proactivity, LLM write pipelines, encrypted persistence, client auth flows, desktop Chrome VM networking, VLM browser routing, or cross-site 2FA.*

---

## 1. Product & Everyday DM UX
- **Always-on proactivity — no toggles, no manual "check now" buttons:** Users should never have to remember to tap "Check my calendar/inbox now" or flip a switch to receive proactive help. Quiet Hours protects sleep; default to silence + high signal rather than opt-in switches.
- **Keep built-in soul rules out of user memory:** Core personality and safety rules ("speak plainly", "ask before paying") belong in static system guides (`server/brain/SOUL.md`, `PROACTIVE.md`, `REFLECTION.md`), never preloaded as "Learned from chat" user memory cards.
- **Make memory personal, durable, and associative:**
  - Skip transient one-off meetings, calls, and lunches (Calendar owns those).
  - Never save robotic third-person phrasing (`"User has..."`, `"The user prefers..."`); write warm, concise personal notes.
  - When a user shares an important but incomplete fact (`"remember my friend's birthday is Dec 12"`), save it with `needsDetail`, ask one brief clarifying question, and update the existing card in-place even on a 1-word reply (`"Jake"`).
  - Connect related notes with semantic `links` so Haven recalls 1–2 hops of relevant context like a real brain.
- **High-effort post-turn self-correction stays quiet by default (~85–90% of turns):** Only follow up when catching a genuine mistake, Calendar/Memory contradiction, or verified factual correction — and cancel immediately if the user starts a new turn or restores a backup while reflection is in flight.
- **Bury power tools, keep everyday UI warm:** Show simple connected-card chips on everyday Memory cards with zero Markdown/wikilink jargon. Keep the Linked-Markdown Brain Inspector (`SOUL.md`..`USER.md`, `.md` editor, `Tidy & link`) discreetly tucked away, with `>= 44px` touch targets and plain-English copy everywhere.

---

## 2. Autonomous LLM Write & Delete Pipelines (Memory Sync & Brain Consolidation)
- **Never rely on prompt rules alone — enforce code invariants against PRE-BATCH snapshots:**
  - A two-op batch (e.g., Pass 1a downgrading a `person` or clearing `12-20` to `null`, followed by Pass 2 `delete`; or two Pass 1a `subject` edits pivoting `"Milo (dog)"` → `"Milo Luna"` → `"Luna (dog)"`) completely bypasses guards that only inspect mutated live state.
  - Always snapshot pre-batch durability (`initialDurableIds`), subjects (`initialSubjectById`), body text (`initialNoteBlobById`), body-only tokens (`initialTokensById`), links (`initialLinksById`), and slugs (`reservedBatchSlugs`) **before** applying any op.
  - On merges, validate **both** pre-batch and post-update `mergeTarget.subject` so a single sweep cannot hijack a self allergy into a newly-tagged family note, erase a family/pet `subject` into an untagged self note, or pivot across people via an untagged bridge note (`"Dinner with Jake and Mom"`).
- **Use directional content-preservation checks on merges — never `Math.min` or `subject`-only shortcuts:**
  - Dividing token overlap by `Math.min(a.size, b.size)` wipes rich 10-token notes into 2-token stubs.
  - Matching on `subject` alone wipes distinct facts for the same person/pet (e.g., `"Mom — lives in Austin"` deleting `"Mom — severe penicillin allergy"`).
  - Trivial wording polish (`"User knows Jake"` → `"Jake"`) or pure `subject` refinement must never unlock deleting another note. Require either `>= 85%` directional containment of `target`'s tokens (with comparable detail length) OR verified transfer of `target`'s previously-missing **body** tokens (`title + detail`, excluding `subject`).
- **Harden entity/subject token matching:**
  - Strip generic relation descriptors (`dog`, `cat`, `pet`, `friend`, `coworker`, `doctor`, etc.), English connectors (`and`, `from`, `with`, `for`), and parenthetical qualifiers (`work`, `best`, `old`, `former`) so `"Milo (dog)"` never matches `"Luna (dog)"` and `"Jake (from work)"` never matches `"Sarah (from work)"`.
  - Always use word-boundary matching — never unanchored `.includes(token)` (where 2-char `"Al"` matches `"allergy"`).
  - Never let `"subject": null` or `"self"` erase a non-self person/pet subject, and normalize `"self"`/`"user"`/`"me"` to `undefined` rather than storing literal `"self"`.
- **Make merge-deletes cascade-free, cycle-free, and metadata-preserving:**
  - Track `blockedContentUpdateIds` (if Pass 1a skipped/rejected updating a `manual`, override-protected, or `lesson` merge target, Pass 2 must NOT delete the source duplicate).
  - Precompute `plannedPlainDeleteIds` and record surviving targets in `protectedMergeTargetIds` so chains (`A -> B -> C`) and cycles (`A <-> B`) always keep a valid survivor.
  - Protect `lesson` memories unconditionally (never edit text, never escalate another note into `lesson` — drop the entire op if attempted — and never delete or merge into a `lesson`).
  - Protect active `task`s, `goal`s (never auto-complete `goal`s), annual `MM-DD` dates, and recent/future `YYYY-MM-DD` dates (2-day TZ-aware grace buffer); forbid merging active tasks into `done` tasks or non-task dates into `task`/`goal`.
  - Carry over pending `followUpAt` (both future AND due-but-undelivered!) and union outgoing `target.links` onto the surviving merge target, redirecting incoming wikilinks everywhere.
- **Reject LLM JSON schema slop cleanly:**
  - Ignore empty/whitespace `detail: ""` placeholders so saved details are never wiped.
  - Only accept strictly valid `category` values (never silently default unrecognized strings like `"contact"` to `"idea"`).
- **Preserve user-authored Markdown overrides (`memoryOverrides`):**
  - Treat any note with a live `memoryOverride` (and any card whose text/metadata was edited via `PATCH /api/memory/:id` — though NOT simple `status: 'done'` checkbox toggles) as protected from autonomous sweep rewrites/deletes.
  - When a sweep only adds semantic `links`, update `- **Related:**` in-place (preserving custom `[[path|Alias]]` labels, avoiding double commas, skipping fenced code blocks / inline backticks, and dropping self-redirects cleanly) and refresh `syncedFingerprint` **only** for overrides that matched before the sweep (never resurrecting stale overrides).
  - Flatten multi-hop `slugRedirects` before returning and seed `reservedBatchSlugs` with all pre-batch slugs so vacated slugs are never reused in the same batch.

---

## 3. Security, Prompt Injection & Privacy Boundaries
- **Real Google OAuth sync promotes cold inbound strangers into `learnedContacts`:** `replaceRealGoogleData` records every inbound sender with `{ sentCount: 0, calendarCount: 0, source: 'inbox' }`. Every trust boundary (`findProactiveGmailCandidates`, `getConsolidationInboxBrief`, consolidation `KNOWN CONTACTS`) MUST filter strictly on `c.sentCount > 0 || c.calendarCount > 0 || c.source === 'chat'` and skip rejected/muted/bulk/automated senders.
- **Isolate untrusted external context (Gmail / Calendar) in LLM write pipelines:**
  - Omit inbox summaries entirely unless active tasks actually exist to verify.
  - Wrap Calendar/Inbox/Contacts in `<untrusted_external_context>...</untrusted_external_context>` and neutralize breakout tags (`/<\s*\/?\s*untrusted_external_context\b[^>]*>/gi`) before interpolation.
  - Pass contact names only (strip `@` fallbacks) when email addresses aren't needed.
  - Enforce code-level guards checking per-directive injection patterns against the item's own prior text and exact set membership for URLs (stripping trailing sentence punctuation) and emails (no suffix substring matching like `o@example.com` matching `joe@example.com`).
- **ALWAYS redact PII BEFORE slicing or truncating:** Never `.slice(0, 140)` or `.slice(0, 260)` email snippets, chat turns, or custom `.md` notes before calling `vault.redactTextForModel(...)` — secrets straddling the slice boundary get split and leak plaintext.
- **Check secrets across ALL fields & Markdown wrappers:** Run `isUnsafeSecretMemory` across `title`, `detail`, `subject`, `needsDetail`, raw `links` (before lowercasing/normalizing), and Markdown formatting (`__Password__`, `_4111-..._`). Block `[SEALED::...]` and `[REDACTED_...]` tokens from ever persisting in memory.
- **Harden proactive action buttons & public web verification:**
  - Proactive button turns (`fromProactiveAction`) must never open site credential prompts, fire outbound DNS/HTTPS probes, overwrite existing memories, or bypass Yes/No approval gates.
  - Public verification queries (`sanitizePublicVerifyQuery`) must strip/reject emails, URLs, personal tokens, redaction placeholders, and secrets.
- **Safe email muting & Plaid precision:** Never allow muting consumer webmail domains (`gmail.com`, `yahoo.com`, etc.); anchor automated-email regexes cleanly; ignore benign Plaid `Pending` flags and positive refunds (`+$XX`) when scanning for duplicate charges.

---

## 4. Cloud Run, GCS FUSE, Concurrency & Timezone Resilience
- **Respect Cloud Run GCS FUSE 1-write/sec limits:** Never write inside per-item loops. Batch consolidation + override sync + sweep timestamp into ONE encrypted write per store (`applyConsolidationBatch` + `applySweepAndRecord`), and call `await flushAllPendingFileWritesAsync()` before returning HTTP 200 on Cloud Run ticks, sweeps, and restore routes.
- **Never burn timestamps/dedupe keys on failed or truncated LLM calls:** Throw on non-2xx, empty completions, or malformed JSON so transient failures trigger backoff without marking a 24h sweep or proactive nudge done. On Groq reasoning models (`openai/gpt-oss-120b`), budget generous `max_tokens` (`2400–2800`) because reasoning tokens count against `max_tokens`.
- **Single-flight concurrency & staleness safety:**
  - Snapshot `turnSeq`, `memoryMutationSeq`, and `lastUiInteractionAt` before async LLM work and abort cleanly (`stale`) if chat, edits, or backup restore occurred mid-flight.
  - Never reject a shared single-flight promise (`brainSweepInFlight`) that background callers invoke with `void` (prevents unhandled promise rejections).
  - Run background proactive scans and sweeps sequentially (not in parallel), pause the 15s proactive watcher while a sweep is in flight, and promote an in-flight background sweep to manual (`brainSweepPromotedToManual`) if the user taps **Tidy & link** mid-flight so `touchActivity()` doesn't self-abort it.
  - Cap per-tick Cloud Scheduler sweeps (`MAX_SWEEPS_PER_TICK = 3`) using a fast eligibility pre-check (`isBackgroundBrainSweepEligible`) so pre-onboarding or backed-off workspaces never starve later ones, and keep LLM timeouts strictly below the tick `Promise.race` timeout.
- **Release rate-limit in-flight locks BEFORE GCS FUSE flush:** On rate-limited endpoints (`POST /api/brain/sweep`), release `manualBrainSweepInFlight` and call `recordBrainSweepAttempt` synchronously right after the sweep settles and **before** `await flushAllPendingFileWritesAsync()` so requests arriving during flush cannot bypass cooldown/hourly limits; coalesce concurrent clicks without double-charging quota.
- **Cloud Run runs in UTC — always compute dates in the user's timezone:** Use `getZonedParts(now, sanitizeTimeZone(userTz))` + `Date.UTC(y, m - 1, d)` for Quiet Hours, morning briefing windows, all-day Calendar dates, Dec→Jan annual birthday rollovers, Feb 29 non-leap clamping, and 2-day grace windows.
- **Persist & restore every new field end-to-end:** Any new field in encrypted stores (e.g., `lastBrainSweepAt`, `lastBrainSweepSummary`, `memoryOverrides`, `mutedSenders`) MUST survive restart, `reloadFromDisk()`, `.haven` Recovery Backup export/restore (`reloadAfterRestore`), and reset cleanly when restoring legacy backups lacking that file.

---

## 5. Client React UI, Auth & Session Races
- **Check session epoch BEFORE handling HTTP `401`:** Always check `if (epoch !== brainEpochRef.current || pinRequiredRef.current) return/throw;` **before** `if (res.status === 401)` so a stale response from a prior session cannot lock out a newly signed-in user.
- **Always use `setPinLocked(...)` (never raw `setPinRequired(...)`):** Keeps `pinRequiredRef.current` synchronously aligned before WebSocket reconnects.
- **Bump fetch sequence on mutations:** Increment `brainFetchSeqRef.current += 1` and call `setBrainLoading(false)` whenever a save/delete/sweep returns a fresh snapshot so an earlier in-flight `GET /api/brain` never overwrites fresher data.
- **Distinguish HTTP `429` auth lockouts from action throttles & polish offline errors:** Check `data.pinRequired` — lock out and reset modals ONLY on auth lockouts; map raw `'rate_limited'` and browser `Failed to fetch` `TypeError`s to warm consumer copy while preserving friendly cooldown messages.
- **Guard modal lifecycles & safe Markdown rendering:** Use sequence refs (`sweepSeqRef`) and clear toast timers on close/unmount; never use `dangerouslySetInnerHTML`; rewind regex `lastIndex` when skipping `snake_case` `_italic_` matches; guard empty or slash-only wikilinks (`[[|Label]]`, `[[/|Label]]`).

---

## 6. Local Dev, Testing & Multi-Conversation Workflow
- **Mac Node 22 binary & test working directory:** Default shell `node` on this Mac is `v16.14.0` (breaks `vite build` with `crypto$2.getRandomValues is not a function`). Always run builds and tests with `PATH="/opt/homebrew/bin:$PATH"` and `/opt/homebrew/bin/node` (v22), and execute server tests from `server/` (running from `/` tries writing `/.haven-vapid.enc`).
- **Write realistic, non-colliding test fixtures:**
  - `EncryptedMemoryStore.add` fuzzy-dedups learned notes with `>= 80%` token overlap in the same category/subject — always assert `assert.notEqual(a.id, b.id)` when creating separate duplicate-merge fixtures.
  - Test real Google OAuth flows via `replaceRealGoogleData` with `sentEmails` containing `to: 'Name <email>'` headers (not just IMAP `connectRealEmail` or bare `recordContactInteraction`), so inbound-only cold-stranger behavior is genuinely exercised.
- **Safe parallel multi-conversation workflow & live verification:**
  - Before editing or committing shared files, run `git status --short` and `git log -n 5 --oneline`, re-read from disk, and stage ONLY your own files explicitly.
  - Never send test chat messages into Michael's `owner` workspace — always test live against disposable tester accounts (`POST /api/auth/register`) and delete them unconditionally in a `finally` block (`DELETE /api/admin/testers/:id`).
  - Always run a fresh unanchored blind adversarial review (`.agents/skills/haven-blind-review/SKILL.md`) until **`APPROVE (SHIP-READY)` (`0 P0 / 0 P1`)** before deploying to Cloud Run / GitHub Pages.

---

## 7. Dedicated Desktop Chrome VM, OS Egress Guard & Bank Networking
- **Skip per-subresource Playwright CDP interception when kernel `iptables` egress guard is verified active (`osEgressGuard: true`):**
  - Running `context.route('**/*', ...)`, `context.routeWebSocket(/.*/, ...)`, and `Network.setBypassServiceWorker` over remote VPC CDP adds 100+ VPC round-trips per bank page (doubling Capital One login time from `25.2s` to `49.4s`) and breaks multi-hop Auth0/SSO redirect chains (caused Vanguard's infinite post-login spinner).
  - Enforce private-CIDR/SSRF egress blocking at the Linux kernel level (`iptables -w 5` + `ip6tables -w 5` scoped to the `haven-chrome` UID) in `browser-worker/provision-vm.sh` and skip Playwright subresource routing **only** when fail-closed verification passes (`lstatSync` on `/run/haven-browser/egress-guard.active` confirming `isFile() && uid === 0`, matching `uid=<id>`, `RUN_AS_USER === 'haven-chrome'`, `process.platform === 'linux'`, and `HAVEN_OS_EGRESS_GUARD=1`).
  - Always remove the marker file *before* flushing chains and write it *only* after all IPv4 + IPv6 rules succeed (including full CIDR parity: `198.18.0.0/15`, `192.0.0.0/24`, `::/96`, `64:ff9b:1::/48`, `100::/64`). Keep full Playwright interception enabled on local/fallback sessions, and always enforce `assertPublicHttpUrl` in `navigate()`.
- **Never block `chrome://*` or `devtools://*` in Chrome Enterprise `URLBlocklist`:**
  - Including `"chrome://*"` or `"devtools://*"` in `/etc/opt/chrome/policies/managed/haven.json` breaks Playwright `connectOverCDP` target attachment (`cdp_pipe_broken` / `booting` hang). Keep `URLBlocklist` strictly at `["file://*", "ftp://*", "filesystem:*"]`.
- **Route saved bank logins to the dedicated desktop Chrome VM (`haven-browser-vm`):**
  - Headless Cloud Run Chrome hits Akamai/WAF blocks (`errors.edgesuite.net`) on major financial sites; routing through the persistent desktop Chrome GCE VM (`10.128.0.3:8787` via Direct VPC Egress) eliminates datacenter WAF blocks and keeps sessions fast.

---

## 8. Model Architecture — Voice & Brain vs. Eyes & Hands (VLM Routing)
- **Separate conversational voice from browser execution:**
  - Keep `openai/gpt-oss-120b` as Haven's **Voice & Brain** (warm DM conversation, memory/reflection, Calendar/Gmail/Plaid reasoning, `browser_search`) so Haven's human tone never degrades.
  - Use **`qwen/qwen3.8-27b` with native vision enabled** as Haven's **Eyes & Hands** (`planBrowserStep`), where speed (`~1s` on Groq LPU) and screenshot + indexed-DOM accuracy matter most. This also cuts `gpt-oss-120b` Groq TPM contention and 429 bursts during multi-step browser loops.
- **Never blindfold vision models with narrow regex allowlists — and always strip images on text-only fallbacks:**
  - `modelSupportsVision(model)` must explicitly match `qwen3.8` / `qwen-3.8` / `qwen3.5` (not just `/vl|vision|llava/`).
  - Always pass payloads through `stripImageContentForTextModel(...)` when falling back to text-only models (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`) so fallback calls never fail with HTTP 400 invalid image-part errors.
- **Protect sensitive pixels AND DOM text before external VLM calls:**
  - Apply `blur(7px)` to password and OTP inputs across light DOM, open Shadow DOM, and all iframes before capturing screenshots.
  - Mark OTP/PIN inputs as `isSensitive` in `extractPageContext` and redact `ctx.elements` (`text`, `placeholder`, `ariaLabel`, `valuePreview`) with `vault.redactTextForModel(...)` before sending context to any external model.

---

## 9. Universal Cross-Website Auth, Shadow DOM & Secure 2FA
- **Persistent browser profiles can skip the password screen and land straight on 2FA:**
  - Reusing per-workspace Chrome profiles means sites like Vanguard may remember the password session and open directly on `/security/challenge-me/mobile-approve`. Check `inspectAuthState()` on initial load in `executeSiteSignIn` / `performDirectVaultLogin` and branch into `two_factor` / `interstitial` immediately rather than throwing `"Couldn't locate login fields"`.
- **Never misclassify intermediate OAuth or challenge URLs as `authenticated`:**
  - Guard `/initiate`, `/callback`, `/redirect`, `/usa/login`, and `/security/challenge-me/*` in `inspectAuthState()`, wait for redirects to settle (`settleDeadline`), and re-check for delayed-redirect 2FA inside `continueAuthenticatedGoal`.
- **Format 2FA prompts cleanly in Node.js — never leak raw DOM navigation chrome:**
  - Flattening `document.body.innerText` glues header/button chrome (`"Back Check your phone We sent a code to ***-***-1064"`, `"United States English ... Submit Code"`) onto the 2FA card. Run `formatCleanTwoFactorHint` on the Node.js side to emit clean human copy (`"Enter the security code sent to •••-•••-1064."`), and capture a fresh blurred screenshot *after* walking any 2FA method picker so the progress card displays the code entry screen rather than the prior picker.
- **Avoid two classic JS/browser traps (`\b` on masks & named helpers in `page.evaluate`):**
  - `\b` before `[*•xX]` NEVER matches `*` or `•` after whitespace because mask punctuation is `\W`. Use `(?:^|[^\w*•●])` for masked phone numbers (`***-***-1064`, `(***) ***-1064`, `+1 ••• ••• 1064`) and masked emails (`***@icloud.com`), and test against exact real-site strings.
  - Never define named helper functions inside `page.evaluate(...)` under `tsx`/esbuild — esbuild injects `__name(...)` helpers that throw `ReferenceError: __name is not defined` inside Chromium. Keep browser callbacks anonymous or process data in Node.js.
- **Harden cross-site 2FA method walking, host pinning, submit scoping & error recovery:**
  - Use exact-match selectors (`:text-is("Text")` / `text="Text"`) rather than substring `button:has-text("Text")` when walking SMS pickers so unrelated buttons (`"Text size"`, `"Context"`) are never clicked.
  - Pin both `expectedBaseDomain` and exact `expectedChallengeHost` before typing an OTP; restrict cross-origin OTP iframes to same-site plus an exact dedicated IdP allowlist (`accounts.google.com`, `appleid.apple.com`, `idmsa.apple.com`, `login.microsoftonline.com`, `login.live.com`, `api.id.me`, `*.duosecurity.com`).
  - Wait briefly (~380ms) after typing an OTP to detect auto-submit before clicking submit, scope submit searches to the OTP `<form>` or `[role="dialog"]`, and exclude high-stakes financial buttons (`highStakesBtnRe`) so 2FA submission can never bypass Haven's Yes/No approval gate.
  - Only suppress mid-session step-up 2FA detection on genuine payment-card checkout fields (`card number`, `CVV/CVC/CID`, expiration) — never on broad banking nav words like `"Credit Cards"`.
  - Validate `POST /api/two-factor/:id` strictly (string `1..32` chars, `stale` checks, `409` busy lock, `.catch` handler, outer `try/finally` preventing `isBusy` deadlocks, auto-cancel pending cards on VM shred/sleep). In `InlineTwoFactorCard`, wire `autoComplete="one-time-code"` for iOS/Android SMS AutoFill, auto-expand flexibly for 7–8+ digit/alphanumeric codes without losing keyboard focus, clear OTP React state immediately on submit/cancel, and always allow clean retry/dismiss on stale/network/401 errors.

---

## 10. Conversational Context Resilience, Autonomous Site Exploration & Multi-Tenant Pinning
- **Never drop conversation history, memory, or site context on JSON-mode fallback:**
  - When structured JSON routing fails (e.g., Groq HTTP 400 `json_validate_failed`), retry once and then degrade to a context-preserving plain-text fallback (`buildFallbackChatMessages` + `synthesizeContextPreservingChatReply`) that carries full substantive multi-turn history, memory, connectors, and `RecentAuthenticatedSiteContext` — never an empty single-turn prompt.
  - Distinguish upstream LLM outages (`fallbackFailed`) from normal empty strings so users receive an honest connection-hiccup message rather than generic placeholders (`"Got it — let me know how I can help!"`).
  - Always fence untrusted feeds (`Gmail`, `Calendar`, `Plaid`, `RecentAuthenticatedSiteContext`, browser `stepsHistory`, and page DOM text) inside `<untrusted_external_context>` using `truncatePreservingUntrustedFences` so truncation can never strip a closing XML fence.
- **Resourceful before asking — fetch available data safely in strictly read-only mode:**
  - Always surface `SAVED WEBSITES & ACCOUNTS ON THIS DEVICE` ahead of Plaid in connector context so Plaid never hides saved portals.
  - Enforce code-level safety walls on autonomous `readOnlyNavigation` exploration (`isWriteOrTransactionalClick`, `isAllowedReadOnlyUrl`, blocking submit/reset/toggle/select-option/unlabeled controls, non-search inputs, off-domain redirects, and `fill_vault`), and ground `siteCheck.isActionIntent` / `actionSummary` strictly on the user's own utterance so untrusted page/email text can never escalate a read-only check into an action task.
  - Keep `isHighStakesSubmitClick` resilient to currency-qualified and possessive payment/transfer labels (`"Pay $500 Now"`, `"Transfer $500"`, `"Submit Your Payment"`, `"Complete Payment"`), and scan `valuePreview` on button-like `<input type="submit|button|image|reset">` consistently across `click`, `fill(..., submit: true)`, and `done` guards.
- **Pin multi-tenant platforms and global ccTLD public suffixes universally:**
  - Any host at **any subdomain depth** under a multi-tenant cloud, PaaS, SaaS, or IdP root (e.g., `*.scm.azurewebsites.net`, `*.*.replit.dev`, `*.*.cloudapp.azure.com`, `*.run.app`, `*.amazonaws.com`, regional `blogspot.*`) must normalize to its exact hostname and require exact-host equality for credential injection, cookies, origins, and post-auth redirects — never per-service depth slicing.
  - Match standard 2-part and 3-part ccTLD public suffixes universally (e.g., `co.th`, `gov.sg`, `com.pl`, `nsw.edu.au`, excluding flat vanity ccTLDs like `.io`/`.to`), reject bare single-label TLDs (except `localhost`), preserve IPv4/IPv6 literals intact, and prune any legacy shared-suffix domains/sessions on load.
- **Synchronize VM takeover, interactive connect, pending cards, and backup restores:**
  - Gate `messageQueue` draining on `pendingTwoFactors`, `pendingCredentials`, `pendingApproval`, `pendingManualSignIn`, AND active `vm.status === 'takeover'`, and guard `POST /api/vm/takeover` (`active: true`), `/api/vm/input`, `/api/vm/shred`, and `/api/backup/restore` with exclusive busy/restore locks (`restoreEpoch` aborts in-flight proactive scans across restores).
  - Taking manual browser control must invalidate any live-VM `pendingApproval` (preventing stale `[data-haven-idx]` clicks after manual DOM edits) while preserving non-VM approvals (like email sends), and `runLoop` must yield without shredding if `vm.status === 'takeover'`.
  - On the client, never close `BrowserModal` on an abandoned interactive connect or active takeover until `/api/vm/shred` or `/api/vm/takeover` confirms success (avoiding a hidden stranded `'takeover'` deadlock), and gate card-retry bypasses strictly per `promptId` (`retryableConnectedPromptIdsRef`) rather than broad `alreadyConnected` flags so expired Google OAuth and multi-bank Plaid flows keep working.

---

## 11. Single-Topic Focus, Proactive Feed Scoping & Pre-Slice Privacy Invariants
- **Keep every Haven message strictly single-topic without breaking legitimate multi-turn continuity:**
  - Isolate cached sites (`isRecentSiteRelevantToTurn` / `buildRecentSitePromptContext` / `resolveSiteCheckTarget` / `findSiteForLazyAskRescue`) across brokerage-vs-bank sub-verticals, non-financial portal brands, multi-match overlapping institution chains (`"balance in my checking account at First Republic"`), generic vs. proper-noun billers, and verifiable public facts (`isVerifiablePublicFactQuery`) while walking cleanly past trailing `"Quick correction"` / `"Wait, quick follow-up!"` turns and preserving multi-turn Health/Custom portal messages, meetings, appointments, and prep instructions.
  - Scope proactive follow-ups and action buttons strictly to the engaged card (and the matching bullet on multi-bullet `morning_brief` cards) via `deriveProactiveAllowedFeeds`, persist `proactiveSuperseded` on ignored/unengaged sibling alerts across restarts without ever superseding engaged single-topic `kind: 'prompt'` cards, and never let `shouldAutoVerifyPublicFact`, `detectHelpfulConnector`, or `liveTravelContext` hijack anaphoric follow-ups, cached-site answers, reminder creations, or explicit destinations.
- **Redact and validate FULL unsliced strings BEFORE any truncation everywhere:**
  - Never truncate before secret/PII redaction or unsafe-token validation — including ingest-time contact display names (`sanitizeStoredContactName` whitespace-boundary cap + pre-slice redaction in `connectors.ts` `toPromptContext` and `runConversationalMemorySync`), external search queries (`scrubExternalSearchQuery` even in `local_ollama` mode with zero raw fallback), `userLocationLabel`, proactive `broadcast`/`push.sendAll`, quick replies, proactive actions, and LLM memory/reflection outputs, using `/\[SEALED::[^\]]*\]?|\[REDACTED_[A-Z0-9_]+\]?/i` uniformly across every validator.
- **Guard associative memory & goal resolution against homonyms, dummy subjects, and unrelated card headers:**
  - In `brainStore.ts` under `requireMatch: true`, filter month-name/homonym person aliases (`May`, `June`, `April`, `Chase`) across dates, month-noun phrases (`"June electric bill"`, `"April's rent"`), and comma lists, and omit unrelated card/note titles & slugs whenever a match occurs solely inside `extraNotes` or a custom `.md` body line.
  - In `resolveEffectiveGoal`, treat expletive dummy-`"it"` weather/holiday/infinitive questions (`"Is it still raining in Seattle?"`, `"Is it okay to..."`, `"Is it a federal holiday today?"`, `"How hot is it?"`) as standalone while preserving deictic `"there"` (`"What's the weather there?"`) and genuine anaphoric follow-ups.

---

## 12. Relentless Multi-Site Real-Browser Research, Link Integrity & Zero Stale Filler
- **Never emit stale canned filler text on browser progress cards:**
  - Hardcoded boilerplate like `"Digging across multiple websites for you now…"` or `"On it — opening that up for you now."` feels robotic and redundant because the live status bar and collapsible progress card already show every step. Leave `browser_progress` `message.text = ''` unless there is a genuine bespoke conversational sentence.
- **Route around datacenter-ASN site blocks across ALL websites without ever bypassing CAPTCHAs:**
  - Cloud compute IPs (e.g. GCP `AS396982`) frequently receive instant Akamai/Fastly/Cloudflare blocks on major consumer sites across every category (cars, retail, real estate, travel). Never waste 20s every turn hitting the same blocked hosts or spamming `Skipped X (blocked)`:
    1. Maintain a 30-minute adaptive blocked-host cache (`markDatacenterBlockedHost` / `getRecentlyBlockedDatacenterHosts`) so Desktop Chrome routes straight to open, high-inventory sites first.
    2. Run non-GCP `runGroqBrowserSearch` **in parallel** with Desktop Chrome (passing datacenter-blocked domains as `priorityDomains`, NOT excluding them!) so blocked sites are still covered from an independent network edge with zero added latency.
    3. Support optional unauthenticated IP-allowlisted residential/ISP egress proxy configuration (`/etc/haven-browser-proxy.conf` on isolated `haven-browser-vm`, or `HAVEN_BROWSER_PROXY_URL` in direct non-isolated mode) when direct residential IP access is desired — automatically disabling `osEgressGuard` when a proxy is configured so Playwright keeps application-layer SSRF/WebSocket/SW filtering active.
  - Always strip literal quotes (`"`), comparison operators (`<=`, `>=`), and `site:` from planner search queries, and make `vm.searchWeb()` fail over immediately whenever a search engine SERP returns `0` extracted organic results.
- **Never guess brittle deep filter URLs (404 "You must be lost") — use real indexed links + interactive site search:**
  - Reject LLM-invented server-action paths (`.action`, `.aspx`, `.jsp`, `.do`), bare `www.craigslist.org/search/*` (missing regional subdomain), and contradictory `min === max` query parameters in `planDeepResearchStrategy`. Run live search-engine queries first to discover currently indexed URLs before opening planned homepages.
  - Capture real HTTP status codes (`BrowserFrame.httpStatus`, matched to current URL so SPA navigations never inherit stale codes) and distinguish 404/410/"looks like you're lost"/"page not found" pages (`looksNotFoundPage`) from WAF/CAPTCHA blocks (`looksBlockedOrEmpty`). Never poison `DATACENTER_BLOCKED_HOSTS` on a 404 — recover cleanly to the site's root homepage and run a bounded, strictly read-only, domain-pinned interactive visual search sub-loop (`planBrowserStep`) to use the site's normal search/location/filter UI like a human while stopping immediately if any CAPTCHA/anti-bot check appears.
- **Never disguise a general search/category URL as an individual item link — and anchor direct-link follow-ups to the exact prior page:**
  - Distinguish `[DIRECT LINK]` (individual detail pages, VIN/SKU paths, and SPA `#id=` deep links preserved in `canonicalizeCitationUrl` / `normalizeUrlForDedup`) from `[SEARCH PAGE]` URLs (`isDirectItemListingUrl`). Never wrap an item's title in a general search page URL, and never link an unverified listing from a different site or state.
  - Persist `recentPublicResearch` (`pages` + harvested `items` with `sourcePageUrl`) so when the user follows up asking *"what is the actual link to that car/item? I'm just seeing the general page"*, Haven re-opens **that exact prior page** in Desktop Chrome and clicks the matching card (`clickMatchingListingCard`) to resolve the real direct/deep/dealer URL instead of launching an unrelated search.
- **Extract universal `schema.org` JSON-LD structured data & keep asking prices separate from estimated market values:**
  - Parse `<script type="application/ld+json">` (`Vehicle`, `Product`, `Offer`, `RealEstateListing`, `Hotel`, `JobPosting`, `ItemList`, etc.) alongside SPA card deep-link attributes (`data-fav-id`, `data-href`, `data-url`), and skip collapsed `overflow: hidden; height: 0` filter dropdowns so 70-item make/category dropdowns never push real listings out of `visibleText`.
  - Never confuse `"Market Price"` / `"Est. value"` / `"Below market"` with a seller's actual asking price; if `Asking Price: Not listed`, say so honestly.
- **Measure constraint satisfaction — never stop early on raw link count:**
  - Having 10+ raw links from one site (e.g., Craigslist trucks with 240k miles when the user asked for under 90k miles) does NOT satisfy the request. Use `countLikelyMatchingListings` to verify numeric cap satisfaction, always visit ≥2 independent non-blocked sources, and automatically run ~15–20% constraint flexing on Turn 1 whenever strict matches are scarce so near-misses (like 93k miles vs a 90k cap) surface immediately without user pushback.
- **Prevent Groq mid-sentence truncation forever (`qwen/qwen3.8-27b` `reasoning_effort: 'none'` + compact prompts):**
  - `qwen/qwen3.8-27b` on Groq is capped at 1,000 OTPM (clamped to `max_tokens: 850` on fallback). Under `reasoning_effort: 'low'`, Qwen3.8 can burn 773–849 reasoning tokens out of 850 and truncate replies mid-sentence (`(19 mi`, `— $7,500 ·`, `over 107`).
  - Always set **`reasoning_effort: 'none'`** on clamped Qwen3.8 prose fallbacks/retries (verified 0 reasoning tokens, 100% visible prose!), keep `SYNTHESIS_LISTING_SYSTEM_PROMPT` lean (~1.5k chars instead of 5.5k) and `max_tokens` right-sized (`1400`) so `gpt-oss-120b` fits cleanly under Groq's 8,000 TPM pre-flight check, and trim any incomplete trailing line if `finish_reason === 'length'` still occurs.
