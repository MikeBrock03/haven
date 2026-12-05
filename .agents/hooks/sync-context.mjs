#!/usr/bin/env node
/**
 * Antigravity Workspace Lifecycle Hook for Haven cross-conversation sync.
 *
 * - SessionStart: injects a concise live git + track summary so every new Haven
 *   conversation starts synced with commits from all other conversations.
 * - PreInvocation: detects if ANOTHER conversation committed new code or left
 *   uncommitted edits since this conversation's last turn, and injects ONE short
 *   sync notice (zero noise when nothing changed).
 * - PostToolUse (run_command|edit_file|write_file): updates this conversation's
 *   own baseline so it never self-alerts on its own edits or commits, while all
 *   OTHER conversations immediately get notified on their next turn.
 *
 * Compatible with Node 16+ (zero external deps, fail-open to `{}`).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// .agents/hooks/sync-context.mjs -> repo root is ../..
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const STATE_DIR = path.join(os.tmpdir(), 'haven-agy-sync');

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
  } catch {
    return '';
  }
}

function stateFileFor(convoId) {
  const safe = String(convoId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return path.join(STATE_DIR, `${safe}.json`);
}

function loadState(convoId) {
  try {
    const f = stateFileFor(convoId);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

function saveState(convoId, state) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(stateFileFor(convoId), JSON.stringify(state), 'utf8');
  } catch {
    // non-fatal
  }
}

function respond(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function injectMessage(text) {
  respond({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: text,
        },
      },
    ],
  });
}

try {
  const raw = readStdin();
  const payload = raw ? JSON.parse(raw) : {};
  const event = String(payload.hookEventName || '');
  const convoId = String(payload.conversationId || 'default');

  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
  const headFull = git(['rev-parse', 'HEAD']);
  const headShort = headFull ? headFull.slice(0, 7) : 'unknown';
  const dirtyLines = git(['status', '--porcelain'])
    .split('\n')
    .filter(Boolean);
  const dirtySig = dirtyLines.slice(0, 20).join('|');

  if (!headFull) {
    respond({});
    process.exit(0);
  }

  // 1. PostToolUse: suppress false self-alerts when THIS conversation edits files or commits,
  //    while preserving prev.headFull on non-git tools so background commits from OTHER convos still alert!
  if (event === 'PostToolUse') {
    const prev = loadState(convoId);
    const toolName = String(payload?.toolCall?.name || '');
    const cmd = String(payload?.toolCall?.args?.CommandLine || '');
    const isGitHeadCmd =
      toolName === 'run_command' && /\bgit\s+(commit|merge|pull|rebase|cherry-pick|checkout|reset)\b/.test(cmd);

    if (isGitHeadCmd) {
      saveState(convoId, { headFull, headShort, dirtySig, updatedAt: Date.now() });
    } else if (prev) {
      saveState(convoId, {
        headFull: prev.headFull || headFull,
        headShort: prev.headShort || headShort,
        dirtySig,
        updatedAt: Date.now(),
      });
    }
    respond({});
    process.exit(0);
  }

  // 2. SessionStart: inject live snapshot of recent commits across all Haven tracks
  if (event === 'SessionStart') {
    const recent = git(['log', '-n', '8', '--pretty=format:- %h (%cs) %s']);
    saveState(convoId, { headFull, headShort, dirtySig, updatedAt: Date.now() });
    const dirtyNote =
      dirtyLines.length > 0
        ? `\nUncommitted files currently in repo (${dirtyLines.length}): ${dirtyLines.slice(0, 8).join(', ')}`
        : '\nWorking tree: clean.';
    injectMessage(
      `[Haven Live Brain Sync] Repo is on \`${branch}\` @ \`${headShort}\`.\nRecent commits across all Haven conversations:\n${recent}${dirtyNote}\nBefore editing shared files (agentOrchestrator.ts, index.ts, App.tsx, types.ts), always read the latest version from disk and check docs/BRAIN.md + docs/LESSONS_LEARNED.md.`
    );
    process.exit(0);
  }

  // 3. PreInvocation: ONLY inject if HEAD changed (another convo committed!) or new uncommitted edits appeared
  if (event === 'PreInvocation') {
    const prev = loadState(convoId);
    if (!prev) {
      saveState(convoId, { headFull, headShort, dirtySig, updatedAt: Date.now() });
      const recent = git(['log', '-n', '5', '--pretty=format:- %h (%cs) %s']);
      const dirtyNote =
        dirtyLines.length > 0
          ? `\nUncommitted files currently in repo (${dirtyLines.length}): ${dirtyLines.slice(0, 8).join(', ')}`
          : '';
      injectMessage(
        `[Haven Live Brain Sync] Synced baseline on \`${branch}\` @ \`${headShort}\`:\n${recent}${dirtyNote}\nConsult docs/BRAIN.md before major edits.`
      );
      process.exit(0);
    }

    const headChanged = prev.headFull && prev.headFull !== headFull;
    const newlyDirty = Boolean(dirtySig) && dirtySig !== prev.dirtySig;

    if (!headChanged && !newlyDirty) {
      respond({});
      process.exit(0);
    }

    saveState(convoId, { headFull, headShort, dirtySig, updatedAt: Date.now() });
    const parts = [];
    if (headChanged) {
      const newCommits =
        git(['log', `${prev.headFull}..${headFull}`, '--pretty=format:- %h (%cs) %s']) ||
        git(['log', '-n', '3', '--pretty=format:- %h (%cs) %s']);
      const changedFiles = git(['diff', '--name-only', `${prev.headFull}..${headFull}`])
        .split('\n')
        .filter(Boolean)
        .slice(0, 15);
      parts.push(
        `[Haven Cross-Conversation Sync] Another conversation updated \`${branch}\` (\`${prev.headShort}\` -> \`${headShort}\`):\n${newCommits}\nChanged files: ${changedFiles.join(', ') || '(none)'}\nRe-read any overlapping files before editing and consult docs/BRAIN.md.`
      );
    }
    if (newlyDirty) {
      parts.push(
        `[Haven Working-Tree Warning] Uncommitted changes detected in shared repo: ${dirtyLines.slice(0, 10).join(', ')}. Avoid overwriting overlapping files and stage only your own files explicitly.`
      );
    }
    injectMessage(parts.join('\n\n'));
    process.exit(0);
  }

  respond({});
} catch {
  // Always fail open so hooks never block a conversation
  process.stdout.write('{}');
}
