#!/usr/bin/env node
/**
 * Auto-syncs the live snapshot inside docs/BRAIN.md (between AUTO-SYNC markers)
 * from live git history and the tracked/staged workspace file tree.
 *
 * Compatible with Node 16+ (zero external dependencies).
 *
 * Usage:
 *   node scripts/sync-brain.mjs            # Update docs/BRAIN.md in place
 *   node scripts/sync-brain.mjs --stage    # Update docs/BRAIN.md and `git add docs/BRAIN.md` (used by pre-commit)
 *   node scripts/sync-brain.mjs --summary  # Print compact plain-text sync summary
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const BRAIN_PATH = path.join(REPO_ROOT, 'docs', 'BRAIN.md');

const START_MARKER = '<!-- AUTO-SYNC:START -->';
const END_MARKER = '<!-- AUTO-SYNC:END -->';

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return '';
  }
}

function getIndexedFiles() {
  const raw = git(['ls-files']);
  if (!raw) return [];
  return raw.split('\n').filter(Boolean);
}

function listTrackedInDir(indexedFiles, prefix, filterFn) {
  const normPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
  const results = [];
  for (const file of indexedFiles) {
    if (!file.startsWith(normPrefix)) continue;
    const rel = file.slice(normPrefix.length);
    if (!rel || rel.includes('/') || rel.startsWith('.')) continue;
    if (!filterFn || filterFn(rel)) results.push(rel);
  }
  return results.sort();
}

function listTrackedSkills(indexedFiles) {
  const prefix = '.agents/skills/';
  const skills = new Set();
  for (const file of indexedFiles) {
    if (!file.startsWith(prefix) || !file.endsWith('/SKILL.md')) continue;
    const rest = file.slice(prefix.length);
    const parts = rest.split('/');
    if (parts.length === 2 && parts[0]) skills.add(parts[0]);
  }
  return Array.from(skills).sort();
}

function listTrackedServerSubdirs(indexedFiles) {
  const results = new Map();
  for (const file of indexedFiles) {
    if (!file.startsWith('server/')) continue;
    const rest = file.slice('server/'.length);
    const parts = rest.split('/');
    if (parts.length < 2) continue;
    const dir = parts[0];
    if (dir === 'src' || dir === 'tests' || dir === 'node_modules' || dir === 'dist' || dir.startsWith('.')) continue;
    if (!results.has(dir)) results.set(dir, []);
    results.get(dir).push(parts.slice(1).join('/'));
  }
  return results;
}

function summarizeAreas(files) {
  const areas = new Set();
  for (const f of files) {
    if (f.startsWith('browser-worker/')) areas.add('browser-worker');
    else if (f.startsWith('server/tests/')) areas.add('tests');
    else if (f.startsWith('server/brain/')) areas.add('server-brain');
    else if (f.startsWith('server/src/')) areas.add('server');
    else if (f.startsWith('client/')) areas.add('client');
    else if (f.startsWith('docs/') || f === 'AGENTS.md') areas.add('docs');
    else if (f.startsWith('.agents/') || f.startsWith('.githooks/')) areas.add('sync-hooks');
    else if (f.startsWith('scripts/')) areas.add('scripts');
    else areas.add('root');
  }
  return Array.from(areas).slice(0, 4).join(', ');
}

function getRecentCommits(limit = 15) {
  const raw = git(['log', `-n`, String(limit), '--pretty=format:%h|%cs|%s']);
  if (!raw) return [];
  return raw.split('\n').map((line) => {
    const [hash, date, ...subjParts] = line.split('|');
    const subject = subjParts.join('|');
    const changed = git(['diff-tree', '--no-commit-id', '--name-only', '-r', hash])
      .split('\n')
      .filter(Boolean);
    return {
      hash,
      date,
      subject,
      areas: summarizeAreas(changed),
    };
  });
}

function buildAutoSyncBlock() {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
  const headHash = git(['rev-parse', '--short', 'HEAD']) || 'unknown';
  const headDate = git(['log', '-1', '--pretty=format:%cs']) || new Date().toISOString().slice(0, 10);
  const commits = getRecentCommits(15);
  const indexed = getIndexedFiles();

  const serverModules = listTrackedInDir(indexed, 'server/src', (n) => n.endsWith('.ts'));
  const serverSubdirs = listTrackedServerSubdirs(indexed);
  const clientComponents = listTrackedInDir(indexed, 'client/src/components', (n) => n.endsWith('.tsx'));
  const workerFiles = listTrackedInDir(
    indexed,
    'browser-worker',
    (n) => n.endsWith('.mjs') || n.endsWith('.sh') || n === 'package.json'
  );
  const testFiles = listTrackedInDir(indexed, 'server/tests', (n) => n.endsWith('.test.ts') || n.endsWith('.test.mjs'));
  const scriptFiles = listTrackedInDir(indexed, 'scripts', (n) => !n.endsWith('.log'));
  const docFiles = listTrackedInDir(indexed, 'docs', (n) => n.endsWith('.md'));
  const skills = listTrackedSkills(indexed);
  const hookFiles = listTrackedInDir(indexed, '.agents/hooks', (n) => n.endsWith('.mjs') || n.endsWith('.sh'));

  const lines = [];
  lines.push(START_MARKER);
  lines.push(`> Auto-synced from git on \`${branch}\` (\`${headHash}\`, ${headDate}) via \`scripts/sync-brain.mjs\`.`);
  lines.push('');
  lines.push('### Recent Shipped Commits (All Tracks)');
  for (const c of commits) {
    const areaBit = c.areas ? ` _[${c.areas}]_` : '';
    lines.push(`- \`${c.hash}\` (${c.date}) — ${c.subject}${areaBit}`);
  }
  lines.push('');
  lines.push('### Live Codebase Inventory (Tracked / Staged)');
  lines.push(`- **Server (\`server/src/\`, ${serverModules.length}):** ${serverModules.map((f) => `\`${f}\``).join(', ')}`);
  for (const [dir, files] of serverSubdirs.entries()) {
    lines.push(`- **Server (\`server/${dir}/\`, ${files.length}):** ${files.sort().map((f) => `\`${f}\``).join(', ')}`);
  }
  lines.push(`- **Client UI (\`client/src/components/\`, ${clientComponents.length}):** ${clientComponents.map((f) => `\`${f}\``).join(', ')}`);
  if (workerFiles.length > 0) {
    lines.push(`- **Desktop Chrome VM Worker (\`browser-worker/\`):** ${workerFiles.map((f) => `\`${f}\``).join(', ')}`);
  }
  if (testFiles.length > 0) {
    lines.push(`- **Automated Tests (\`server/tests/\`):** ${testFiles.map((f) => `\`${f}\``).join(', ')}`);
  }
  lines.push(`- **Scripts (\`scripts/\`):** ${scriptFiles.map((f) => `\`${f}\``).join(', ')}`);
  lines.push(`- **Brain Docs (\`docs/\`):** ${docFiles.map((f) => `\`${f}\``).join(', ')}`);
  lines.push(`- **Workspace Skills (\`.agents/skills/\`):** ${skills.length ? skills.map((s) => `\`${s}\``).join(', ') : '(none)'}`);
  if (hookFiles.length > 0) {
    lines.push(`- **Lifecycle Sync Hooks (\`.agents/hooks/\`):** ${hookFiles.map((f) => `\`${f}\``).join(', ')}`);
  }
  lines.push(END_MARKER);
  return lines.join('\n');
}

function buildCompactSummary() {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
  const headHash = git(['rev-parse', '--short', 'HEAD']) || 'unknown';
  const commits = getRecentCommits(6);
  const dirty = git(['status', '--porcelain'])
    .split('\n')
    .filter(Boolean);

  const lines = [
    `[Haven Live Brain Sync] Branch: ${branch} @ ${headHash}`,
    'Recent commits across all Haven conversations:',
    ...commits.map((c) => `  - ${c.hash} (${c.date}) ${c.subject}${c.areas ? ` [${c.areas}]` : ''}`),
  ];
  if (dirty.length > 0) {
    lines.push(`Uncommitted working tree changes (${dirty.length}): ${dirty.slice(0, 8).join(', ')}`);
  } else {
    lines.push('Working tree: clean');
  }
  lines.push('Reference docs: AGENTS.md, docs/BRAIN.md, docs/LESSONS_LEARNED.md, docs/BROWSER_EXECUTION_ARCHITECTURE.md');
  return lines.join('\n');
}

const args = new Set(process.argv.slice(2));

if (args.has('--summary')) {
  process.stdout.write(buildCompactSummary() + '\n');
  process.exit(0);
}

if (!fs.existsSync(BRAIN_PATH)) {
  process.stderr.write(`[sync-brain] Missing ${BRAIN_PATH}\n`);
  process.exit(0);
}

// During --stage (pre-commit), never clobber or sweep unstaged prose edits in docs/BRAIN.md
if (args.has('--stage')) {
  const unstagedBrain = git(['diff', '--name-only', '--', 'docs/BRAIN.md']);
  if (unstagedBrain) {
    process.stdout.write('[sync-brain] Skipping pre-commit auto-sync (docs/BRAIN.md has unstaged edits)\n');
    process.exit(0);
  }
}

const original = fs.readFileSync(BRAIN_PATH, 'utf8');
const block = buildAutoSyncBlock();
let updated;
const startIdx = original.indexOf(START_MARKER);
const endIdx = original.indexOf(END_MARKER);

if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
  updated = original.slice(0, startIdx) + block + original.slice(endIdx + END_MARKER.length);
} else {
  updated = `${original.trimEnd()}\n\n---\n\n## 6. Live Auto-Synced State\n\n${block}\n`;
}

if (updated !== original) {
  fs.writeFileSync(BRAIN_PATH, updated, 'utf8');
  if (args.has('--stage')) {
    git(['add', 'docs/BRAIN.md']);
  }
  process.stdout.write('[sync-brain] Updated docs/BRAIN.md\n');
} else {
  process.stdout.write('[sync-brain] docs/BRAIN.md already up to date\n');
}
