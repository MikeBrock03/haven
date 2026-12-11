import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Globe, X } from 'lucide-react';
import type { InlineCitationMark, MessageCitation } from '../types';

const INTERNAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.localdomain',
  '.corp',
  '.intranet',
  '.onion',
  '.nip.io',
  '.sslip.io',
  '.xip.io',
  '.localtest.me',
];

function isSafeExternalCitationUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '80' && u.port !== '443') return false;
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      INTERNAL_SUFFIXES.some((sfx) => host.endsWith(sfx)) ||
      host.includes('xn--') ||
      host.startsWith('[') ||
      /^\d+(?:\.\d+)+$/.test(host)
    ) {
      return false;
    }
    const tld = host.split('.').pop() || '';
    if (!/^[a-z]{2,24}$/.test(tld)) return false;
    return true;
  } catch {
    return false;
  }
}

interface IndexedMark {
  idx: number;
  charOffset: number;
  sources: MessageCitation[];
}

interface PopoverCoords {
  top: number;
  left: number;
  placeAbove: boolean;
  maxListHeight: number;
}

const InlineCitationCircle: React.FC<{
  sources: MessageCitation[];
  largeText?: boolean;
}> = ({ sources, largeText = false }) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const firstLinkRef = useRef<HTMLAnchorElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const safeSources = useMemo(
    () => sources.filter((s) => Boolean(s?.url && isSafeExternalCitationUrl(s.url))),
    [sources]
  );

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popWidth = Math.min(320, vw - 24);
    const headerBudget = 48;
    const estHeight = Math.min(312, headerBudget + safeSources.length * 84);
    const availBelow = Math.max(0, vh - rect.bottom - 20);
    const availAbove = Math.max(0, rect.top - 20);
    const placeAbove = availBelow < estHeight && availAbove > availBelow;
    const availSpace = placeAbove ? availAbove : availBelow;
    const maxListHeight = Math.max(48, Math.min(260, Math.floor(availSpace - headerBudget)));
    const rawLeft = rect.left + rect.width / 2 - popWidth / 2;
    const clampedLeft = Math.max(12, Math.min(vw - popWidth - 12, rawLeft));
    const top = placeAbove ? Math.max(12, rect.top - 8) : Math.min(vh - 12, rect.bottom + 8);
    setCoords({ top, left: clampedLeft, placeAbove, maxListHeight });
  }, [safeSources.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open || !coords) return;
    // Move keyboard focus cleanly into the portaled dialog so Tab reaches source links & Close
    const focusTarget = firstLinkRef.current || closeBtnRef.current;
    focusTarget?.focus();
  }, [open, Boolean(coords)]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAndRestoreFocus();
      }
    };

    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleResize = () => updatePosition();

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [open, updatePosition, closeAndRestoreFocus]);

  if (safeSources.length === 0) return null;

  const primaryLabel = safeSources[0].publisher || safeSources[0].domain || 'Source';
  const shortChipLabel =
    primaryLabel.length > 18
      ? (safeSources[0].domain && safeSources[0].domain.length <= 20
          ? safeSources[0].domain
          : `${primaryLabel.slice(0, 16)}…`)
      : primaryLabel;
  const chipDisplay =
    safeSources.length > 1 ? `${shortChipLabel} +${safeSources.length - 1}` : shortChipLabel;
  const ariaLabel =
    safeSources.length === 1
      ? `Open source: ${primaryLabel}`
      : `Open ${safeSources.length} sources (${primaryLabel} and more)`;

  return (
    <>
      {'\u2060'}
      <span className="inline-flex align-middle ml-1.5 -translate-y-[0.06em]">
        <button
          ref={triggerRef}
          type="button"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={ariaLabel}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((prev) => !prev);
          }}
          className={`relative inline-flex items-center gap-0.5 rounded-full border font-semibold leading-[1.3] transition-all select-none cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 after:content-[''] after:absolute after:-inset-1.5 ${
            largeText ? 'px-2.5 py-[2px] text-[12px]' : 'px-2 py-[1px] text-[11px]'
          } ${
            open
              ? 'bg-[#146C4B] border-[#146C4B] text-white shadow-[0_2px_6px_rgba(20,108,75,0.28)]'
              : 'bg-[#EEF6F1] hover:bg-[#DCF0E4] active:bg-[#CBE8D7] border-[#146C4B]/25 hover:border-[#146C4B]/45 text-[#146C4B] shadow-[0_1px_2px_rgba(20,108,75,0.08)]'
          }`}
        >
          <span className="max-w-[130px] truncate">{chipDisplay}</span>
          <ArrowUpRight className={`${largeText ? 'w-[12px] h-[12px]' : 'w-[11px] h-[11px]'} shrink-0 stroke-[2.3]`} />
        </button>

        {open &&
          coords &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={popoverRef}
              style={{
                position: 'fixed',
                top: coords.top,
                left: coords.left,
                width: 'min(320px, calc(100vw - 24px))',
                transform: coords.placeAbove ? 'translateY(-100%)' : undefined,
                zIndex: 40,
              }}
            >
              <div
                role="dialog"
                aria-label={safeSources.length === 1 ? 'Source details' : `${safeSources.length} sources`}
                className="animate-modal rounded-2xl bg-white/[0.98] backdrop-blur-md border border-black/[0.09] shadow-[0_14px_38px_rgba(24,24,27,0.16)] overflow-hidden text-[#18181B]"
              >
                <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-black/[0.06] bg-[#FAFAF8]">
                  <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#174A38]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#146C4B]" />
                    <span>{safeSources.length === 1 ? 'Source' : `${safeSources.length} sources`}</span>
                  </div>
                  <button
                    ref={closeBtnRef}
                    type="button"
                    aria-label="Close source popover"
                    onClick={closeAndRestoreFocus}
                    className="relative inline-flex items-center justify-center w-7 h-7 -mr-1 rounded-full text-zinc-500 hover:text-zinc-900 hover:bg-black/[0.06] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 after:content-[''] after:absolute after:-inset-2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div
                  style={{ maxHeight: coords.maxListHeight }}
                  className="overflow-y-auto divide-y divide-black/[0.05] p-1.5"
                >
                  {safeSources.map((src, idx) => {
                    const pub = src.publisher || src.domain;
                    const showDomainSub = Boolean(src.domain && pub.toLowerCase() !== src.domain.toLowerCase());
                    return (
                      <a
                        key={src.id}
                        ref={idx === 0 ? firstLinkRef : undefined}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setOpen(false)}
                        className="group block rounded-xl px-2.5 py-2 hover:bg-[#F4F3EE] active:bg-[#ECEAE3] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 transition"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="min-w-0 flex items-center gap-1.5">
                            <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-[#EEF6F1] text-[#146C4B] shrink-0">
                              <Globe className="w-2.5 h-2.5" />
                            </span>
                            <span className="text-[11.5px] font-semibold text-[#174A38] truncate">{pub}</span>
                            {showDomainSub && (
                              <span className="text-[11px] text-zinc-400 truncate">· {src.domain}</span>
                            )}
                          </div>
                          <ArrowUpRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-[#146C4B] group-hover:translate-x-[1px] group-hover:-translate-y-[1px] transition shrink-0" />
                        </div>

                        <div className="text-[13.5px] font-semibold text-[#18181B] leading-[1.35] group-hover:text-[#146C4B] transition line-clamp-2">
                          {src.title}
                        </div>

                        {src.snippet && (
                          <p className="mt-1 text-[12px] text-zinc-600 leading-[1.42] line-clamp-2">
                            {src.snippet}
                          </p>
                        )}
                      </a>
                    );
                  })}
                </div>
              </div>
            </div>,
            document.body
          )}
      </span>
    </>
  );
};

