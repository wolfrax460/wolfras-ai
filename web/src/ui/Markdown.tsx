/**
 * Model output is untrusted. react-markdown never renders raw HTML and drops dangerous link schemes;
 * images become links so a reply cannot make the browser contact another site by itself.
 */
import { Check, Copy } from 'lucide-react';
import { memo, useRef, useState, type ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { copyText } from './common';

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const language = /language-([\w+#-]+)/.exec((children as { props?: { className?: string } })?.props?.className ?? '')?.[1];
  return (
    <div className="code">
      <div className="code-head">
        <span>{language ?? 'code'}</span>
        <button
          aria-label="Copy code"
          onClick={() => void copyText(ref.current?.textContent ?? '').then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          pre: CodeBlock,
          a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
          img: ({ src, alt }) => <a href={String(src ?? '')} target="_blank" rel="noopener noreferrer">{alt || 'image link'}</a>,
          table: ({ children }) => <div className="table"><table>{children}</table></div>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
