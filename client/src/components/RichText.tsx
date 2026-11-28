import React from 'react';

function renderInline(line: string): React.ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-current">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

export const RichText: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => {
  const lines = text.split('\n');
  return (
    <div className={`space-y-2 ${className}`}>
      {lines.map((raw, idx) => {
        const line = raw.trim();
        if (!line) return <div key={idx} className="h-0.5" />;

        // Blockquote
        if (line.startsWith('> ')) {
          return (
            <div
              key={idx}
              className="border-l-2 border-[#146C4B]/50 bg-black/[0.03] px-3 py-1.5 rounded-r-lg text-[13.5px] opacity-90 italic"
            >
              {renderInline(line.slice(2))}
            </div>
          );
        }

        // Clean heading lines (if model outputs ### Heading)
        const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
        if (headingMatch) {
          return (
            <div key={idx} className="font-semibold text-current pt-0.5">
              {renderInline(headingMatch[1])}
            </div>
          );
        }

        // Bulleted items (- , • , * )
        const bulletMatch = line.match(/^(?:•|-|\*)\s+(.+)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2.5 pl-0.5 leading-[1.5]">
              <span className="mt-[0.55em] h-1.5 w-1.5 shrink-0 rounded-full bg-[#146C4B]" />
              <span className="min-w-0 flex-1">{renderInline(bulletMatch[1])}</span>
            </div>
          );
        }

        // Numbered items (1. , 2. )
        const numMatch = line.match(/^(\d+)\.\s+(.+)$/);
        if (numMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5 leading-[1.5]">
              <span className="font-semibold text-[#146C4B] shrink-0 tabular-nums">{numMatch[1]}.</span>
              <span className="min-w-0 flex-1">{renderInline(numMatch[2])}</span>
            </div>
          );
        }

        return (
          <p key={idx} className="leading-[1.5]">
            {renderInline(line)}
          </p>
        );
      })}
    </div>
  );
};
