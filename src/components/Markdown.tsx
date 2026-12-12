import { createContext, memo, useContext, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { openLink } from '../lib/api';
import { splitBlocks } from '../lib/blocks';
import { highlight, useHighlighter } from '../lib/highlight';
import { Icon, copyText } from './ui';

const LANG_NAMES: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  jsx: 'JSX',
  rs: 'Rust',
  rust: 'Rust',
  py: 'Python',
  python: 'Python',
  ps1: 'PowerShell',
  powershell: 'PowerShell',
  pwsh: 'PowerShell',
  sh: 'Shell',
  bash: 'Bash',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  md: 'Markdown',
  html: 'HTML',
  css: 'CSS',
  sql: 'SQL',
  diff: 'Diff',
  cs: 'C#',
  csharp: 'C#',
  go: 'Go',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
};

/** Inside the block of an answer that's still streaming in: its code shows plain until the block is done. */
const Growing = createContext(false);

export function CodeBlock({ code, lang, maxHeight }: { code: string; lang?: string; maxHeight?: number }) {
  const growing = useContext(Growing);
  const ready = useHighlighter();
  const html = useMemo(() => (growing || !ready ? null : highlight(code, lang)), [code, lang, growing, ready]);
  const [wrap, setWrap] = useState(false);
  return (
    <div className="codeblock">
      <div className="codeblock-head">
        <span>{lang ? (LANG_NAMES[lang.toLowerCase()] ?? lang) : 'Text'}</span>
        <span className="grow" />
        <button type="button" className="icon-btn sm" aria-label="Wrap lines" aria-pressed={wrap} data-tip={wrap ? 'No wrap' : 'Wrap lines'} onClick={() => setWrap(!wrap)}>
          <Icon name="word-wrap" />
        </button>
        <button type="button" className="icon-btn sm" aria-label="Copy" data-tip="Copy" onClick={() => void copyText(code)}>
          <Icon name="copy" />
        </button>
      </div>
      <pre className={`selectable hljs ${wrap ? 'wrap' : ''}`} style={maxHeight ? { maxHeight } : undefined}>
        {html != null ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{code}</code>}
      </pre>
    </div>
  );
}

const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        if (href) openLink(href);
      }}
      data-tip={href}
    >
      {children}
    </a>
  ),
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children ?? '');
    const lang = /language-([\w+#-]+)/.exec(className ?? '')?.[1];
    if (lang || text.includes('\n')) return <CodeBlock code={text.replace(/\n$/, '')} lang={lang} />;
    return <code>{children}</code>;
  },
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  img: ({ alt }) => <span className="faint">[{alt || 'image'}]</span>,
};

/** One stretch of markdown, rendered again only when its text changes. */
const Block = memo(function Block({ text, growing = false }: { text: string; growing?: boolean }) {
  return (
    <Growing.Provider value={growing}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </Growing.Provider>
  );
});

/**
 * Markdown as the transcript shows it: GitHub-flavoured, with highlighted, copyable code. While
 * `streaming`, it renders block by block, so only the block being written renders again as text
 * arrives; once done it renders whole.
 */
export const Markdown = memo(function Markdown({ text, className = '', streaming = false }: { text: string; className?: string; streaming?: boolean }) {
  const blocks = useMemo(() => (streaming ? splitBlocks(text) : null), [text, streaming]);
  return (
    <div className={`md selectable ${className}`}>
      {blocks ? blocks.map((b, i) => <Block key={i} text={b} growing={i === blocks.length - 1} />) : <Block text={text} />}
    </div>
  );
});
