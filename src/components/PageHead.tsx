import { createContext, type KeyboardEvent, type ReactNode, useContext } from 'react';
import { closePage } from '../lib/api';
import { Icon } from './ui';

/** Narrow pages (860px and under) show a list's details in place, under what you picked. */
export const PageNarrow = createContext(false);
export const usePageNarrow = () => useContext(PageNarrow);

/** A page's head: its title, a line on where things stand, its actions, and the way back. */
export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="pg-head">
      <div className="pg-title">
        <h1>{title}</h1>
        {sub && <span className="pg-sub">{sub}</span>}
      </div>
      <div className="pg-actions">
        {children}
        <button type="button" className="icon-btn" aria-label="Back to the session" data-tip="Back to the session" data-keys="Esc" onClick={closePage}>
          <Icon name="close" />
        </button>
      </div>
    </header>
  );
}

export interface TabDef<T extends string> {
  id: T;
  label: string;
  /** Shown after the label, unless 0. */
  count?: number;
  /** The count is things waiting for you. */
  accent?: boolean;
  tip?: string;
}

/** A page's views. The arrow keys, Home and End move between them. */
export function PageTabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: TabDef<T>[]; value: T; onChange: (tab: T) => void }) {
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.id === value);
    const next = e.key === 'ArrowRight' ? (at + 1) % tabs.length : e.key === 'ArrowLeft' ? (at - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].id);
    (e.currentTarget.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="pg-tabs" role="tablist" aria-label={label} onKeyDown={keys}>
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} className={`pg-tab${on ? ' on' : ''}`} data-tip={t.tip} onClick={() => onChange(t.id)}>
            {t.label}
            {!!t.count && (
              <>
                {' '}
                <span className={`pg-count${t.accent ? ' accent' : ''}`}>{t.count}</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
