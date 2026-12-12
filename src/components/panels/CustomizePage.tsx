import { useState } from 'react';
import { createPortal } from 'react-dom';
import { act, setSide, showCustomize } from '../../lib/api';
import { type CustomizeTab, isCustomizeTab } from '../../lib/bays';
import { slug } from '../../lib/slash';
import { fillDraft, openOverlay, useUi } from '../../lib/store';
import type { AgentChoice, AgentDto, BayDto, BayId, Result, SavedPrompt, SkillChoice } from '../../lib/types';
import { PageHead, PageTabs } from '../PageHead';
import { Icon } from '../ui';
import { McpPanel } from './McpPanel';
import { PluginsPanel } from './PluginsPanel';

const okCount = (r: Result<unknown[]> | null | undefined) => (r && 'Ok' in r ? r.Ok.length : 0);

/** MCP servers, plugins, saved prompts, and the custom agents and skills sessions can use. The core loads the server and plugin lists as the page opens (for the tabs' counts). */
export function CustomizePage() {
  const panel = useUi((s) => s.settings?.side_panel);
  const tab: CustomizeTab = isCustomizeTab(panel) ? panel : 'mcp';
  const servers = useUi((s) => okCount(s.mcp?.servers));
  const plugins = useUi((s) => okCount(s.plugins?.installed));
  const prompts = useUi((s) => s.app?.prompts?.length ?? 0);
  // Where the tab shown puts its buttons, in the head (which stays put as you switch tabs).
  const [actions, setActions] = useState<HTMLElement | null>(null);

  return (
    <div className="pg pg-customize">
      <PageHead title="Customize" sub="The tools, prompts and skills your agents work with">
        <span ref={setActions} className="cz-head-actions" />
      </PageHead>
      <PageTabs
        label="Customize"
        value={tab}
        onChange={(t) => void showCustomize(t)}
        tabs={[
          { id: 'mcp', label: 'MCP servers', count: servers },
          { id: 'plugins', label: 'Plugins', count: plugins },
          { id: 'prompts', label: 'Prompts', count: prompts },
          { id: 'skills', label: 'Agents & skills' },
        ]}
      />
      {tab === 'mcp' && <McpPanel actions={actions} />}
      {tab === 'plugins' && <PluginsPanel actions={actions} />}
      {tab === 'prompts' && <Prompts actions={actions} />}
      {tab === 'skills' && <AgentsAndSkills />}
    </div>
  );
}

// ------------------------------------------------------------------ prompts

/** The parts of a prompt filled in each time (`{{version}}`), each once, in order. */
const fillsOf = (text: string) => [...new Set(text.match(/\{\{[^{}\n]*\}\}/g) ?? [])];

