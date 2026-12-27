import { createContext, memo, type MouseEvent, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { splitBlocks } from '../lib/blocks';
import { highlight, useHighlighter } from '../lib/highlight';
import { Icon } from './Icon';

// The browser client shares the renderer, never the desktop IPC bridge.
export const MarkdownActions = createContext<{ openLink: (url: string) => void; copyText: (text: string) => Promise<void> } | null>(null);

/** Runs a command in the terminal of the session it's shown in. Null: there's none to run it in. */
export const RunCommand = createContext<((command: string, lang?: string) => Promise<void>) | null>(null);

/** What code blocks of commands are marked as (one in `console` has prompts and output in it). */
const COMMANDS = /^(powershell|pwsh|ps1?|bash|sh|zsh|shell|cmd|bat|batch)$/i;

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

export function CopyButton({ text }: { text: string }) {
  const desktop = useContext(MarkdownActions);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 2400);
    return () => clearTimeout(timer);
  }, [feedback]);
  const copy = async () => {
    if (desktop) return desktop.copyText(text);
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('Copied');
    } catch {
      setFeedback('Copy failed');
    }
  };
  return (
    <>
      {feedback && <span role="status">{feedback}</span>}
      <button type="button" className="icon-btn sm" aria-label="Copy" data-tip="Copy" title={desktop ? undefined : 'Copy'} onClick={() => void copy()}>
        <Icon name="copy" />
      </button>
    </>
  );
}

export function RunButton({ command, lang }: { command: string; lang?: string }) {
  const run = useContext(RunCommand);
  if (!run) return null;
  return (
    // A double-click runs it once.
    <button type="button" className="icon-btn sm" aria-label="Run in terminal" data-tip="Run in terminal" onClick={(e) => e.detail < 2 && void run(command, lang)}>
      <Icon name="play" />
    </button>
  );
}

/** `command`: it can be run as it is, unlike a file that's shown. */
export function CodeBlock({ code, lang, maxHeight, command }: { code: string; lang?: string; maxHeight?: number; command?: boolean }) {
  const growing = useContext(Growing);
  const ready = useHighlighter();
  const pre = useRef<HTMLPreElement>(null);
  const [selected, setSelected] = useState(false);
  // Replacing the plain text with highlighted spans would clear a selection made while streaming.
  useEffect(() => {
    if (!growing && ready && !selected) return;
    const changed = () => {
      const s = document.getSelection();
      setSelected(!!s && !s.isCollapsed && !!pre.current?.contains(s.anchorNode));
    };
    document.addEventListener('selectionchange', changed);
    return () => document.removeEventListener('selectionchange', changed);
  }, [growing, ready, selected]);
  const html = useMemo(() => (growing || !ready || selected ? null : highlight(code, lang)), [code, lang, growing, ready, selected]);
  const [wrap, setWrap] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 600px)').matches);
  return (
    <div className="codeblock">
      <div className="codeblock-head">
        <span className="ellipsis">{lang ? (LANG_NAMES[lang.toLowerCase()] ?? lang) : 'Text'}</span>
        <span className="grow" />
        {command && !growing && <RunButton command={code} lang={lang} />}
        <button type="button" className="icon-btn sm" aria-label="Wrap lines" aria-pressed={wrap} data-tip={wrap ? 'No wrap' : 'Wrap lines'} onClick={() => setWrap(!wrap)}>
          <Icon name="word-wrap" />
        </button>
        <CopyButton text={code} />
      </div>
      <pre ref={pre} className={`selectable hljs ${wrap ? 'wrap' : ''}`} style={maxHeight ? { maxHeight } : undefined}>
        {html != null ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{code}</code>}
      </pre>
    </div>
  );
}

const components: Components = {
  a: function Link({ href, children }) {
    const desktop = useContext(MarkdownActions);
    if (!href || !/^https?:\/\//i.test(href)) return <>{children}</>;
    if (!desktop) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
    const open = (e: MouseEvent) => {
      if (e.button > 1) return;
      e.preventDefault();
      desktop.openLink(href);
    };
    return <a href={href} data-tip={href} onClick={open} onAuxClick={open}>{children}</a>;
  },
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children ?? '');
    const lang = /language-([\w+#-]+)/.exec(className ?? '')?.[1];
    if (lang || text.includes('\n')) return <CodeBlock code={text.replace(/\n$/, '')} lang={lang} command={!!lang && COMMANDS.test(lang)} />;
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
 * arrives. Keep those same nodes on completion, including code scroll positions and selections.
 * Reference definitions and footnotes can resolve across blocks and need a single final parse.
 */
export const Markdown = memo(function Markdown({ text, className = '', streaming = false }: { text: string; className?: string; streaming?: boolean }) {
  const streamed = useRef(streaming);
  const blocks = useMemo(() => {
    if (streaming) streamed.current = true;
    return streamed.current && (streaming || !/\]:/.test(text)) ? splitBlocks(text) : null;
  }, [text, streaming]);
  return (
    <div className={`md selectable ${className}`}>
      {blocks ? blocks.map((b, i) => <Block key={i} text={b} growing={streaming && i === blocks.length - 1} />) : <Block text={text} />}
    </div>
  );
});
