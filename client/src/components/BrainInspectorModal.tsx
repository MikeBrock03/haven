import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Lock,
  Pencil,
  Plus,
  Trash2,
  Link2,
  ArrowUpRight,
  Check,
  Search,
  FileText,
  BookOpen,
  Sparkles,
  ChevronDown,
  RefreshCw,
} from 'lucide-react';
import type { BrainNoteSummary, BrainSnapshot } from '../types';

interface BrainInspectorModalProps {
  open: boolean;
  assistantName?: string;
  brain: BrainSnapshot | null;
  loading: boolean;
  error: string | null;
  initialPath?: string | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onSweepBrain?: () => Promise<{ deleted: number; updated: number; linked: number; merged: number }>;
  onSaveNote: (path: string, content: string, opts?: { createOnly?: boolean }) => Promise<void>;
  onDeleteNote: (path: string) => Promise<void>;
}

const FOLDER_LABELS: Record<string, string> = {
  system: 'System Mind (Built-in)',
  hub: 'Core Brain',
  tasks: 'Tasks',
  goals: 'Goals',
  plans: 'Plans',
  preferences: 'Preferences',
  lessons: 'Lessons',
  notes: 'Notes',
  topics: 'Topics',
  custom: 'Custom Notes',
};

const FOLDER_ORDER = [
  'hub',
  'tasks',
  'goals',
  'plans',
  'preferences',
  'lessons',
  'notes',
  'topics',
  'custom',
  'system',
];

const DEFAULT_NEW_PATH = 'topics/';
const DEFAULT_NEW_CONTENT = '# New Note\n\n';
const SCRATCHPAD_PLACEHOLDERS = new Set([
  '_Add any personal overview notes or link other notes here._',
  '_Add any personal overview notes or `[[note-name.md]]` links here._',
  '_Add any personal overview notes or [[wikilinks]] here._',
]);

function normalizeWikilinkKey(rawTarget: string): string {
  const clean = rawTarget.trim().replace(/^\/+/, '');
  const lower = clean.toLowerCase();
  if (lower === 'soul' || lower === 'soul.md') return 'SOUL.md';
  if (lower === 'self' || lower === 'self.md') return 'SELF.md';
  if (lower === 'proactive' || lower === 'proactive.md') return 'PROACTIVE.md';
  if (lower === 'reflection' || lower === 'reflection.md') return 'REFLECTION.md';
  if (lower === 'memory' || lower === 'memory.md') return 'MEMORY.md';
  if (lower === 'user' || lower === 'user.md') return 'USER.md';
  return lower.endsWith('.md') ? lower : `${lower}.md`;
}

function isHiddenPeoplePath(notePath: string): boolean {
  const clean = notePath.trim().replace(/^\/+/, '').toLowerCase();
  return clean === 'people' || clean.startsWith('people/');
}

function isHiddenPeopleNote(note: BrainNoteSummary): boolean {
  return note.folder === 'people' || isHiddenPeoplePath(note.path);
}

function stripHiddenPeopleSection(content: string): string {
  const lines = content.split(/\r?\n/);
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s+People\s*&\s*Pets\s*$/i.test(trimmed)) {
      skipping = true;
      continue;
    }
    if (skipping && /^##\s+/.test(trimmed)) {
      skipping = false;
    }
    if (!skipping) {
      out.push(line);
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

function extractScratchpadForEditor(memoryMdContent: string): string {
  const idx = memoryMdContent.search(/^##\s+Personal Scratchpad\s*$/im);
  if (idx < 0) return '';
  const raw = memoryMdContent.slice(idx).replace(/^##\s+Personal Scratchpad\s*$/im, '').trim();
  if (!raw || SCRATCHPAD_PLACEHOLDERS.has(raw)) return '';
  return raw;
}

function formatLastSwept(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffMs = Math.max(0, Date.now() - ts);
  if (diffMs < 60_000) return 'just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  if (diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatSweepSummaryMessage(r: {
  deleted: number;
  updated: number;
  linked: number;
  merged: number;
}): string {
  const parts: string[] = [];
  const pruned = Math.max(0, r.deleted - r.merged);
  if (pruned > 0) parts.push(`${pruned} outdated ${pruned === 1 ? 'note' : 'notes'} removed`);
  if (r.merged > 0) parts.push(`${r.merged} ${r.merged === 1 ? 'duplicate' : 'duplicates'} merged`);
  if (r.updated > 0) parts.push(`${r.updated} ${r.updated === 1 ? 'note' : 'notes'} refreshed`);
  if (r.linked > 0) parts.push(`${r.linked} new ${r.linked === 1 ? 'connection' : 'connections'}`);
  if (!parts.length) return 'Everything looks fresh and connected.';
  return `Tidied: ${parts.join(' · ')}.`;
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_]/.test(ch));
}

