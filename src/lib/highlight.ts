import { useEffect, useSyncExternalStore } from 'react';
import type { HLJSApi } from 'highlight.js';

/** highlight.js, once loaded: it's a big part of the app, so it loads after the window is up. */
let hljs: HLJSApi | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Load highlight.js (once). What shows code renders again when it's there (see `useHighlighter`). */
export function loadHighlighter(): Promise<void> {
  loading ??= import('highlight.js/lib/common').then((m) => {
    hljs = m.default;
    for (const l of listeners) l();
  });
  return loading;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Whether code can be highlighted yet: until it can, code shows plain, and renders again once it can. */
export function useHighlighter(): boolean {
  const ready = useSyncExternalStore(subscribe, isReady, isReady);
  useEffect(() => {
    if (!ready) void loadHighlighter();
  }, [ready]);
  return ready;
}

const isReady = () => hljs != null;

/** Highlighted code by language and text: the same block often renders again (an answer finishing, a turn scrolled back to). */
const cache = new Map<string, string | null>();
const CACHE_MAX = 300;

/** `code` as highlighted HTML, or null to show it as plain text. Without a known language, a long enough snippet is recognized. */
export function highlight(code: string, lang: string | undefined): string | null {
  if (!hljs) {
    void loadHighlighter();
    return null;
  }
  const key = `${lang ?? ''}\u0000${code}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const html = highlightNow(hljs, code, lang);
  cache.set(key, html);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return html;
}

function highlightNow(hljs: HLJSApi, code: string, lang: string | undefined): string | null {
  try {
    if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    if (code.length < 20_000) {
      const r = hljs.highlightAuto(code);
      if (r.relevance >= 5) return r.value;
    }
  } catch {
    /* plain text */
  }
  return null;
}

const EXT_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  rs: 'rust',
  py: 'python',
  ps1: 'powershell',
  sh: 'bash',
  bash: 'bash',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cs: 'csharp',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  vue: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  sql: 'sql',
};

/** The highlight.js language for a file, from its extension. */
export function langOf(path: string | undefined): string | undefined {
  const ext = path?.split('.').pop()?.toLowerCase();
  return ext ? EXT_LANG[ext] : undefined;
}

const TOKEN = /<span[^>]*>|<\/span>|\n|[^<\n]+|</g;

/**
 * `lines` highlighted as one block (so a string or comment that spans lines comes out right), then
 * split back into a line each, closing and reopening the spans a line break cuts. Null when the
 * language isn't known.
 */
export function highlightLines(lines: readonly string[], lang: string | undefined): string[] | null {
  if (!lines.length) return [];
  if (!hljs) {
    void loadHighlighter();
    return null;
  }
  if (!lang || !hljs.getLanguage(lang)) return null;
  let html: string;
  try {
    html = hljs.highlight(lines.join('\n'), { language: lang, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
  const out: string[] = [];
  const open: string[] = [];
  let cur = '';
  for (const token of html.match(TOKEN) ?? []) {
    if (token === '\n') {
      out.push(cur + '</span>'.repeat(open.length));
      cur = open.join('');
      continue;
    }
    if (token.startsWith('<span')) open.push(token);
    else if (token === '</span>') open.pop();
    cur += token;
  }
  out.push(cur + '</span>'.repeat(open.length));
  return out.length === lines.length ? out : null;
}
