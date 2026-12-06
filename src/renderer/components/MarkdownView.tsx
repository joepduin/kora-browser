import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      parts.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span>{lang || 'code'}</span>
        <button className="mini-btn" onClick={handleCopy} type="button">
          {copied ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Check size={12} /> Gekopieerd
            </span>
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Copy size={12} /> Kopieer
            </span>
          )}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const MarkdownView: React.FC<{ content: string }> = ({ content }) => {
  if (!content) return null;

  const segments: Array<{ type: 'text' | 'code'; lang?: string; body: string }> = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ type: 'text', body: content.slice(lastIdx, match.index) });
    }
    segments.push({ type: 'code', lang: match[1] || '', body: match[2].replace(/\n$/, '') });
    lastIdx = fenceRegex.lastIndex;
  }
  if (lastIdx < content.length) {
    segments.push({ type: 'text', body: content.slice(lastIdx) });
  }

  return (
    <div className="md-content">
      {segments.map((seg, i) => {
        if (seg.type === 'code') {
          return <CodeBlock key={i} lang={seg.lang ?? ''} code={seg.body} />;
        }
        const blocks = seg.body.split(/\n{2,}/);
        return (
          <React.Fragment key={i}>
            {blocks.map((block, bIdx) => {
              const trimmed = block.trim();
              if (!trimmed) return null;
              const lines = trimmed.split('\n');
              if (lines.every((l) => /^[-*]\s+/.test(l.trim()))) {
                return (
                  <ul key={bIdx}>
                    {lines.map((l, lIdx) => (
                      <li key={lIdx}>{renderInline(l.trim().replace(/^[-*]\s+/, ''))}</li>
                    ))}
                  </ul>
                );
              }
              if (lines.every((l) => /^\d+\.\s+/.test(l.trim()))) {
                return (
                  <ol key={bIdx}>
                    {lines.map((l, lIdx) => (
                      <li key={lIdx}>{renderInline(l.trim().replace(/^\d+\.\s+/, ''))}</li>
                    ))}
                  </ol>
                );
              }
              if (trimmed.startsWith('### ')) {
                return <h4 key={bIdx}>{renderInline(trimmed.slice(4))}</h4>;
              }
              if (trimmed.startsWith('## ')) {
                return <h3 key={bIdx}>{renderInline(trimmed.slice(3))}</h3>;
              }
              if (trimmed.startsWith('# ')) {
                return <h2 key={bIdx}>{renderInline(trimmed.slice(2))}</h2>;
              }
              return (
                <p key={bIdx}>
                  {lines.map((line, lIdx) => (
                    <React.Fragment key={lIdx}>
                      {lIdx > 0 && <br />}
                      {renderInline(line)}
                    </React.Fragment>
                  ))}
                </p>
              );
            })}
          </React.Fragment>
        );
      })}
    </div>
  );
};