/** Saved prompts: what each says and the parts filled in each time; change or delete one. */
function Prompts({ actions }: { actions: HTMLElement | null }) {
  const prompts = useUi((s) => s.app?.prompts) ?? [];
  return (
    <>
      {actions &&
        createPortal(
          <button type="button" className="btn sm primary" onClick={() => openOverlay({ kind: 'savePrompt', text: '' })}>
            <Icon name="add" />
            New prompt
          </button>,
          actions,
        )}
      <div className="pg-body">
        <div className="pg-col">
          {prompts.length ? (
            <>
              <p className="pg-note">
                <Icon name="info" />
                <span className="grow">Type / and a prompt’s name in the message box. Parts written {'{{like this}}'} are filled in each time; Tab goes from one to the next.</span>
              </p>
              <div className="cz-list">
                {prompts.map((p) => (
                  <PromptRow key={p.id} p={p} />
                ))}
              </div>
              <p className="pg-foot">Save any of your messages as a prompt from its ⋯ menu.</p>
            </>
          ) : (
            <div className="empty">
              <Icon name="comment" />
              <h4>No saved prompts yet</h4>
              <p>Save one of your messages as a prompt from its ⋯ menu, or write one with New prompt. Then type / and its name in the message box.</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function PromptRow({ p }: { p: SavedPrompt }) {
  const fills = fillsOf(p.text);
  return (
    <div className="cz-row">
      <Icon name="comment" />
      <div className="cz-main">
        <span className="cz-name">
          <code>/{slug(p.name)}</code>
        </span>
        <span className="cz-desc">{p.text}</span>
        {fills.length > 0 && (
          <span className="cz-fills">
            {fills.map((f) => (
              <code key={f}>{f}</code>
            ))}
          </span>
        )}
      </div>
      <div className="cz-actions">
        <button type="button" className="icon-btn sm" data-tip="Change" aria-label={`Change ${p.name}`} onClick={() => openOverlay({ kind: 'savePrompt', id: p.id, name: p.name, text: p.text })}>
          <Icon name="edit" />
        </button>
        <button type="button" className="icon-btn sm" data-tip="Delete" aria-label={`Delete ${p.name}`} onClick={() => void act({ type: 'promptDelete', id: p.id })}>
          <Icon name="trash" />
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ agents and skills

/** A skill in the message box, as the `/` menu puts it (lib/slash.ts). */
const skillText = (k: SkillChoice) => `Use the ${k.name} skill${k.hint ? ` (${k.hint})` : ''}: `;

/** Put a skill in a session's message box and go there, with the keyboard in it. */
async function fillSkill(bay: BayId, k: SkillChoice) {
  // The message box can only take the keyboard once the page has made way for it.
  await setSide('hidden');
  fillDraft(bay, skillText(k));
}

/** What the session in front can use: custom agents to work as, and skills to ask for. */
function AgentsAndSkills() {
  const bay = useUi((s) => s.bays.find((b) => b.id === s.app?.focused && b.agent) ?? null);
  const agent = bay?.agent;
  return (
    <div className="pg-body">
      <div className="pg-col">
        {bay && agent ? (
          <Abilities bay={bay} agent={agent} />
        ) : (
          <div className="empty">
            <Icon name="person" />
            <p>Open a session to see the custom agents and skills it can use.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function Abilities({ bay, agent }: { bay: BayDto; agent: AgentDto }) {
  const agents = agent.agents ?? [];
  const skills = agent.skills ?? [];
  const note = (
    <p className="pg-note">
      <Icon name="info" />
      <span className="grow">What “{bay.title}” can use. They come from your Copilot config, the repository and your plugins.</span>
    </p>
  );
  if (!agents.length && !skills.length) {
    return (
      <>
        {note}
        <div className="empty">
          <Icon name="sparkle" />
          {agent.sessionId ? (
            <>
              <h4>No custom agents or skills</h4>
              <p>Add some to your Copilot config or the repository, or install a plugin that has them.</p>
              <button type="button" className="btn sm cz-empty-btn" onClick={() => void showCustomize('plugins')}>
                Browse plugins
              </button>
            </>
          ) : (
            <p>{agent.deferred ? 'They show once you send this session its first message.' : 'They show once this session has started.'}</p>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      {note}
      <span className="section-label">Custom agents</span>
      {agents.length ? (
        <div className="cz-list">
          {agents.map((a) => (
            <AgentRow key={a.id} bay={bay.id} a={a} on={a.id === agent.agent} />
          ))}
        </div>
      ) : (
        <p className="cz-none">None in this session.</p>
      )}
      <span className="section-label">Skills</span>
      {skills.length ? (
        <div className="cz-list">
          {skills.map((k) => (
            <div key={`${k.name}:${k.source ?? ''}`} className="cz-row">
              <Icon name="sparkle" />
              <div className="cz-main">
                <span className="cz-name">
                  {k.name}
                  {k.source && <span className="cz-from">{k.source}</span>}
                </span>
                {k.description && <span className="cz-desc">{k.description}</span>}
              </div>
              <div className="cz-actions">
                <button type="button" className="btn sm ghost" data-tip="Put it in the message box" aria-label={`Use ${k.name}`} onClick={() => void fillSkill(bay.id, k)}>
                  Use
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="cz-none">None in this session.</p>
      )}
      <p className="pg-foot">Work as an agent from the mode menu in the message box; type / for a skill.</p>
    </>
  );
}

/** A custom agent: work as it, or (`on`: the session works as it) go back to Copilot. */
function AgentRow({ bay, a, on }: { bay: BayId; a: AgentChoice; on: boolean }) {
  const select = (agent: string | null) => void act({ type: 'selectAgent', bay, agent });
  return (
    <div className={`cz-row${on ? ' on' : ''}`}>
      <Icon name="person" />
      <div className="cz-main">
        <span className="cz-name">
          {a.name}
          {a.source && <span className="cz-from">{a.source}</span>}
        </span>
        {a.description && <span className="cz-desc">{a.description}</span>}
      </div>
      <div className="cz-actions">
        {on ? (
          <>
            <span className="cz-on">
              <Icon name="check" />
              Working as it
            </span>
            <button type="button" className="btn sm ghost" data-tip="Work as Copilot again" aria-label={`Stop working as ${a.name}`} onClick={() => select(null)}>
              Stop
            </button>
          </>
        ) : (
          <button type="button" className="btn sm ghost" aria-label={`Work as ${a.name}`} onClick={() => select(a.id)}>
            Work as
          </button>
        )}
      </div>
    </div>
  );
}
