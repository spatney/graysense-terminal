import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { indentLess, indentMore, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { closeSearchPanel, openSearchPanel } from '@codemirror/search';
import type { Text } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import { act, attachTo, readSessionFile, saveSessionFile } from '../lib/api';
import { baseName, dirName } from '../lib/format';
import { type Lines, linesText } from '../lib/lines';
import { native } from '../lib/platform';
import type { SessionFile } from '../lib/types';
import { MOBILE } from '../remote/viewport';
import { Markdown } from './Markdown';
import { createFileEditor, hasLongLines, setEditing, setWrapping } from './fileEditor';
import { copyText, Icon, Modal, showMenu, useMedia } from './ui';
import '../styles/file-viewer.css';

function Tool({ label, icon, run, disabled, pressed, className = '' }: {
  label: string; icon: string; run: () => void; disabled?: boolean; pressed?: boolean; className?: string;
}) {
  return (
    <button type="button" className={`icon-btn ${className}${pressed ? ' active' : ''}`} disabled={disabled} data-tip={label}
      aria-label={label} aria-pressed={pressed} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      <Icon name={icon} />
    </button>
  );
}

interface Props {
  bay: number;
  path: string;
  line?: number | null;
  onClose: () => void;
}

/** Keep the document, selection and undo history local to this device, outside React and the relay. */
export default function FileViewer({ bay, path, line, onClose }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const saved = useRef<{ revision: string | null; doc: Text } | null>(null);
  const [file, setFile] = useState<SessionFile | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditMode] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<'close' | 'reload' | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [lines, setLines] = useState<Lines | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null);
  const mobile = useMedia(MOBILE);
  const longLines = useMemo(() => !!file && hasLongLines(file.text), [file]);
  const wrap = !longLines && (wrapOverride ?? mobile);
  const markdown = /\.md$/i.test(path);
  const busy = saving || loading;

  useEffect(() => {
    let live = true;
    void readSessionFile(bay, path).then((data) => {
      if (!live) return;
      setFile(data);
      setPreview(markdown && !line && data.text.length <= 64 * 1024 ? data.text : null);
      setEditMode(false);
      setDirty(false);
      setLines(null);
      setCanUndo(false);
      setCanRedo(false);
      setError('');
    }, (e) => {
      if (live) setError(String(e));
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [bay, path, line, markdown, reload]);

  useLayoutEffect(() => {
    if (!file || !host.current) return;
    const { view, destroy } = createFileEditor(host.current, path, file.text, line, longLines, (u) => {
      const { doc, selection } = u.state;
      if (u.docChanged) {
        setDirty(!saved.current?.doc.eq(doc));
        setCanUndo(undoDepth(u.state) > 0);
        setCanRedo(redoDepth(u.state) > 0);
      }
      if (u.selectionSet || u.docChanged) {
        const { from, to, empty } = selection.main;
        setLines(empty ? null : [doc.lineAt(from).number, doc.lineAt(to - 1).number]);
      }
    });
    saved.current = { revision: file.revision, doc: view.state.doc };
    editor.current = view;
    return () => {
      editor.current = null;
      saved.current = null;
      destroy();
    };
  }, [file, line, longLines, path]);

  useLayoutEffect(() => {
    if (editor.current) setWrapping(editor.current, wrap);
  }, [file, wrap]);
  useLayoutEffect(() => {
    if (editor.current) setEditing(editor.current, editing);
  }, [file, editing]);
  useLayoutEffect(() => {
    if (editing && !confirm) editor.current?.focus();
  }, [confirm, editing]);
  useEffect(() => {
    if (!dirty && !saving) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    // Closing a native window doesn't necessarily unload the webview first.
    const stop = native?.getCurrentWebview().window.onCloseRequested((e) => {
      e.preventDefault();
      if (!saving) setConfirm('close');
      void native?.invoke('close_heard');
    });
    return () => {
      window.removeEventListener('beforeunload', warn);
      void stop?.then((unlisten) => unlisten());
    };
  }, [dirty, saving]);

  const save = async () => {
    const view = editor.current;
    const revision = saved.current?.revision;
    if (!view || !revision || !dirty || busy || confirm) return;
    const doc = view.state.doc;
    if (doc.length > 1024 * 1024) return setError('Keep the file under 1 MB to save it here.');
    setSaving(true);
    setError('');
    try {
      const next = await saveSessionFile(bay, path, revision, doc.toString());
      if (editor.current !== view) return;
      saved.current = { revision: next, doc };
      // The user may have kept typing while the host was saving.
      setDirty(!doc.eq(view.state.doc));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const leave = (action: 'close' | 'reload', discard = false) => {
    if (saving || (loading && dirty)) return;
    if (dirty && !discard) return setConfirm(action);
    if (action === 'close') return onClose();
    setConfirm(null);
    setLoading(true);
    setReload((n) => n + 1);
  };
  const close = () => {
    if (confirm) return setConfirm(null);
    if (editor.current && closeSearchPanel(editor.current)) return;
    leave('close');
  };
  const run = (command: Command) => {
    const view = editor.current;
    if (view) {
      command(view);
      view.focus();
    }
  };
  const find = () => {
    if (editor.current) openSearchPanel(editor.current);
  };
  const copy = () => {
    if (editor.current) void copyText(editor.current.state.doc.toString());
  };
  const menu = (anchor: Element) => showMenu(anchor, [
    { label: 'Reload from disk', icon: 'refresh', disabled: busy, onSelect: () => leave('reload') },
    { label: dirty ? 'Copy edits' : 'Copy contents', icon: 'copy', disabled: !file, onSelect: copy },
    { label: 'Copy path', icon: 'link', onSelect: () => void copyText(path, 'Path copied') },
    { sep: true },
    { label: 'Open in default app', icon: 'link-external', onSelect: () => void act({ type: 'openPath', path }) },
    { label: 'Open in VS Code', icon: 'vscode', onSelect: () => void act({ type: 'openInVsCode', path }) },
    { label: 'Reveal in File Explorer', icon: 'folder-opened', onSelect: () => void act({ type: 'revealPath', path }) },
  ], { alignRight: true });
  const key = (e: React.KeyboardEvent) => {
    if (e.altKey || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return;
    const k = e.key.toLowerCase();
    if (k === 's') void save();
    else if (k === 'f' && preview == null) find();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const toggleEdit = () => {
    setPreview(null);
    setEditMode(!editing);
  };
  const attachLines = preview == null ? lines : null;
  const status = loading ? 'Opening…' : saving ? 'Saving…' : dirty ? 'Unsaved changes'
    : editing ? (saved.current?.revision === file?.revision ? 'Editing' : 'Saved') : dirName(path);
  return (
    <Modal onClose={close} className="file-viewer" width={1120} labelledBy="file-title">
      <div className="file-sheet" onKeyDownCapture={key}>
        <header className="file-bar">
          <Tool label="Close file" icon="arrow-left" run={() => leave('close')} disabled={saving} />
          <div className="file-heading" data-tip={path}>
            <h3 id="file-title" className="ellipsis">{baseName(path)}</h3>
            <div className={`ellipsis${dirty ? ' unsaved' : ''}`} role="status">{status}</div>
          </div>
          {file && preview == null && <Tool label="Find in file" icon="search" run={find} disabled={loading || !!confirm} />}
          <button type="button" className="icon-btn" aria-label="File actions" data-tip="File actions" aria-haspopup="menu" onClick={(e) => menu(e.currentTarget)}>
            <Icon name="ellipsis" />
          </button>
          {file?.revision && (
            <button type="button" className={`btn${editing && !dirty && !saving ? '' : ' primary'}`} disabled={busy || !!confirm}
              onMouseDown={(e) => e.preventDefault()} onClick={() => (dirty ? void save() : toggleEdit())}>
              {saving ? <span className="spinner sm" /> : <Icon name={!editing ? 'edit' : dirty ? 'save' : 'check'} />}
              {!editing ? 'Edit' : dirty || saving ? 'Save' : 'Done'}
            </button>
          )}
        </header>
        {confirm ? (
          <div className="file-notice" role="alert">
            <span>Discard unsaved changes?</span>
            <button type="button" className="btn" autoFocus onClick={() => setConfirm(null)}>Keep editing</button>
            <button type="button" className="btn danger" onClick={() => leave(confirm, true)}>{confirm === 'close' ? 'Discard' : 'Discard and reload'}</button>
          </div>
        ) : error ? (
          <div className="file-notice" role="alert">
            <span className="selectable">{error}</span>
            {dirty && <button type="button" className="btn" onClick={copy}>Copy edits</button>}
            <button type="button" className="btn" disabled={busy} onClick={() => leave('reload')}>{file ? 'Reload' : 'Retry'}</button>
          </div>
        ) : file?.readOnly && <div className="file-notice" role="note">{file.readOnly}</div>}
        {loading && !file && <div className="empty"><span className="spinner" /></div>}
        {preview != null && <div className="file-markdown"><Markdown text={preview} /></div>}
        <div className="file-source" ref={host} hidden={!file || preview != null} inert={loading || !!confirm} />
        <footer className="file-bar" inert={loading || !!confirm}>
          {editing ? (
            <>
              <Tool label="Undo" icon="undo" run={() => run(undo)} disabled={!canUndo} />
              <Tool label="Redo" icon="redo" run={() => run(redo)} disabled={!canRedo} />
              <Tool label="Outdent" icon="indent" className="file-outdent" run={() => run(indentLess)} />
              <Tool label="Indent" icon="indent" run={() => run(indentMore)} />
            </>
          ) : (
            <button type="button" className="btn ghost file-attach" onMouseDown={(e) => e.preventDefault()} onClick={() => {
              onClose();
              void attachTo(bay, path, attachLines);
            }}>
              <Icon name="attach" />
              <span className="ellipsis">{attachLines ? `Attach lines ${linesText(attachLines)}` : 'Attach to message'}</span>
            </button>
          )}
          <span className="grow" />
          {markdown && file && !editing && (
            <Tool label={preview == null ? 'Preview Markdown' : 'View source'} icon={preview == null ? 'open-preview' : 'code'} run={() => {
              if (editor.current) closeSearchPanel(editor.current);
              setPreview(preview == null ? saved.current!.doc.toString() : null);
            }} />
          )}
          {file && !editing && <Tool label="Copy contents" icon="copy" run={copy} />}
          {file && preview == null && !longLines && <Tool label="Wrap lines" icon="word-wrap" pressed={wrap} run={() => setWrapOverride(!wrap)} />}
          {editing && <Tool label="Hide keyboard" icon="keyboard" className="file-keyboard" run={() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          }} />}
        </footer>
      </div>
    </Modal>
  );
}