function renderPlainWithMarks(
  segment: string,
  segStart: number,
  marks: IndexedMark[],
  consumed: Set<number>,
  largeText: boolean,
  keyPrefix: string
): React.ReactNode[] {
  const segEnd = segStart + segment.length;
  const matching = marks.filter(
    (m) => !consumed.has(m.idx) && m.charOffset >= segStart && m.charOffset <= segEnd
  );
  if (matching.length === 0) {
    return [<React.Fragment key={keyPrefix}>{segment}</React.Fragment>];
  }

  const out: React.ReactNode[] = [];
  let localCursor = 0;
  for (const m of matching) {
    consumed.add(m.idx);
    const localPos = Math.max(localCursor, Math.min(segment.length, m.charOffset - segStart));
    if (localPos > localCursor) {
      out.push(
        <React.Fragment key={`${keyPrefix}-t-${m.idx}`}>
          {segment.slice(localCursor, localPos)}
        </React.Fragment>
      );
    }
    out.push(
      <InlineCitationCircle key={`${keyPrefix}-c-${m.idx}`} sources={m.sources} largeText={largeText} />
    );
    localCursor = localPos;
  }
  if (localCursor < segment.length) {
    out.push(
      <React.Fragment key={`${keyPrefix}-tail`}>{segment.slice(localCursor)}</React.Fragment>
    );
  }
  return out;
}

