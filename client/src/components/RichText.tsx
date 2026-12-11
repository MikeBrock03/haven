import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Globe, Link2, X } from 'lucide-react';
import type { InlineCitationMark, MessageCitation } from '../types';
import {
  extractDisplayDomainFromUrl,
  formatCitationSiteName,
  getDeduplicatedPillSources,
  getFaviconUrls,
  getSiteMonogram,
  isSafeExternalCitationUrl,
} from '../utils/citationSite';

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

const SiteFavicon: React.FC<{
  url: string;
  siteName: string;
  size?: 'sm' | 'md' | 'lg';
  cutout?: boolean;
  inverted?: boolean;
}> = ({ url, siteName, size = 'sm', cutout = false, inverted = false }) => {
  const candidates = useMemo(() => getFaviconUrls(url), [url]);
  const [failState, setFailState] = useState<{ url: string; tier: number }>({ url, tier: 0 });
  const effectiveTier = failState.url === url ? failState.tier : 0;

  const advanceTier = useCallback(
    (fromTier: number) => {
      setFailState((prev) => {
        if (prev.url !== url) return { url, tier: fromTier + 1 };
        return prev.tier === fromTier ? { url, tier: fromTier + 1 } : prev;
      });
    },
    [url]
  );

  const activeSrc = effectiveTier < candidates.length ? candidates[effectiveTier] : null;
  const monogram = getSiteMonogram(siteName);

  const outerDim =
    size === 'lg' ? 'w-[18px] h-[18px]' : size === 'md' ? 'w-[16px] h-[16px]' : 'w-[14px] h-[14px]';
  const imgDim =
    size === 'lg' ? 'w-[13px] h-[13px]' : size === 'md' ? 'w-[12px] h-[12px]' : 'w-[10.5px] h-[10.5px]';
  const monoSize =
    size === 'lg' ? 'text-[0.59375rem]' : size === 'md' ? 'text-[0.5625rem]' : 'text-[0.5rem]';
  const ringClass = cutout
    ? inverted
      ? 'ring-[1.5px] ring-[#146C4B]'
      : 'ring-[1.5px] ring-[#EAE9E4] group-hover:ring-[#D7E6DF]'
    : inverted
      ? 'ring-1 ring-white/30'
      : activeSrc
        ? 'ring-1 ring-black/[0.08]'
        : 'ring-1 ring-[#146C4B]/20';

  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center rounded-full overflow-hidden shrink-0 ${outerDim} ${ringClass} ${
        activeSrc
          ? 'bg-white'
          : inverted
            ? 'bg-[#247D5C] text-white'
            : 'bg-[#EEF6F1] text-[#146C4B]'
      }`}
    >
      {activeSrc ? (
        <img
          key={activeSrc}
          src={activeSrc}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          className={`${imgDim} object-contain`}
          onError={() => advanceTier(effectiveTier)}
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth <= 1 || e.currentTarget.naturalHeight <= 1) {
              advanceTier(effectiveTier);
            }
          }}
        />
      ) : monogram ? (
        <span className={`${monoSize} font-bold leading-none select-none`}>{monogram}</span>
      ) : (
        <Globe className={size === 'lg' ? 'w-2.5 h-2.5' : 'w-2 h-2'} />
      )}
    </span>
  );
};

const InlineCitationBadge: React.FC<{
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

  const pillLogoSources = useMemo(
    () => getDeduplicatedPillSources(safeSources, 2),
    [safeSources]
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

  const primaryLabel = formatCitationSiteName(safeSources[0]);
  const extraCount = safeSources.length - 1;
  const ariaLabel =
    safeSources.length === 1
      ? `View source: ${primaryLabel}`
      : pillLogoSources.length === 1
        ? `View ${safeSources.length} sources from ${primaryLabel}`
        : `View ${safeSources.length} sources (${primaryLabel} and more)`;

  return (
    <span className="inline-flex max-w-full align-middle ml-1.5 -translate-y-[0.05em]">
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
        className={`group relative inline-flex items-center gap-1 rounded-full border whitespace-nowrap transition-all select-none cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 after:content-[''] after:absolute after:-inset-y-2 after:-inset-x-1 ${
          largeText ? 'h-[24px] pl-[4px] pr-2 max-w-[205px]' : 'h-[21px] pl-[3.5px] pr-1.5 max-w-[180px]'
        } ${
          open
            ? 'bg-[#146C4B] border-[#146C4B] text-white shadow-[0_2px_8px_rgba(20,108,75,0.28)]'
            : 'bg-black/[0.055] hover:bg-[#146C4B]/[0.14] active:bg-[#146C4B]/[0.22] border-black/[0.07] hover:border-[#146C4B]/25 text-[#27272A] hover:text-[#146C4B]'
        }`}
      >
        <span className="inline-flex items-center shrink-0">
          {pillLogoSources.map((src, idx) => (
            <span
              key={src.url}
              className={idx === 0 ? 'relative z-10 inline-flex' : 'relative z-0 -ml-1.5 inline-flex'}
            >
              <SiteFavicon
                key={src.url}
                url={src.url}
                siteName={formatCitationSiteName(src)}
                size={largeText ? 'md' : 'sm'}
                cutout={pillLogoSources.length > 1 && idx === 0}
                inverted={open}
              />
            </span>
          ))}
        </span>
        <span
          className={`truncate font-medium leading-none tracking-[-0.01em] ${
            largeText ? 'max-w-[132px] text-[0.75rem]' : 'max-w-[112px] text-[0.6875rem]'
          }`}
        >
          {primaryLabel}
        </span>
        {extraCount > 0 && (
          <span
            className={`shrink-0 font-semibold leading-none ${
              largeText ? 'text-[0.6875rem]' : 'text-[0.625rem]'
            } ${open ? 'text-white/90' : 'text-zinc-600 group-hover:text-[#146C4B]'}`}
          >
            +{extraCount}
          </span>
        )}
        <Link2
          aria-hidden="true"
          className={`shrink-0 -rotate-45 stroke-[2.2] transition-colors ${
            largeText ? 'w-[11.5px] h-[11.5px]' : 'w-[10px] h-[10px]'
          } ${open ? 'text-white/90' : 'text-zinc-500 group-hover:text-[#146C4B]'}`}
        />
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
                <div className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-[#174A38]">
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
                  const pub = formatCitationSiteName(src);
                  const displayDomain = extractDisplayDomainFromUrl(src.url);
                  const showDomainSub = Boolean(
                    displayDomain && pub.toLowerCase() !== displayDomain.toLowerCase()
                  );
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
                        <div className="min-w-0 flex-1 flex items-center gap-1.5">
                          <SiteFavicon key={src.url} url={src.url} siteName={pub} size="lg" />
                          <span
                            className={`${
                              showDomainSub ? 'shrink-0 max-w-[65%]' : 'min-w-0 flex-1'
                            } text-[0.75rem] font-semibold text-[#174A38] truncate`}
                          >
                            {pub}
                          </span>
                          {showDomainSub && (
                            <span className="min-w-0 flex-1 text-[0.6875rem] text-zinc-500 truncate">
                              · {displayDomain}
                            </span>
                          )}
                        </div>
                        <ArrowUpRight className="w-3.5 h-3.5 text-zinc-500 group-hover:text-[#146C4B] group-hover:translate-x-[1px] group-hover:-translate-y-[1px] transition shrink-0" />
                      </div>

                      <div className="text-[0.84375rem] font-semibold text-[#18181B] leading-[1.35] group-hover:text-[#146C4B] transition line-clamp-2">
                        {src.title}
                      </div>

                      {src.snippet && (
                        <p className="mt-1 text-[0.75rem] text-zinc-600 leading-[1.42] line-clamp-2">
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
      <InlineCitationBadge key={`${keyPrefix}-c-${m.idx}`} sources={m.sources} largeText={largeText} />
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
            <InlineCitationBadge key={`ll-${lm.idx}`} sources={lm.sources} largeText={largeText} />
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
            <InlineCitationBadge key={`la-${am.idx}`} sources={am.sources} largeText={largeText} />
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
          <InlineCitationBadge key={`bl-${lm.idx}`} sources={lm.sources} largeText={largeText} />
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
          <InlineCitationBadge key={`bc-${tm.idx}`} sources={tm.sources} largeText={largeText} />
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
        <InlineCitationBadge key={`end-${rem.idx}`} sources={rem.sources} largeText={largeText} />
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
      const seenIds = new Set<string>();
      const srcs: MessageCitation[] = [];
      for (const id of mk.citationIds) {
        if (seenIds.has(id)) continue;
        const found = byId.get(id);
        if (found) {
          seenIds.add(id);
          srcs.push(found);
        }
      }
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
              className="border-l-2 border-[#146C4B]/50 bg-black/[0.03] px-3 py-1.5 rounded-r-lg text-[0.84375rem] opacity-90 italic"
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
