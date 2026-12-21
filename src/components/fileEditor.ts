import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, search, searchKeymap, SearchQuery, setSearchQuery } from '@codemirror/search';
import { Compartment, EditorState, type Extension, StateEffect } from '@codemirror/state';
import { EditorView, highlightActiveLine, keymap, lineNumbers, type Panel, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { baseName } from '../lib/format';
import { langOf } from '../lib/highlight';

const colors = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.bool, tags.null, tags.tagName, tags.heading], color: 'var(--syn-key)' },
  { tag: [tags.string, tags.regexp, tags.link], color: 'var(--syn-str)' },
  { tag: tags.number, color: 'var(--syn-num)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--syn-fn)' },
  { tag: [tags.attributeName, tags.propertyName], color: 'var(--syn-attr)' },
  { tag: [tags.typeName, tags.className, tags.standard(tags.variableName)], color: 'var(--syn-type)' },
  { tag: [tags.punctuation, tags.operator], color: 'var(--syn-punct)' },
]);

async function language(path: string): Promise<Extension | undefined> {
  const lang = langOf(path);
  switch (lang) {
    case 'typescript':
    case 'javascript':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: lang === 'typescript', jsx: /\.[jt]sx$/i.test(path) });
    case 'json': return (await import('@codemirror/lang-json')).json();
    case 'rust': return (await import('@codemirror/lang-rust')).rust();
    case 'python': return (await import('@codemirror/lang-python')).python();
    case 'markdown': return (await import('@codemirror/lang-markdown')).markdown();
    case 'css': return (await import('@codemirror/lang-css')).css();
    case 'xml': return /\.html$/i.test(path)
      ? (await import('@codemirror/lang-html')).html()
      : StreamLanguage.define((await import('@codemirror/legacy-modes/mode/xml')).xml);
    case 'powershell': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/powershell')).powerShell);
    case 'bash': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell);
    case 'go': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/go')).go);
    case 'sql': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/sql')).standardSQL);
    case 'yaml': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/yaml')).yaml);
    case 'ini': return /\.toml$/i.test(path)
      ? StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml)
      : StreamLanguage.define((await import('@codemirror/legacy-modes/mode/properties')).properties);
    case 'c':
    case 'cpp':
    case 'java':
    case 'kotlin':
    case 'csharp': return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clike'))[lang]);
  }
}

// A single row even with the landscape keyboard up. Use input rather than keyup for mobile IMEs.
function findBar(view: EditorView): Panel {
  const dom = document.createElement('div');
  dom.className = 'file-find';
  const input = document.createElement('input');
  input.className = 'input';
  input.placeholder = 'Find in file';
  input.value = getSearchQuery(view.state).search;
  input.setAttribute('aria-label', input.placeholder);
  input.setAttribute('main-field', 'true');
  input.setAttribute('autocorrect', 'off');
  input.autocapitalize = 'off';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.enterKeyHint = 'search';
  const result = document.createElement('span');
  result.setAttribute('role', 'status');
  dom.append(input, result);
  const step = (back: boolean) => {
    result.textContent = input.value && !(back ? findPrevious : findNext)(view) ? 'No match' : '';
  };
  input.oninput = () => {
    result.textContent = '';
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: input.value, literal: true })) });
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      step(e.shiftKey);
    }
  };
  const button = (name: string, icon: string, run: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `icon-btn codicon codicon-${icon}`;
    b.setAttribute('aria-label', name);
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = run;
    dom.append(b);
  };
  button('Previous match', 'arrow-up', () => step(true));
  button('Next match', 'arrow-down', () => step(false));
  button('Close find', 'close', () => closeSearchPanel(view));
  return {
    dom, top: true,
    mount() { input.focus({ preventScroll: true }); input.select(); },
    update({ state }) {
      const next = getSearchQuery(state).search;
      if (input.value !== next) input.value = next;
    },
  };
}

const mode = new Compartment();
const wrapping = new Compartment();
const readOnly = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
const editable = [highlightActiveLine(), bracketMatching(), keymap.of([indentWithTab])];

export function setEditing(view: EditorView, edit: boolean) {
  if (view.state.readOnly === !edit) return;
  closeSearchPanel(view);
  view.dispatch({ effects: mode.reconfigure(edit ? editable : readOnly) });
  if (!edit) {
    view.contentDOM.blur();
    return;
  }
  // Start where the reader scrolled, rather than jumping back to the first line.
  const { scrollTop, clientHeight } = view.scrollDOM;
  const cursor = view.state.selection.main;
  const block = view.lineBlockAt(cursor.head);
  if (cursor.empty && (block.bottom < scrollTop || block.top > scrollTop + clientHeight)) {
    view.dispatch({ selection: { anchor: view.lineBlockAtHeight(scrollTop + view.defaultLineHeight).from } });
  }
}

export function setWrapping(view: EditorView, wrap: boolean) {
  view.dispatch({ effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []) });
}

// Laying out a wrapped, minified bundle can stall WebKit even with line virtualization.
export function hasLongLines(text: string) {
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n' || text[i] === '\r') start = i + 1;
    else if (i - start >= 8192) return true;
  }
  return false;
}

export function createFileEditor(parent: HTMLElement, path: string, text: string, line: number | null | undefined, longLines: boolean, update: (u: ViewUpdate) => void) {
  const view = new EditorView({
    parent, doc: text,
    extensions: [
      mode.of(readOnly), wrapping.of([]), lineNumbers(), history(),
      search({ top: true, createPanel: findBar, literal: true }),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': baseName(path), tabindex: '0', autocomplete: 'off', class: 'selectable' }),
      EditorView.updateListener.of(update),
    ],
  });
  if (line && line > 0 && line <= view.state.doc.lines) {
    const anchor = view.state.doc.line(line).from;
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
  }

  // Don't hold up first paint for a parser or run it on huge/minified files.
  let live = true;
  if (text.length <= 256 * 1024 && !longLines) {
    void language(path).then((lang) => {
      if (live && lang) view.dispatch({ effects: StateEffect.appendConfig.of([lang, syntaxHighlighting(colors)]) });
    }).catch((e) => console.warn('Could not load syntax highlighting', e));
  }
  const resize = new ResizeObserver(() => {
    if (view.hasFocus && !view.state.readOnly) {
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
    }
  });
  resize.observe(parent);
  return { view, destroy: () => { live = false; resize.disconnect(); view.destroy(); } };
}