function renderLinkLabel(label: string, keyPrefix: string): React.ReactNode {
  if (!label.includes('**')) return label;
  const parts = label.split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${i}`} className="font-semibold text-current">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={`${keyPrefix}-t-${i}`}>{part}</React.Fragment>;
  });
}

function renderInline(
  line: string,
  lineContentStart: number,
  lineMarks: IndexedMark[],
  consumed: Set<number>,
  largeText: boolean
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  // Matches:
  // 1) Bold-wrapped markdown link: **[Label](url)**
  // 2) Markdown link: [Label](url) (allowing balanced single-level parens in URLs)
  // 3) Bold span: **text**
  const tokenRe =
    /(\*\*\[([^\]\n]+)\]\(((?:[^\s()<>]+|\([^\s()<>]*\))+)\)\*\*|\[([^\]\n]+)\]\(((?:[^\s()<>]+|\([^\s()<>]*\))+)\)|\*\*([^*\n]+)\*\*)/g;
  let localCursor = 0;
  let partIdx = 0;
  let m: RegExpExecArray | null;

  const pushPlain = (segment: string, segStart: number) => {
    if (!segment) return;
    if (lineMarks.length === 0) {
      out.push(<React.Fragment key={`p-${partIdx++}`}>{segment}</React.Fragment>);
      return;
    }
    out.push(
      ...renderPlainWithMarks(segment, segStart, lineMarks, consumed, largeText, `p-${partIdx++}`)
    );
  };

  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > localCursor) {
      pushPlain(line.slice(localCursor, m.index), lineContentStart + localCursor);
    }

    const token = m[0];
    const tokenStart = lineContentStart + m.index;
    const tokenEnd = tokenStart + token.length;

    const isBoldLink = m[2] !== undefined && m[3] !== undefined;
    const isLink = m[4] !== undefined && m[5] !== undefined;

    if (isBoldLink || isLink) {
      const label = (isBoldLink ? m[2] : m[4]) || '';
      const rawUrl = (isBoldLink ? m[3] : m[5]) || '';
      const looksLikeScheme = /^[a-z][a-z0-9+.-]*:/i.test(rawUrl);

      if (!looksLikeScheme) {
        // Not a URL scheme (e.g. plain bracket notation) — keep literal text cleanly
        pushPlain(token, tokenStart);
      } else {
        const leadingMarks =
          lineMarks.length > 0
            ? lineMarks.filter(
                (mk) => !consumed.has(mk.idx) && mk.charOffset >= tokenStart && mk.charOffset <= tokenStart + 1
              )
            : [];
        const afterMarks =
          lineMarks.length > 0
            ? lineMarks.filter(
                (mk) => !consumed.has(mk.idx) && mk.charOffset > tokenStart + 1 && mk.charOffset <= tokenEnd
              )
            : [];

        for (const lm of leadingMarks) {
          consumed.add(lm.idx);
          out.push(
            <InlineCitationCircle key={`ll-${lm.idx}`} sources={lm.sources} largeText={largeText} />
          );
        }

        if (isSafeExternalCitationUrl(rawUrl)) {
          const linkKey = `lnk-${partIdx++}`;
          out.push(
            <a
              key={linkKey}
              href={rawUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="group inline font-semibold text-[#146C4B] hover:text-[#0E5238] underline decoration-[#146C4B]/55 hover:decoration-[#146C4B] decoration-[1.5px] underline-offset-[3px] rounded-[3px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 transition-colors break-words"
            >
              {renderLinkLabel(label, linkKey)}
              <ArrowUpRight
                aria-hidden="true"
                className="inline-block w-[0.9em] h-[0.9em] ml-0.5 -mt-0.5 align-baseline shrink-0 opacity-85 group-hover:opacity-100 group-hover:translate-x-[0.5px] group-hover:-translate-y-[0.5px] transition-transform stroke-[2.3]"
              />
            </a>
          );
        } else {
          // Unsafe scheme or internal/localhost host — never link, render clean label only
          const cleanLabel = label.replace(/\*\*/g, '');
          out.push(
            isBoldLink ? (
              <strong key={`ul-${partIdx++}`} className="font-semibold text-current">
                {cleanLabel}
              </strong>
            ) : (
              <React.Fragment key={`ul-${partIdx++}`}>{cleanLabel}</React.Fragment>
            )
          );
        }

        for (const am of afterMarks) {
          consumed.add(am.idx);
          out.push(
            <InlineCitationCircle key={`la-${am.idx}`} sources={am.sources} largeText={largeText} />
          );
        }
      }
    } else {
      // Bold span (**text**)
      const inner = m[6] || token.slice(2, -2);
      const innerStart = tokenStart + 2;
      const innerEnd = tokenEnd - 2;

      const leadingBoldMarks =
        lineMarks.length > 0
          ? lineMarks.filter(
              (mk) => !consumed.has(mk.idx) && mk.charOffset >= tokenStart && mk.charOffset <= innerStart
            )
          : [];
      const innerMarks =
        lineMarks.length > 0
          ? lineMarks.filter(
              (mk) => !consumed.has(mk.idx) && mk.charOffset > innerStart && mk.charOffset < innerEnd
            )
          : [];
      const trailingMarks =
        lineMarks.length > 0
          ? lineMarks.filter(
              (mk) => !consumed.has(mk.idx) && mk.charOffset >= innerEnd && mk.charOffset <= tokenEnd
            )
          : [];

      for (const lm of leadingBoldMarks) {
        consumed.add(lm.idx);
        out.push(
          <InlineCitationCircle key={`bl-${lm.idx}`} sources={lm.sources} largeText={largeText} />
        );
      }

      out.push(
        <strong key={`b-${partIdx++}`} className="font-semibold text-current">
          {innerMarks.length > 0
            ? renderPlainWithMarks(inner, innerStart, innerMarks, consumed, largeText, `bi-${partIdx}`)
            : inner}
        </strong>
      );

      for (const tm of trailingMarks) {
        consumed.add(tm.idx);
        out.push(
          <InlineCitationCircle key={`bc-${tm.idx}`} sources={tm.sources} largeText={largeText} />
        );
      }
    }

    localCursor = m.index + token.length;
  }

  if (localCursor < line.length) {
    pushPlain(line.slice(localCursor), lineContentStart + localCursor);
  }

  // Emit any remaining marks that sat on trailing whitespace of this line cleanly at line end
  for (const rem of lineMarks) {
    if (!consumed.has(rem.idx)) {
      consumed.add(rem.idx);
      out.push(
        <InlineCitationCircle key={`end-${rem.idx}`} sources={rem.sources} largeText={largeText} />
      );
    }
  }

  return out;
}

export const RichText: React.FC<{
  text: string;
  className?: string;
  citations?: MessageCitation[];
  citationMarks?: InlineCitationMark[];
  largeText?: boolean;
}> = ({ text, className = '', citations, citationMarks, largeText = false }) => {
  const indexedMarks = useMemo<IndexedMark[]>(() => {
    if (!citations?.length || !citationMarks?.length) return [];
    const byId = new Map<string, MessageCitation>();
    for (const c of citations) {
      if (c?.id && c?.url && isSafeExternalCitationUrl(c.url)) {
        byId.set(c.id, c);
      }
    }
    if (byId.size === 0) return [];
    const resolved: IndexedMark[] = [];
    for (let i = 0; i < citationMarks.length; i++) {
      const mk = citationMarks[i];
      if (!mk || !Number.isInteger(mk.charOffset) || !Array.isArray(mk.citationIds)) continue;
      const srcs = mk.citationIds
        .map((id) => byId.get(id))
        .filter((s): s is MessageCitation => Boolean(s));
      if (srcs.length > 0) {
        resolved.push({ idx: i, charOffset: mk.charOffset, sources: srcs });
      }
    }
    return resolved.sort((a, b) => a.charOffset - b.charOffset);
  }, [citations, citationMarks]);

  const rawLines = text.split('\n');
  let offsetCursor = 0;
  const consumed = new Set<number>();

  return (
    <div className={`space-y-2 ${className}`}>
      {rawLines.map((raw, idx) => {
        const lineStart = offsetCursor;
        const lineEnd = lineStart + raw.length;
        offsetCursor = lineEnd + 1; // account for '\n'

        const trimmed = raw.trim();
        if (!trimmed) return <div key={idx} className="h-0.5" />;

        const leadingWs = raw.length - raw.trimStart().length;
        const contentStart = lineStart + leadingWs;
        const lineMarks = indexedMarks.filter(
          (m) => !consumed.has(m.idx) && m.charOffset >= lineStart && m.charOffset <= lineEnd
        );

        // Blockquote
        if (trimmed.startsWith('> ')) {
          return (
            <div
              key={idx}
              className="border-l-2 border-[#146C4B]/50 bg-black/[0.03] px-3 py-1.5 rounded-r-lg text-[13.5px] opacity-90 italic"
            >
              {renderInline(trimmed.slice(2), contentStart + 2, lineMarks, consumed, largeText)}
            </div>
          );
        }

        // Clean heading lines (if model outputs ### Heading)
        const headingMatch = trimmed.match(/^(#{1,3}\s+)(.+)$/);
        if (headingMatch) {
          return (
            <div key={idx} className="font-semibold text-current pt-0.5">
              {renderInline(
                headingMatch[2],
                contentStart + headingMatch[1].length,
                lineMarks,
                consumed,
                largeText
              )}
            </div>
          );
        }

        // Bulleted items (- , • , * )
        const bulletMatch = trimmed.match(/^((?:•|-|\*)\s+)(.+)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2.5 pl-0.5 leading-[1.5]">
              <span className="mt-[0.55em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#146C4B]" />
              <span className="min-w-0 flex-1">
                {renderInline(
                  bulletMatch[2],
                  contentStart + bulletMatch[1].length,
                  lineMarks,
                  consumed,
                  largeText
                )}
              </span>
            </div>
          );
        }

        // Numbered items (1. , 2. )
        const numMatch = trimmed.match(/^(\d+\.\s+)(.+)$/);
        if (numMatch) {
          const numLabel = numMatch[1].trim();
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5 leading-[1.5]">
              <span className="font-semibold text-[#146C4B] shrink-0 tabular-nums">{numLabel}</span>
              <span className="min-w-0 flex-1">
                {renderInline(
                  numMatch[2],
                  contentStart + numMatch[1].length,
                  lineMarks,
                  consumed,
                  largeText
                )}
              </span>
            </div>
          );
        }

        return (
          <p key={idx} className="leading-[1.5]">
            {renderInline(trimmed, contentStart, lineMarks, consumed, largeText)}
          </p>
        );
      })}
    </div>
  );
};
