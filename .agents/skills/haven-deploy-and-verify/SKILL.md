---
name: haven-deploy-and-verify
description: >-
  Build, push to GitHub Pages, deploy Haven to Google Cloud Run (us-central1,
  project links-434007), and verify live production endpoints using an isolated
  disposable tester workspace with guaranteed cleanup. Use whenever deploying or
  verifying Haven changes in production.
---

# Haven Deploy & Live Production Verification

## 1. Local Build & Pre-Push Safety Check
1. Always set PATH first on this Mac:
   ```bash
   export PATH="/Users/michaelbrockman/google-cloud-sdk/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
   ```
2. Build both packages and confirm zero TypeScript/Vite errors:
   ```bash
   cd /Users/michaelbrockman/.gemini/antigravity/scratch/haven
   npm --prefix server run build && npm --prefix client run build
   ```
3. Run `git status --short` and verify **ZERO** secrets or runtime files are staged (`.env`, `*.enc`, `.haven-*`, `workspaces/`, `*.haven`).

## 2. Commit & Push to `main` (Triggers GitHub Pages Deploy)
```bash
unset GITHUB_TOKEN GH_TOKEN
git -c credential.helper= -c credential.helper='!/opt/homebrew/bin/gh auth git-credential' push origin main
```
Check GitHub Pages deployment status (`https://mikebrock03.github.io/haven/`):
```bash
unset GITHUB_TOKEN GH_TOKEN
gh run list -R MikeBrock03/haven --limit 3
```

## 3. Deploy Backend to Cloud Run
```bash
export PATH="/Users/michaelbrockman/google-cloud-sdk/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cd /Users/michaelbrockman/.gemini/antigravity/scratch/haven
gcloud run deploy haven --source . --region us-central1 --project links-434007 --allow-unauthenticated --quiet
```
Service URL: `https://haven-vm6dhoxxxq-uc.a.run.app`

## 4. Isolated Live Production Verification (Mandatory Cleanup)
- **NEVER** send test chat messages into Michael's owner workspace and **NEVER** leave disposable tester accounts behind.
- Verify health: `curl -sS https://haven-vm6dhoxxxq-uc.a.run.app/api/health`
- To test chat/Plaid/connectors live:
  1. Register a disposable workspace via `POST /api/auth/register` (`{ name, handle: "verify-<ts>@haven.test", passcode, inviteCode }` — read `HAVEN_INVITE_CODE` & `HAVEN_ACCESS_PIN` from Cloud Run env without printing them).
  2. Send requests with header `X-Haven-Token: <token>` and poll `GET /api/bootstrap` until `!state.agentBusy`.
  3. **ALWAYS** delete the disposable tester workspace inside a `finally` block via:
     `DELETE /api/admin/testers/<workspaceId>` with header `X-Haven-Pin: <HAVEN_ACCESS_PIN>`, asserting `ok === true`.
