import { useEffect, useState } from 'react';
import { applyWorktreeSetup, worktreeSetup } from '../../lib/api';
import { baseName, pathKey, shortPath } from '../../lib/format';
import { openOverlay, toast, useUi } from '../../lib/store';
import type { BayId, WorktreeDto, WorktreeSetup } from '../../lib/types';
import { Icon, Modal } from '../ui';

const doneKey = (w: WorktreeDto) => `gs-copy-setup:${w.id || pathKey(w.path)}`;
const commandKey = (w: WorktreeDto) => `gs-copy-command:${pathKey(w.repo)}`;

function preference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    toast('warn', `Couldn't read setup preferences: ${e}`);
    return null;
  }
}

function dismiss(w: WorktreeDto) {
  try {
    localStorage.setItem(doneKey(w), '1');
  } catch (e) {
    toast('warn', `Couldn't remember the setup choice: ${e}`);
  }
}

export function CopySetupNotice({ bay, w }: { bay: BayId; w: WorktreeDto }) {
  const dialog = useUi((s) => s.overlay?.kind === 'worktreeSetup');
  const [setup, setSetup] = useState<WorktreeSetup | null>(null);
  const [skipped, setSkipped] = useState(false);
  const key = doneKey(w);
  useEffect(() => {
    if (skipped || dialog) return;
    if (preference(key)) {
      setSkipped(true);
      return;
    }
    let live = true;
    void worktreeSetup(bay, w.path).then(
      (data) => live && setSetup(data),
      (e) => live && toast('warn', `Couldn't check the copy's environment: ${e}`),
    );
    return () => { live = false; };
  }, [bay, w.path, key, skipped, dialog]);
  if (!setup || skipped) return null;
  const notes = [
    setup.dependenciesPresent === false ? 'Dependencies not installed' : setup.dependenciesPresent ? 'Dependencies found' : null,
    setup.configs.length ? 'Local configuration not copied' : null,
  ].filter(Boolean);
  return (
    <section className="copy-setup-notice" aria-label="Separate copy setup">
      <Icon name="git-branch" />
      <div className="grow">
        <b>Your separate copy is ready.</b>
        <div>{notes.join(' · ') || 'Files ignored by Git stay in the original folder.'}</div>
      </div>
      <button type="button" className="btn sm" onClick={() => openOverlay({ kind: 'worktreeSetup', bay })}>Set up environment</button>
      <button type="button" className="btn sm ghost" onClick={() => { dismiss(w); setSkipped(true); }}>Skip</button>
    </section>
  );
}

export function CopySetupDialog({ bay, onClose }: { bay: BayId; onClose: () => void }) {
  const w = useUi((s) => s.bays.find((b) => b.id === bay)?.agent?.worktree);
  const [target] = useState(w);
  const home = useUi((s) => s.app?.home);
  const [setup, setSetup] = useState<WorktreeSetup | null>(null);
  const [configs, setConfigs] = useState<string[]>([]);
  const [command, setCommand] = useState('');
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = w && !w.pending && w.path === target?.path && w.id === target.id ? w.path : null;
  const savedKey = w && commandKey(w);
  useEffect(() => {
    if (!path || !savedKey) return;
    let live = true;
    void worktreeSetup(bay, path).then((data) => {
      if (!live) return;
      const saved = preference(savedKey);
      setCommand(saved ?? (data.dependenciesPresent ? '' : data.command ?? ''));
      setRemember(saved != null);
      setSetup(data);
    }).catch((e) => live && setError(String(e)));
    return () => { live = false; };
  }, [bay, path, savedKey]);
  useEffect(() => {
    if (!path) onClose();
  }, [path, onClose]);
  if (!w || !path || !savedKey) return null;
  const run = command.trim();
  const apply = async () => {
    setBusy(true);
    setError('');
    try {
      await applyWorktreeSetup(bay, path, configs, run);
    } catch (e) {
      setBusy(false);
      setError(String(e));
      return;
    }
    try {
      if (remember && run) localStorage.setItem(savedKey, run);
      else localStorage.removeItem(savedKey);
    } catch (e) {
      toast('warn', `Couldn't save the setup command preference: ${e}`);
    }
    dismiss(w);
    if (configs.length) toast('ok', `Copied ${configs.join(', ')} into the separate copy.`);
    onClose();
  };
  return (
    <Modal onClose={() => !busy && onClose()} width={530} labelledBy="copy-setup-title">
      <div className="modal-body worktree">
        <h3 id="copy-setup-title">Set up environment</h3>
        <p>Only in this separate copy: <b>{shortPath(path, home)}</b></p>
        {!setup && !error && <span className="spinner sm" />}
        {setup && (
          <>
            {setup.configs.length > 0 && (
              <div className="worktree-field">
                <b>Copy local settings from {shortPath(w.repo, home)}?</b>
                Select only files you trust this agent and the setup command to read. They may contain secrets. Nothing is selected by default.
                {setup.configs.map((name) => (
                  <label className="row" key={name}>
                    <input type="checkbox" checked={configs.includes(name)} disabled={busy} onChange={(e) => setConfigs(e.target.checked ? [...configs, name] : configs.filter((f) => f !== name))} />
                    {name}
                  </label>
                ))}
              </div>
            )}
            <label className="worktree-field">
              Setup command (optional)
              <input className="input" spellCheck={false} autoComplete="off" disabled={busy} value={command} onChange={(e) => setCommand(e.target.value)} />
            </label>
            <label className="row">
              <input type="checkbox" checked={remember} disabled={busy} onChange={(e) => setRemember(e.target.checked)} />
              Remember this command for {baseName(w.repo)} on this device
            </label>
            <p>Selected files are copied first. The command runs in a new terminal and can run project scripts. Only continue if you trust this project.</p>
          </>
        )}
        {error && <div className="worktree-error" role="alert">{error}</div>}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy || !!w.busy || !setup || (!configs.length && !run)} onClick={() => void apply()}>
          {busy ? 'Setting up…' : configs.length ? (run ? 'Copy and run' : 'Copy selected files') : 'Run in copy'}
        </button>
      </div>
    </Modal>
  );
}