function renderInlineSegments(
  line: string,
  noteMap: Map<string, BrainNoteSummary>,
  onFollowLink: (targetPath: string) => void,
  keyPrefix: string,
  depth = 0
): React.ReactNode[] {
  // Tokenize inline `code` FIRST, then [[wikilinks]], **bold**, __bold__, *italic*, and word-bounded _italic_ (zero dangerouslySetInnerHTML)
  const tokenRe = /(`[^`\n]+`|\[\[[^\]\n]{1,220}\]\]|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = tokenRe.exec(line)) !== null) {
    const tok = m[0];
    // Never mangle snake_case identifiers with _italic_ or __bold__ matching; rewind lastIndex to m.index + 1 so later tokens on the line are NEVER swallowed!
    if ((tok.startsWith('_') && tok.endsWith('_')) || (tok.startsWith('__') && tok.endsWith('__'))) {
      const prevCh = m.index > 0 ? line[m.index - 1] : undefined;
      const nextCh = line[m.index + tok.length];
      if (isWordChar(prevCh) || isWordChar(nextCh)) {
        tokenRe.lastIndex = m.index + 1;
        continue;
      }
    }

    if (m.index > lastIndex) {
      parts.push(line.slice(lastIndex, m.index));
    }

    if (tok.startsWith('`') && tok.endsWith('`')) {
      parts.push(
        <code
          key={`${keyPrefix}-code-${idx++}`}
          className="px-1.5 py-0.5 rounded-md bg-[#F4F3EE] font-mono text-[0.78125rem] text-[#18181B]"
        >
          {tok.slice(1, -1)}
        </code>
      );
    } else if (tok.startsWith('[[') && tok.endsWith(']]')) {
      const inner = tok.slice(2, -2);
      const pipeIdx = inner.indexOf('|');
      const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const displayLabel = (pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : rawTarget).trim();
      if (!rawTarget.replace(/^\/+/, '')) {
        parts.push(tok);
        lastIndex = m.index + tok.length;
        continue;
      }
      const canonical = normalizeWikilinkKey(rawTarget);
      if (isHiddenPeoplePath(canonical)) {
        const plainLabel =
          pipeIdx >= 0 && displayLabel
            ? displayLabel
            : rawTarget.replace(/^\/+/, '').replace(/^people\//i, '').replace(/\.md$/i, '');
        parts.push(plainLabel);
        lastIndex = m.index + tok.length;
        continue;
      }
      const targetNote = noteMap.get(canonical.toLowerCase());
      parts.push(
        <button
          key={`${keyPrefix}-wl-${idx++}`}
          type="button"
          onClick={() => onFollowLink(targetNote ? targetNote.path : canonical)}
          className={`inline-flex items-center gap-1 px-2 py-0.5 mx-0.5 rounded-lg text-[0.8125rem] font-semibold transition align-baseline ${
            targetNote
              ? 'bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#146C4B]'
              : 'bg-[#F4F3EE] hover:bg-[#EAE8E0] text-zinc-700 border border-dashed border-black/[0.18]'
          }`}
          title={targetNote ? `Open ${targetNote.path}` : `Create ${canonical}`}
        >
          <Link2 className="w-3 h-3 shrink-0" />
          <span>{displayLabel || canonical}</span>
        </button>
      );
    } else if ((tok.startsWith('**') && tok.endsWith('**')) || (tok.startsWith('__') && tok.endsWith('__'))) {
      const innerText = tok.slice(2, -2);
      const bKey = `${keyPrefix}-b-${idx++}`;
      parts.push(
        <strong key={bKey} className="font-semibold text-[#18181B]">
          {depth < 1 ? renderInlineSegments(innerText, noteMap, onFollowLink, bKey, depth + 1) : innerText}
        </strong>
      );
    } else if (
      (tok.startsWith('_') && tok.endsWith('_')) ||
      (tok.startsWith('*') && tok.endsWith('*'))
    ) {
      const innerText = tok.slice(1, -1);
      const iKey = `${keyPrefix}-i-${idx++}`;
      parts.push(
        <em key={iKey} className="italic text-zinc-600">
          {depth < 1 ? renderInlineSegments(innerText, noteMap, onFollowLink, iKey, depth + 1) : innerText}
        </em>
      );
    }
    lastIndex = m.index + tok.length;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

export const BrainInspectorModal: React.FC<BrainInspectorModalProps> = ({
  open,
  assistantName = 'Haven',
  brain,
  loading,
  error,
  initialPath,
  onClose,
  onRefresh,
  onSweepBrain,
  onSaveNote,
  onDeleteNote,
}) => {
  const [selectedPath, setSelectedPath] = useState<string>('MEMORY.md');
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileListOpen, setMobileListOpen] = useState(false);

  // Editing existing note
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [sweepNotice, setSweepNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Creating new note
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState(DEFAULT_NEW_PATH);
  const [newContent, setNewContent] = useState(DEFAULT_NEW_CONTENT);

  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const savedToastTimerRef = useRef<number | null>(null);
  const sweepNoticeTimerRef = useRef<number | null>(null);
  const sweepSeqRef = useRef<number>(0);

  // Hide background People & Pets notes from the frontend inspector — they remain quietly in encrypted backend memory only
  const notes = useMemo(() => {
    const raw = brain?.notes || [];
    return raw
      .filter((n) => !isHiddenPeopleNote(n))
      .map((n) => ({
        ...n,
        content: n.path === 'MEMORY.md' ? stripHiddenPeopleSection(n.content) : n.content,
        links: n.links.filter((l) => !isHiddenPeoplePath(l)),
        backlinks: n.backlinks.filter((b) => !isHiddenPeoplePath(b)),
      }));
  }, [brain]);

  const visibleTotalLinks = useMemo(
    () => notes.reduce((acc, n) => acc + n.links.length, 0),
    [notes]
  );

  const noteMap = useMemo(() => {
    const map = new Map<string, BrainNoteSummary>();
    for (const n of notes) map.set(n.path.toLowerCase(), n);
    return map;
  }, [notes]);

  const showSavedFlash = () => {
    if (savedToastTimerRef.current) window.clearTimeout(savedToastTimerRef.current);
    setSavedToast(true);
    savedToastTimerRef.current = window.setTimeout(() => {
      setSavedToast(false);
      savedToastTimerRef.current = null;
    }, 1800);
  };

  const showSweepNotice = (msg: string) => {
    if (sweepNoticeTimerRef.current) window.clearTimeout(sweepNoticeTimerRef.current);
    setSweepNotice(msg);
    sweepNoticeTimerRef.current = window.setTimeout(() => {
      setSweepNotice(null);
      sweepNoticeTimerRef.current = null;
    }, 5500);
  };

  useEffect(() => {
    return () => {
      sweepSeqRef.current += 1;
      if (savedToastTimerRef.current) window.clearTimeout(savedToastTimerRef.current);
      if (sweepNoticeTimerRef.current) window.clearTimeout(sweepNoticeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) {
      sweepSeqRef.current += 1;
      if (savedToastTimerRef.current) {
        window.clearTimeout(savedToastTimerRef.current);
        savedToastTimerRef.current = null;
      }
      if (sweepNoticeTimerRef.current) {
        window.clearTimeout(sweepNoticeTimerRef.current);
        sweepNoticeTimerRef.current = null;
      }
      setEditing(false);
      setCreating(false);
      setConfirmDelete(false);
      setSweeping(false);
      setSweepNotice(null);
      setActionError(null);
      setSavedToast(false);
      setSearchQuery('');
      setNewPath(DEFAULT_NEW_PATH);
      setNewContent(DEFAULT_NEW_CONTENT);
      setMobileListOpen(false);
      return;
    }
    if (initialPath) {
      setSelectedPath(isHiddenPeoplePath(initialPath) ? 'MEMORY.md' : initialPath);
      setEditing(false);
      setCreating(false);
    }
  }, [open, initialPath]);

  // Escape key closes modal cleanly when not editing/creating/saving/sweeping
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !saving && !sweeping && !editing && !creating) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, sweeping, editing, creating, onClose]);

  // Keep selectedPath valid when notes reload; if the currently edited note was deleted externally, exit edit mode safely!
  useEffect(() => {
    if (!open || !notes.length) return;
    if (!noteMap.has(selectedPath.toLowerCase())) {
      if (editing) {
        setEditing(false);
        setActionError('That note was removed in another session.');
      }
      setConfirmDelete(false);
      setSelectedPath(noteMap.has('memory.md') ? 'MEMORY.md' : notes[0].path);
    }
  }, [open, notes, noteMap, selectedPath, editing]);

  const selectedNote = noteMap.get(selectedPath.toLowerCase()) || notes[0] || null;
  const isEditingMemoryHub = Boolean(editing && selectedNote?.path === 'MEMORY.md');

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) =>
        n.path.toLowerCase().includes(q) ||
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q)
    );
  }, [notes, searchQuery]);

  const groupedNotes = useMemo(() => {
    const groups = new Map<string, BrainNoteSummary[]>();
    for (const n of filteredNotes) {
      const f = n.folder || 'custom';
      const arr = groups.get(f) || [];
      arr.push(n);
      groups.set(f, arr);
    }
    const keys = Array.from(groups.keys()).sort((a, b) => {
      const ia = FOLDER_ORDER.indexOf(a);
      const ib = FOLDER_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    return keys.map((k) => ({
      folder: k,
      label: FOLDER_LABELS[k] || `${k.charAt(0).toUpperCase()}${k.slice(1)}`,
      items: groups.get(k) || [],
    }));
  }, [filteredNotes]);

  if (!open) return null;

  const openNewNoteForm = (prefillPath = DEFAULT_NEW_PATH, prefillContent = DEFAULT_NEW_CONTENT) => {
    if (saving || sweeping) return;
    setCreating(true);
    setEditing(false);
    setConfirmDelete(false);
    setActionError(null);
    setNewPath(prefillPath);
    setNewContent(prefillContent);
    setMobileListOpen(false);
  };

  const selectNote = (path: string) => {
    setSelectedPath(path);
    setEditing(false);
    setCreating(false);
    setConfirmDelete(false);
    setActionError(null);
    setMobileListOpen(false);
    contentScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleFollowLink = (targetPath: string) => {
    if (isHiddenPeoplePath(targetPath)) return;
    const existing = noteMap.get(targetPath.toLowerCase());
    if (existing) {
      selectNote(existing.path);
      return;
    }
    const upper = targetPath.toUpperCase();
    if (upper === 'SOUL.MD' || upper === 'SELF.MD' || upper === 'PROACTIVE.MD' || upper === 'REFLECTION.MD') return;
    const niceTitle = targetPath
      .replace(/\.md$/i, '')
      .split('/')
      .pop()
      ?.replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    openNewNoteForm(
      targetPath,
      `# ${niceTitle || 'New Note'}\n\nLinked from [[${selectedNote?.path || 'MEMORY.md'}]].\n`
    );
  };

  const startEdit = () => {
    if (!selectedNote || selectedNote.readOnly || saving || sweeping) return;
    setDraftContent(
      selectedNote.path === 'MEMORY.md'
        ? extractScratchpadForEditor(selectedNote.content)
        : selectedNote.content
    );
    setEditing(true);
    setCreating(false);
    setConfirmDelete(false);
    setActionError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNote || saving) return;
    setSaving(true);
    setActionError(null);
    try {
      const payloadContent =
        selectedNote.path === 'MEMORY.md'
          ? `## Personal Scratchpad\n${draftContent.trim()}`
          : draftContent;
      await onSaveNote(selectedNote.path, payloadContent);
      setEditing(false);
      showSavedFlash();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not save this note.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    let candidate = newPath.trim();
    if (candidate && !candidate.includes('..') && !candidate.toLowerCase().endsWith('.md')) {
      candidate = `${candidate}.md`;
    }
    const canonical = normalizeWikilinkKey(candidate);
    if (isHiddenPeoplePath(canonical)) {
      setActionError('Use folders like topics/, notes/, or goals/ for custom notes.');
      return;
    }
    if (noteMap.has(canonical.toLowerCase())) {
      setActionError(`A note at ${canonical} already exists. Open it from the sidebar to edit it.`);
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      await onSaveNote(candidate, newContent, { createOnly: true });
      setCreating(false);
      setSelectedPath(canonical);
      setNewPath(DEFAULT_NEW_PATH);
      setNewContent(DEFAULT_NEW_CONTENT);
      showSavedFlash();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not create this note.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!selectedNote || saving || selectedNote.readOnly || selectedNote.path === 'MEMORY.md') return;
    setSaving(true);
    setActionError(null);
    try {
      const removedPath = selectedNote.path;
      await onDeleteNote(removedPath);
      setConfirmDelete(false);
      setEditing(false);
      if (removedPath !== 'USER.md') {
        setSelectedPath('MEMORY.md');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete this note.');
    } finally {
      setSaving(false);
    }
  };

  const renderMarkdownBody = (content: string) => {
    const lines = content.split(/\r?\n/);
    const elements: React.ReactNode[] = [];
    let listBuffer: React.ReactNode[] = [];
    let listKind: 'ul' | 'ol' | null = null;
    let inCodeFence = false;
    let codeFenceLines: string[] = [];

    const flushBullets = (key: string) => {
      if (!listBuffer.length) return;
      if (listKind === 'ol') {
        elements.push(
          <ol key={key} className="space-y-1.5 pl-5 list-decimal marker:text-[#146C4B]/80 my-2.5">
            {listBuffer}
          </ol>
        );
      } else {
        elements.push(
          <ul key={key} className="space-y-1.5 pl-4 list-disc marker:text-[#146C4B]/70 my-2.5">
            {listBuffer}
          </ul>
        );
      }
      listBuffer = [];
      listKind = null;
    };

    const flushCodeFence = (key: string) => {
      if (!codeFenceLines.length) return;
      elements.push(
        <pre
          key={key}
          className="my-3 p-3.5 rounded-xl bg-[#F5F4F0] border border-black/[0.06] overflow-x-auto font-mono text-[0.78125rem] leading-relaxed text-[#18181B]"
        >
          <code>{codeFenceLines.join('\n')}</code>
        </pre>
      );
      codeFenceLines = [];
    };

    lines.forEach((rawLine, idx) => {
      const trimmed = rawLine.trim();
      if (/^```/.test(trimmed)) {
        flushBullets(`ul-fence-${idx}`);
        if (inCodeFence) {
          flushCodeFence(`pre-${idx}`);
          inCodeFence = false;
        } else {
          inCodeFence = true;
          codeFenceLines = [];
        }
        return;
      }
      if (inCodeFence) {
        codeFenceLines.push(rawLine);
        return;
      }
      if (!trimmed) {
        flushBullets(`ul-end-${idx}`);
        return;
      }
      if (/^---+$/.test(trimmed)) {
        flushBullets(`ul-hr-${idx}`);
        elements.push(<hr key={`hr-${idx}`} className="border-black/[0.08] my-4" />);
        return;
      }
      const h1 = trimmed.match(/^#\s+(.+)$/);
      if (h1) {
        flushBullets(`ul-h1-${idx}`);
        elements.push(
          <h3 key={`h1-${idx}`} className="text-[1.25rem] font-semibold tracking-[-0.02em] text-[#18181B] mt-1 mb-2.5">
            {renderInlineSegments(h1[1], noteMap, handleFollowLink, `h1-${idx}`)}
          </h3>
        );
        return;
      }
      const h2 = trimmed.match(/^##\s+(.+)$/);
      if (h2) {
        flushBullets(`ul-h2-${idx}`);
        elements.push(
          <h4 key={`h2-${idx}`} className="text-[0.96875rem] font-semibold text-[#18181B] mt-5 mb-2">
            {renderInlineSegments(h2[1], noteMap, handleFollowLink, `h2-${idx}`)}
          </h4>
        );
        return;
      }
      const h3 = trimmed.match(/^###\s+(.+)$/);
      if (h3) {
        flushBullets(`ul-h3-${idx}`);
        elements.push(
          <h5 key={`h3-${idx}`} className="text-[0.875rem] font-semibold text-zinc-700 mt-3.5 mb-1.5">
            {renderInlineSegments(h3[1], noteMap, handleFollowLink, `h3-${idx}`)}
          </h5>
        );
        return;
      }
      const unordered = trimmed.match(/^[-*]\s+(.+)$/);
      if (unordered) {
        if (listKind === 'ol') flushBullets(`ol-switch-${idx}`);
        listKind = 'ul';
        listBuffer.push(
          <li key={`li-${idx}`} className="text-[0.90625rem] text-zinc-700 leading-relaxed">
            {renderInlineSegments(unordered[1], noteMap, handleFollowLink, `li-${idx}`)}
          </li>
        );
        return;
      }
      const ordered = trimmed.match(/^\d+\.\s+(.+)$/);
      if (ordered) {
        if (listKind === 'ul') flushBullets(`ul-switch-${idx}`);
        listKind = 'ol';
        listBuffer.push(
          <li key={`oli-${idx}`} className="text-[0.90625rem] text-zinc-700 leading-relaxed">
            {renderInlineSegments(ordered[1], noteMap, handleFollowLink, `oli-${idx}`)}
          </li>
        );
        return;
      }
      flushBullets(`ul-p-${idx}`);
      elements.push(
        <p key={`p-${idx}`} className="text-[0.90625rem] text-zinc-700 leading-relaxed my-2">
          {renderInlineSegments(trimmed, noteMap, handleFollowLink, `p-${idx}`)}
        </p>
      );
    });
    flushBullets('ul-final');
    if (inCodeFence) flushCodeFence('pre-final');
    return elements;
  };

  const handleSweepNow = async () => {
    if (!onSweepBrain || sweeping || saving || loading || editing || creating) return;
    const seq = ++sweepSeqRef.current;
    setSweeping(true);
    setConfirmDelete(false);
    setActionError(null);
    setSweepNotice(null);
    try {
      const result = await onSweepBrain();
      if (seq !== sweepSeqRef.current) return;
      showSweepNotice(formatSweepSummaryMessage(result));
    } catch (err) {
      if (seq !== sweepSeqRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Could not tidy brain notes right now.');
    } finally {
      if (seq === sweepSeqRef.current) {
        setSweeping(false);
      }
    }
  };

  const lastSweptLabel = formatLastSwept(brain?.lastSweepAt);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#111213]/45 backdrop-blur-[4px] sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving && !sweeping && !editing && !creating) {
          onClose();
        }
      }}
    >
      <div className="animate-sheet w-full sm:max-w-[900px] h-[92dvh] sm:h-[84vh] bg-[#FAF9F6] sm:rounded-[26px] rounded-t-[26px] shadow-[0_24px_90px_rgba(0,0,0,0.3)] border border-black/[0.08] flex flex-col overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        {/* Top Bar */}
        <div className="px-4 sm:px-6 py-3.5 bg-white border-b border-black/[0.07] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
              <BookOpen className="w-[18px] h-[18px]" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[1rem] sm:text-[1.0625rem] font-semibold tracking-[-0.015em] text-[#18181B] truncate">
                {assistantName}’s Linked Brain Notes
              </h2>
              <p className="text-[0.75rem] text-zinc-500 truncate">
                {brain
                  ? `${notes.length} notes · ${visibleTotalLinks} connections · ${
                      lastSweptLabel ? `Tidied ${lastSweptLabel}` : 'Auto-tidied daily'
                    }`
                  : 'Encrypted Markdown brain notes'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onSweepBrain && (
              <button
                type="button"
                onClick={() => void handleSweepNow()}
                disabled={loading || saving || sweeping || editing || creating}
                className="min-h-[44px] px-3 sm:px-3.5 rounded-full bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#146C4B] text-[0.8125rem] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                title="Clean up outdated one-off notes and weave connections across related memories"
                aria-label="Tidy and link brain notes"
              >
                <Sparkles className={`w-3.5 h-3.5 shrink-0 ${sweeping ? 'animate-pulse' : ''}`} />
                <span className="hidden sm:inline">{sweeping ? 'Tidying…' : 'Tidy & link'}</span>
                <span className="sm:hidden">{sweeping ? '…' : 'Tidy'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loading || saving || sweeping}
              className="h-11 w-11 rounded-full text-zinc-600 hover:bg-[#F4F3EE] hover:text-[#18181B] flex items-center justify-center transition disabled:opacity-50"
              title="Refresh brain notes"
              aria-label="Refresh brain notes"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-11 w-11 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] flex items-center justify-center transition"
              aria-label="Close brain notes"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Mobile Note Picker Toggle */}
        <div className="sm:hidden px-4 py-2.5 bg-[#F5F4F0] border-b border-black/[0.06] flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMobileListOpen((v) => !v)}
            className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-white border border-black/[0.1] flex items-center justify-between gap-2 text-left"
          >
            <span className="truncate text-[0.875rem] font-semibold text-[#18181B]">
              {creating ? 'New note…' : selectedNote ? selectedNote.path : 'Choose a note'}
            </span>
            <ChevronDown className={`w-4 h-4 text-zinc-500 shrink-0 transition-transform ${mobileListOpen ? 'rotate-180' : ''}`} />
          </button>
          <button
            type="button"
            disabled={saving || sweeping}
            onClick={() => openNewNoteForm()}
            className="min-h-[44px] px-3.5 rounded-xl bg-[#18181B] text-white text-[0.84375rem] font-semibold inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>New</span>
          </button>
        </div>

        {/* Main Split Body */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
          {/* Left Note Rail (always visible on sm+, toggleable on mobile) */}
          <aside
            className={`${
              mobileListOpen ? 'flex max-h-[48%]' : 'hidden'
            } sm:flex sm:max-h-none sm:w-[270px] flex-col bg-[#F5F4F0] border-b sm:border-b-0 sm:border-r border-black/[0.07] shrink-0 overflow-hidden`}
          >
            <div className="p-3 space-y-2 border-b border-black/[0.06] shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter notes…"
                  className="w-full min-h-[44px] sm:min-h-[38px] pl-9 pr-3 rounded-xl bg-white border border-black/[0.1] text-[1rem] sm:text-[0.84375rem] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#146C4B]"
                />
              </div>
              <button
                type="button"
                disabled={saving || sweeping}
                onClick={() => openNewNoteForm()}
                className="hidden sm:flex w-full min-h-[44px] px-3.5 rounded-xl bg-[#18181B] hover:bg-[#146C4B] text-white text-[0.84375rem] font-semibold items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                <span>New Markdown Note</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5 space-y-3.5">
              {groupedNotes.map((group) => (
                <div key={group.folder} className="space-y-1">
                  <div className="px-2 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-zinc-500">
                    {group.label}
                  </div>
                  {group.items.map((note) => {
                    const active = !creating && selectedNote?.path.toLowerCase() === note.path.toLowerCase();
                    const totalConns = note.links.length + note.backlinks.length;
                    return (
                      <button
                        key={note.path}
                        type="button"
                        onClick={() => selectNote(note.path)}
                        className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left transition flex items-start justify-between gap-2 ${
                          active
                            ? 'bg-white text-[#18181B] shadow-sm border border-black/[0.08]'
                            : 'text-zinc-700 hover:bg-white/60'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {note.readOnly ? (
                              <Lock className="w-3 h-3 text-zinc-400 shrink-0" />
                            ) : note.kind === 'hub' ? (
                              <Sparkles className="w-3 h-3 text-[#146C4B] shrink-0" />
                            ) : (
                              <FileText className="w-3 h-3 text-zinc-400 shrink-0" />
                            )}
                            <span className="text-[0.84375rem] font-semibold truncate">{note.title}</span>
                          </div>
                          <div className="text-[0.71875rem] font-mono text-zinc-500 truncate mt-0.5">
                            {note.path}
                          </div>
                        </div>
                        {totalConns > 0 && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-[#EEF6F1] text-[#146C4B] text-[0.65625rem] font-semibold mt-0.5">
                            {totalConns}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
              {!loading && groupedNotes.length === 0 && (
                <p className="text-[0.8125rem] text-zinc-500 text-center py-6 px-3">
                  No notes match “{searchQuery}”.
                </p>
              )}
            </div>
          </aside>

          {/* Right Reader / Editor Pane */}
          <div ref={contentScrollRef} className="flex-1 min-w-0 overflow-y-auto bg-white p-4 sm:p-6">
            {error && (
              <div className="mb-4 rounded-xl bg-rose-50 border border-rose-200/80 px-3.5 py-2.5 text-[0.84375rem] font-medium text-rose-800">
                {error}
              </div>
            )}
            {actionError && (
              <div className="mb-4 rounded-xl bg-rose-50 border border-rose-200/80 px-3.5 py-2.5 text-[0.84375rem] font-medium text-rose-800">
                {actionError}
              </div>
            )}
            {savedToast && (
              <div className="mb-4 rounded-xl bg-[#EEF6F1] border border-[#146C4B]/20 px-3.5 py-2 text-[0.8125rem] font-semibold text-[#146C4B] inline-flex items-center gap-1.5">
                <Check className="w-4 h-4" />
                <span>Saved &amp; encrypted</span>
              </div>
            )}
            {sweepNotice && (
              <div className="mb-4 rounded-xl bg-[#EEF6F1] border border-[#146C4B]/20 px-3.5 py-2 text-[0.8125rem] font-semibold text-[#146C4B] inline-flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 shrink-0" />
                <span>{sweepNotice}</span>
              </div>
            )}

            {creating ? (
              <form onSubmit={(e) => void handleCreateNote(e)} className="space-y-4">
                <div>
                  <h3 className="text-[1.125rem] font-semibold text-[#18181B]">Create a new linked note</h3>
                  <p className="text-[0.8125rem] text-zinc-600 mt-0.5">
                    Use lowercase paths ending in <code className="font-mono text-[0.75rem]">.md</code> (for example{' '}
                    <code className="font-mono text-[0.75rem]">topics/japan-trip.md</code>) and link notes with{' '}
                    <code className="font-mono text-[0.75rem]">[[other-note.md]]</code>.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <label className="text-[0.78125rem] font-semibold text-zinc-700">Note path</label>
                  <input
                    type="text"
                    required
                    value={newPath}
                    onChange={(e) => setNewPath(e.target.value)}
                    placeholder="topics/my-note.md"
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-black/[0.14] font-mono text-[1rem] sm:text-[0.84375rem] text-[#18181B] outline-none focus:border-[#146C4B]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[0.78125rem] font-semibold text-zinc-700">Markdown content</label>
                  <textarea
                    required
                    rows={12}
                    value={newContent}
                    onChange={(e) => setNewContent(e.target.value)}
                    className="w-full px-3.5 py-3 rounded-xl bg-[#FAF9F6] border border-black/[0.14] font-mono text-[1rem] sm:text-[0.84375rem] leading-relaxed text-[#18181B] outline-none focus:border-[#146C4B]"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setCreating(false);
                      setNewPath(DEFAULT_NEW_PATH);
                      setNewContent(DEFAULT_NEW_CONTENT);
                      setActionError(null);
                    }}
                    className="min-h-[44px] px-4 rounded-full bg-[#ECEAE3] text-[0.875rem] font-medium text-zinc-700 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving || !newPath.trim() || !newContent.trim()}
                    className="min-h-[44px] px-5 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-50 text-white text-[0.875rem] font-semibold inline-flex items-center gap-1.5"
                  >
                    <Check className="w-4 h-4" />
                    <span>{saving ? 'Saving…' : 'Create Note'}</span>
                  </button>
                </div>
              </form>
            ) : loading && !selectedNote ? (
              <div className="py-16 text-center text-[0.875rem] text-zinc-500">Loading your encrypted brain notes…</div>
            ) : selectedNote ? (
              <div className="space-y-5">
                {/* Note Header Bar */}
                <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-black/[0.07]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[0.78125rem] font-semibold text-[#146C4B] bg-[#EEF6F1] px-2.5 py-1 rounded-lg">
                        {selectedNote.path}
                      </span>
                      {selectedNote.readOnly && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F4F3EE] text-zinc-600 text-[0.75rem] font-medium">
                          <Lock className="w-3 h-3" />
                          Built-in guide
                        </span>
                      )}
                      {selectedNote.memoryId && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F4F3EE] text-zinc-600 text-[0.75rem] font-medium">
                          Synced with card
                        </span>
                      )}
                    </div>
                  </div>

                  {!selectedNote.readOnly && !editing && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={saving || sweeping}
                        onClick={startEdit}
                        className="min-h-[44px] px-4 rounded-full bg-[#18181B] hover:bg-[#146C4B] text-white text-[0.84375rem] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{selectedNote.path === 'MEMORY.md' ? 'Edit Scratchpad' : 'Edit'}</span>
                      </button>
                      {selectedNote.path !== 'MEMORY.md' &&
                        (!confirmDelete ? (
                          <button
                            type="button"
                            disabled={saving || sweeping}
                            onClick={() => setConfirmDelete(true)}
                            className="h-11 w-11 rounded-full text-zinc-600 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center transition disabled:opacity-50"
                            title={selectedNote.path === 'USER.md' ? 'Reset USER.md' : 'Delete note'}
                            aria-label={`Delete ${selectedNote.path}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={saving || sweeping}
                              onClick={() => setConfirmDelete(false)}
                              className="min-h-[44px] px-3 rounded-full bg-[#F4F3EE] text-[0.8125rem] font-medium text-zinc-700 disabled:opacity-50"
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              disabled={saving || sweeping}
                              onClick={() => void handleDeleteCurrent()}
                              className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[0.8125rem] font-semibold disabled:opacity-50"
                            >
                              {selectedNote.path === 'USER.md' ? 'Reset' : 'Delete'}
                            </button>
                          </div>
                        ))}
                    </div>
                  )}
                </div>

                {editing ? (
                  <form onSubmit={(e) => void handleSaveEdit(e)} className="space-y-3.5">
                    <p className="text-[0.78125rem] text-zinc-600 bg-[#FAF9F6] border border-black/[0.06] rounded-xl px-3.5 py-2">
                      {isEditingMemoryHub ? (
                        <>
                          The Memory Index above updates automatically from your cards. Edit your{' '}
                          <strong>Personal Scratchpad</strong> notes or add{' '}
                          <code className="font-mono text-[0.75rem]">[[other-note.md]]</code> links below (leave blank to
                          clear).
                        </>
                      ) : (
                        <>
                          Tip: Link to any other note with{' '}
                          <code className="font-mono text-[0.75rem]">[[goals/my-goal.md]]</code> or{' '}
                          <code className="font-mono text-[0.75rem]">[[MEMORY.md]]</code>.
                          {selectedNote.memoryId
                            ? ' Put longer multi-paragraph notes under a ## Notes heading to keep your card tidy.'
                            : ''}{' '}
                          Keep passwords and card numbers in Saved Info rather than notes.
                        </>
                      )}
                    </p>
                    <textarea
                      required={!isEditingMemoryHub}
                      rows={isEditingMemoryHub ? 10 : 15}
                      value={draftContent}
                      onChange={(e) => setDraftContent(e.target.value)}
                      placeholder={
                        isEditingMemoryHub
                          ? 'Add personal overview notes or [[topics/example.md]] links…'
                          : undefined
                      }
                      className="w-full px-3.5 py-3 rounded-xl bg-[#FAF9F6] border border-black/[0.14] font-mono text-[1rem] sm:text-[0.84375rem] leading-relaxed text-[#18181B] outline-none focus:border-[#146C4B]"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          setEditing(false);
                          setActionError(null);
                        }}
                        className="min-h-[44px] px-4 rounded-full bg-[#ECEAE3] text-[0.875rem] font-medium text-zinc-700 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={saving || (!isEditingMemoryHub && !draftContent.trim())}
                        className="min-h-[44px] px-5 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-50 text-white text-[0.875rem] font-semibold inline-flex items-center gap-1.5"
                      >
                        <Check className="w-4 h-4" />
                        <span>{saving ? 'Saving…' : 'Save Changes'}</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {/* Rendered Markdown */}
                    <div className="prose-haven">{renderMarkdownBody(selectedNote.content)}</div>

                    {/* Bidirectional Links & Backlinks Footer */}
                    {(selectedNote.links.length > 0 || selectedNote.backlinks.length > 0) && (
                      <div className="pt-5 mt-6 border-t border-black/[0.07] space-y-3.5">
                        {selectedNote.links.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[0.71875rem] font-semibold uppercase tracking-[0.06em] text-zinc-500">
                              Links to ({selectedNote.links.length})
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {selectedNote.links.map((target) => {
                                const targetNote = noteMap.get(target.toLowerCase());
                                return (
                                  <button
                                    key={`out-${target}`}
                                    type="button"
                                    onClick={() => handleFollowLink(targetNote ? targetNote.path : target)}
                                    className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-full bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#146C4B] text-[0.8125rem] font-semibold inline-flex items-center gap-1.5 transition"
                                  >
                                    <span>{targetNote ? targetNote.title : target}</span>
                                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {selectedNote.backlinks.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[0.71875rem] font-semibold uppercase tracking-[0.06em] text-zinc-500">
                              Linked from ({selectedNote.backlinks.length})
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {selectedNote.backlinks.map((src) => {
                                const srcNote = noteMap.get(src.toLowerCase());
                                return (
                                  <button
                                    key={`in-${src}`}
                                    type="button"
                                    onClick={() => selectNote(srcNote ? srcNote.path : src)}
                                    className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-full bg-[#F5F4F0] hover:bg-[#EAE8E0] text-[#18181B] text-[0.8125rem] font-medium inline-flex items-center gap-1.5 transition"
                                  >
                                    <Link2 className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                    <span>{srcNote ? srcNote.title : src}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="py-16 text-center text-[0.875rem] text-zinc-500">Select a note to inspect.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
