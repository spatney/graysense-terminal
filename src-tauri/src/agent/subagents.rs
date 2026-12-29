//! The subagents a session starts. Each has a card: what it was asked to do and how it's going.
//!
//! What one says and does can run to megabytes, so that's kept only while it works or while it's
//! being looked at. Otherwise it stays in the session's history, and is read from there when it's
//! asked for.

use std::collections::{HashMap, HashSet};

use github_copilot_sdk::SessionEvent;
use serde_json::Value;

use super::{AgentView, Effect, Item, Level, ToolCard, ToolState, at_ms, event_ms, fold, s, tool_label, tool_target, tool_verb};

/// How long after a subagent is done its conversation can be let go of (ms): by then the history has it.
const LET_GO_AFTER: i64 = 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SubState {
    Running,
    Done,
    Failed,
    /// It didn't get to finish: you stopped it, the agent that started it did, or Graysense closed.
    Stopped,
}

impl SubState {
    pub fn label(self) -> &'static str {
        match self {
            SubState::Running => "running",
            SubState::Done => "done",
            SubState::Failed => "failed",
            SubState::Stopped => "stopped",
        }
    }
}

/// What a subagent was asked to do and how it's going: its row in the conversation that started it.
#[derive(Clone, Debug, PartialEq, Hash)]
pub struct SubagentCard {
    /// The runtime's id for it.
    pub id: String,
    /// The subagent that started it (its id); None: the session's own agent.
    pub parent: Option<String>,
    pub name: String,
    /// The kind of agent it is ("explore", "code-review"…).
    pub kind: String,
    /// What it was asked to do, in a few words.
    pub description: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub state: SubState,
    /// What went wrong, when it failed.
    pub error: Option<String>,
    /// It wants to do something that needs your approval.
    pub asking: bool,
    /// The steps it took, and the latest: what it did, and to what.
    pub tools: u32,
    pub step: Option<(String, Option<String>)>,
    /// Tokens its model calls used, in and out.
    pub tokens: u64,
    /// When it was started, and when what it's working on now was asked of it (Unix ms).
    pub started: i64,
    pub since: Option<i64>,
    /// How long it worked before that, in all (ms).
    pub took: u64,
}

/// A subagent's conversation: what it was asked, and what it said and did.
#[derive(Default)]
pub struct Thread {
    pub items: Vec<Item>,
    index: HashMap<String, usize>,
    intents: HashMap<String, String>,
    /// When it was asked what it's working on (Unix ms).
    asked: Option<i64>,
    /// It couldn't be read from the history: it's tried again when it's asked for.
    failed: bool,
}

enum Body {
    /// In the history.
    Away,
    /// Being read from the history, and what happened meanwhile.
    Reading(Vec<SessionEvent>),
    Here(Box<Thread>),
}

pub struct Subagent {
    pub card: SubagentCard,
    body: Body,
    /// Goes up whenever its conversation changes.
    pub rev: u64,
    /// The `task` call that started it.
    call: String,
    /// What it was asked, for histories that don't have it as a message.
    prompt: Option<String>,
    /// The files it changed.
    files: Vec<String>,
    /// It was asked something more after it was done. The runtime only says when it's first done,
    /// so from then on its last answer says so.
    again: bool,
    /// Its latest message asked for no tools.
    answered: bool,
    /// When it last did something (Unix ms).
    last: i64,
}

impl Subagent {
    pub fn running(&self) -> bool {
        self.card.state == SubState::Running
    }

    /// Its conversation, when it's here.
    pub fn thread(&self) -> Option<&Thread> {
        match &self.body {
            Body::Here(t) => Some(t),
            _ => None,
        }
    }

    fn run(&mut self, at: i64) {
        self.answered = false;
        if self.running() {
            return;
        }
        self.again = true;
        self.card.state = SubState::Running;
        self.card.error = None;
        self.card.since = Some(at);
    }

    fn finish(&mut self, state: SubState, at: i64) {
        if let Some(since) = self.card.since.take() {
            self.card.took += (at - since).max(0) as u64;
        }
        self.card.state = state;
        self.card.step = None;
        self.card.asking = false;
        self.answered = false;
        if let Body::Here(t) = &mut self.body {
            t.settle(state, at);
        }
    }
}

/// What someone asked in a `user.message` event. What the runtime and Graysense tell an agent
/// isn't something it was asked.
fn asked(d: &Value) -> Option<String> {
    if matches!(d.get("source").and_then(Value::as_str), Some("system" | "memory")) {
        return None;
    }
    let content = s(d, "content")?;
    let text = crate::memory::split_included(&content).0.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// The tokens a model call used, in and out, from its `assistant.usage` event. (The history has only
/// the total of a subagent's first task.)
fn used(d: &Value) -> u64 {
    ["inputTokens", "outputTokens"].iter().filter_map(|k| d.get(k)?.as_u64()).sum()
}

/// The files a tool call's event says it changed: the one it was asked to write, or those it wrote.
fn changed(ev: &SessionEvent) -> Vec<String> {
    let d = &ev.data;
    if ev.event_type == "tool.execution_start" {
        let writes = matches!(d.get("toolName").and_then(Value::as_str), Some("edit" | "create" | "apply_patch"));
        return writes.then(|| s(d.get("arguments")?, "path")).flatten().into_iter().collect();
    }
    let edits = d.get("fileEdits").and_then(Value::as_array).into_iter().flatten();
    edits.filter(|e| e.get("kind").and_then(Value::as_str) != Some("delete")).filter_map(|e| s(e, "path")).collect()
}

impl Thread {
    /// Fold one of its events in. Returns whether that changed anything.
    fn apply(&mut self, ev: &SessionEvent) -> bool {
        let d = &ev.data;
        let notice = |level, text: String| Some(Item::Notice { level, text });
        let said = match ev.event_type.as_str() {
            "user.message" => {
                let Some(text) = asked(d) else { return false };
                self.asked = event_ms(ev);
                Some(Item::User { text, files: Vec::new(), took: None, event_id: None, tokens: 0 })
            }
            "assistant.turn_end" => {
                let (Some(t0), Some(t1), Some(Item::User { took, .. })) = (self.asked, event_ms(ev), self.latest_question()) else { return false };
                *took = Some((t1 - t0).max(0) as u64);
                return true;
            }
            "assistant.usage" => {
                let Some(Item::User { tokens, .. }) = self.latest_question() else { return false };
                *tokens += used(d);
                return true;
            }
            "session.compaction_complete" if d.get("success").and_then(Value::as_bool) != Some(false) && s(d, "outcome").is_none_or(|o| o == "applied") => {
                notice(Level::Info, "Context compacted to free up space".into())
            }
            "session.warning" if s(d, "warningType").as_deref() != Some("interrupted_tools") => s(d, "message").and_then(|m| notice(Level::Warn, m)),
            "session.error" => s(d, "message").and_then(|m| notice(Level::Error, m)),
            _ => return fold(&mut self.items, &mut self.index, &mut self.intents, ev).is_some(),
        };
        let Some(item) = said else { return false };
        self.items.push(item);
        true
    }

    fn latest_question(&mut self) -> Option<&mut Item> {
        self.items.iter_mut().rev().find(|i| matches!(i, Item::User { .. }))
    }

    /// Close what's left open: nothing runs in it since `at`.
    fn settle(&mut self, state: SubState, at: i64) {
        if let (Some(t0), Some(Item::User { took: took @ None, .. })) = (self.asked, self.latest_question()) {
            *took = Some((at - t0).max(0) as u64);
        }
        for item in &mut self.items {
            match item {
                Item::Assistant { done, .. } | Item::Reasoning { done, .. } => *done = true,
                Item::Tool(card) if card.state == ToolState::Running => {
                    card.state = if state == SubState::Done { ToolState::Ok } else { ToolState::Failed };
                    if card.state == ToolState::Failed {
                        card.error.get_or_insert_with(|| "Stopped before it finished.".into());
                    }
                }
                _ => {}
            }
        }
    }

    fn tool(&mut self, call: &str) -> Option<&mut ToolCard> {
        let i = self.index.get(&format!("tool:{call}")).copied()?;
        match self.items.get_mut(i) {
            Some(Item::Tool(card)) => Some(card),
            _ => None,
        }
    }
}

impl AgentView {
    pub fn subagents_running(&self) -> usize {
        self.subagents.iter().filter(|x| x.running()).count()
    }

    pub fn subagent(&self, id: &str) -> Option<&Subagent> {
        self.subagents.iter().find(|x| x.card.id == id)
    }

    fn position(&self, id: &str) -> Option<usize> {
        self.subagents.iter().position(|x| x.card.id == id)
    }

    /// The subagent whose tool call this is, while it runs.
    pub fn asker(&self, call: Option<&str>) -> Option<String> {
        self.calls.get(call?).cloned()
    }

    /// The files a subagent, and those it started, changed.
    pub(super) fn files_of_subagent(&self, id: &str) -> Vec<String> {
        let family = self.family(HashSet::from([id.to_owned()]));
        self.subagents.iter().filter(|x| family.contains(&x.card.id)).flat_map(|x| x.files.iter().cloned()).collect()
    }

    /// Subagents and all those they started. (One always comes after the one that started it.)
    fn family(&self, mut ids: HashSet<String>) -> HashSet<String> {
        for x in &self.subagents {
            if x.card.parent.as_ref().is_some_and(|p| ids.contains(p)) {
                ids.insert(x.card.id.clone());
            }
        }
        ids
    }

    fn next_rev(&mut self) -> u64 {
        self.sub_rev += 1;
        self.sub_rev
    }

    // -------------------------------------------------------------- events

    /// Fold in an event about a subagent. None: it isn't about one of this session's.
    pub(super) fn apply_subagent(&mut self, ev: &SessionEvent) -> Option<Vec<Effect>> {
        let d = &ev.data;
        let at = at_ms(ev);
        let mut fx = Vec::new();
        if ev.event_type == "subagent.started" {
            self.start_subagent(ev, at, &mut fx);
            return Some(fx);
        }
        // Before events had an agent's id, they had the call that started it.
        let call = d.get("parentToolCallId").or_else(|| d.get("toolCallId").filter(|_| ev.event_type.starts_with("subagent."))).and_then(Value::as_str);
        let i = ev.agent_id.as_deref().and_then(|id| self.position(id)).or_else(|| self.subagents.iter().position(|x| Some(x.call.as_str()) == call))?;

        let x = &mut self.subagents[i];
        x.last = at;
        // Text as it streams in: nothing on its card.
        if ev.event_type.ends_with("_delta")
            && let Body::Here(t) = &mut x.body
        {
            if t.apply(ev) {
                self.subagents[i].rev = self.next_rev();
            }
            return Some(fx);
        }
        let id = x.card.id.clone();
        let mut card = true;
        match ev.event_type.as_str() {
            "subagent.configured" => {
                x.card.model = s(d, "model").or(x.card.model.take());
                x.card.effort = s(d, "reasoningEffort");
            }
            "session.model_change" => {
                x.card.model = s(d, "newModel").or(x.card.model.take());
                x.card.effort = s(d, "reasoningEffort");
            }
            "user.message" if asked(d).is_some() => x.run(at),
            "assistant.turn_start" => x.run(at),
            "assistant.message" => {
                let asks = d.get("toolRequests").and_then(Value::as_array).is_some_and(|r| !r.is_empty());
                x.answered = !asks && s(d, "content").is_some_and(|c| !c.trim().is_empty());
                card = false;
            }
            "assistant.turn_end" if x.again && x.answered => self.finish_subagent(i, SubState::Done, at),
            "tool.execution_start" if s(d, "toolName").as_deref() != Some("report_intent") => {
                x.run(at);
                x.card.tools += 1;
                if let Some(call) = s(d, "toolCallId") {
                    self.calls.insert(call, id.clone());
                }
            }
            "tool.execution_complete" => {
                self.calls.remove(d.get("toolCallId").and_then(Value::as_str).unwrap_or_default());
                card = false;
            }
            "permission.requested" => {
                // The request itself can come before what says whose tool call it's about.
                let call = d.pointer("/permissionRequest/toolCallId").and_then(Value::as_str);
                for item in &mut self.items {
                    if let Item::Permission(p) = item
                        && p.agent.is_none()
                        && p.reply.is_some()
                        && call.is_some()
                        && p.call() == call
                    {
                        p.agent = Some(id.clone());
                    }
                }
                self.mark_asking();
            }
            "assistant.usage" => x.card.tokens += used(d),
            "subagent.completed" | "subagent.failed" => {
                let n = |k: &str| d.get(k).and_then(Value::as_u64).unwrap_or(0);
                x.card.tools = x.card.tools.max(n("totalToolCalls") as u32);
                x.card.tokens = x.card.tokens.max(n("totalTokens"));
                let state = match (ev.event_type.as_str(), d.get("cancelled").and_then(Value::as_bool)) {
                    ("subagent.failed", _) => SubState::Failed,
                    (_, Some(true)) => SubState::Stopped,
                    _ => SubState::Done,
                };
                self.finish_subagent(i, state, at);
                self.subagents[i].card.error = s(d, "error").filter(|e| !e.trim().is_empty());
                let name = &self.subagents[i].card.name;
                fx.push(match state {
                    SubState::Done => self.log(Level::Ok, format!("Subagent {name} finished")),
                    SubState::Failed => self.log(Level::Warn, format!("Subagent {name} failed")),
                    _ => self.log(Level::Info, format!("Subagent {name} stopped")),
                });
            }
            _ => card = false,
        }

        // Its conversation: here while it works.
        let working = self.subagents[i].running() && !self.replaying;
        let x = &mut self.subagents[i];
        let grew = match &mut x.body {
            Body::Here(t) => t.apply(ev),
            Body::Reading(later) => {
                later.push(ev.clone());
                false
            }
            Body::Away if working => {
                // It was asked something more: what it did before that comes from the history.
                x.body = Body::Reading(vec![ev.clone()]);
                fx.push(Effect::ReadSubagent(id.clone()));
                false
            }
            Body::Away => false,
        };
        if grew {
            self.name_agents_in(i, d.get("toolCallId").and_then(Value::as_str));
            self.subagents[i].rev = self.next_rev();
        }
        if ev.event_type == "tool.execution_start" && working && let Some(name) = s(d, "toolName").filter(|n| n != "report_intent") {
            let x = &mut self.subagents[i];
            let card = match &mut x.body {
                Body::Here(t) => t.tool(d.get("toolCallId").and_then(Value::as_str).unwrap_or_default()),
                _ => None,
            };
            x.card.step = Some(match card {
                Some(card) => {
                    let target = card.target();
                    (tool_label(card, target.as_deref()), target)
                }
                None => (tool_verb(&name), tool_target(&name, d.get("arguments").unwrap_or(&Value::Null))),
            });
        }
        for path in changed(ev) {
            let files = &mut self.subagents[i].files;
            if !files.contains(&path) {
                files.push(path.clone());
                self.note_changed(path);
            }
        }
        if card && !self.replaying {
            self.show_card(i);
        }
        Some(fx)
    }

    fn start_subagent(&mut self, ev: &SessionEvent, at: i64, fx: &mut Vec<Effect>) {
        let d = &ev.data;
        let call = s(d, "toolCallId").unwrap_or_default();
        let Some(id) = ev.agent_id.clone().or_else(|| Some(call.clone()).filter(|c| !c.is_empty())) else { return };
        if let Some(i) = self.position(&id) {
            self.subagents[i].run(at);
            self.show_card(i);
            return;
        }
        // What the agent asked for says more than the kind of agent's own name and description.
        let parent = s(d, "parentId").filter(|p| self.position(p).is_some());
        let host = match parent.as_ref().and_then(|p| self.position(p)) {
            Some(p) => match &mut self.subagents[p].body {
                Body::Here(t) => t.tool(&call).map(|c| c.args.clone()),
                _ => None,
            },
            None => self.index.get(&format!("tool:{call}")).and_then(|&i| match self.items.get(i) {
                Some(Item::Tool(c)) => Some(c.args.clone()),
                _ => None,
            }),
        };
        let asked = |k: &str| host.as_ref().and_then(|a| s(a, k)).filter(|x| !x.trim().is_empty());
        let given = |k: &str| s(d, k).filter(|x| !x.trim().is_empty());
        let card = SubagentCard {
            name: asked("name").or_else(|| given("agentDisplayName")).or_else(|| given("agentName")).unwrap_or_else(|| "subagent".into()),
            kind: given("agentType").or_else(|| given("agentName")).unwrap_or_default(),
            description: asked("description").or_else(|| given("agentDescription")).unwrap_or_default(),
            model: given("model"),
            effort: None,
            state: SubState::Running,
            error: None,
            asking: false,
            tools: 0,
            step: None,
            tokens: 0,
            started: at,
            since: Some(at),
            took: 0,
            parent,
            id,
        };
        fx.push(self.log(Level::Info, format!("Started subagent {}", card.name)));
        let prompt = if ev.agent_id.is_none() { asked("prompt") } else { None };
        let body = if self.replaying { Body::Away } else { Body::Here(Box::default()) };
        let rev = self.next_rev();
        self.subagents.push(Subagent { card, body, rev, call, prompt, files: Vec::new(), again: false, answered: false, last: at });
        self.place_card(self.subagents.len() - 1);
    }

    /// The runtime says a subagent has nothing left to do, or how it ended: after it was asked
    /// something more, that's all that does.
    pub(super) fn subagent_news(&mut self, ev: &SessionEvent) {
        let kind = |k: &str| ev.data.pointer(&format!("/kind/{k}")).and_then(Value::as_str);
        let state = match (kind("type"), kind("status")) {
            (Some("agent_completed"), Some("failed")) => SubState::Failed,
            (Some("agent_completed"), Some("cancelled" | "killed")) => SubState::Stopped,
            (Some("agent_idle" | "agent_completed"), _) => SubState::Done,
            _ => return,
        };
        let Some(i) = kind("agentId").and_then(|id| self.position(id)) else { return };
        if self.subagents[i].running() {
            self.finish_subagent(i, state, at_ms(ev));
            self.show_card(i);
        }
    }

    fn finish_subagent(&mut self, i: usize, state: SubState, at: i64) {
        self.subagents[i].finish(state, at);
        self.subagents[i].rev = self.next_rev();
        let id = self.subagents[i].card.id.clone();
        self.calls.retain(|_, agent| *agent != id);
    }

    /// None of them is working any more.
    pub(super) fn finish_subagents(&mut self, state: SubState) {
        for i in 0..self.subagents.len() {
            if self.subagents[i].running() {
                let last = self.subagents[i].last;
                self.finish_subagent(i, state, last);
                self.show_card(i);
            }
        }
    }

    /// Mark the subagents whose requests are waiting for you.
    pub(super) fn mark_asking(&mut self) {
        let asking: HashSet<String> = self.items.iter().filter(|i| i.pending()).filter_map(|i| if let Item::Permission(p) = i { p.agent.clone() } else { None }).collect();
        for i in 0..self.subagents.len() {
            let card = &mut self.subagents[i].card;
            let now = asking.contains(&card.id);
            if card.asking != now {
                card.asking = now;
                self.show_card(i);
            }
        }
    }

    // -------------------------------------------------------------- where a card shows

    /// Put a subagent's card in the conversation that started it, in place of the call that did.
    fn place_card(&mut self, i: usize) {
        let (card, call) = (self.subagents[i].card.clone(), self.subagents[i].call.clone());
        let parent = card.parent.as_deref().and_then(|p| self.position(p));
        let (items, index) = match parent {
            None => (&mut self.items, &mut self.index),
            Some(p) => match &mut self.subagents[p].body {
                Body::Here(t) => (&mut t.items, &mut t.index),
                _ => return,
            },
        };
        let key = format!("sub:{}", card.id);
        let at = index.get(&key).or_else(|| index.get(&format!("tool:{call}"))).copied().filter(|&at| at < items.len());
        let item = Item::Subagent(Box::new(card));
        let at = match at {
            Some(at) => {
                items[at] = item;
                at
            }
            None => {
                items.push(item);
                items.len() - 1
            }
        };
        index.insert(key, at);
        if let Some(p) = parent {
            self.subagents[p].rev = self.next_rev();
        }
    }

    /// Bring a subagent's card up to date where it shows, if it does.
    fn show_card(&mut self, i: usize) {
        let key = format!("sub:{}", self.subagents[i].card.id);
        let shows = match self.subagents[i].card.parent.as_deref().and_then(|p| self.position(p)) {
            None => self.index.contains_key(&key),
            Some(p) => self.subagents[p].thread().is_some_and(|t| t.index.contains_key(&key)),
        };
        if shows {
            self.place_card(i);
        }
    }

    /// The same for all of them.
    pub(super) fn show_cards(&mut self) {
        for i in 0..self.subagents.len() {
            self.show_card(i);
        }
    }

    // -------------------------------------------------------------- names for ids

    /// The names of the subagents a tool call is about (`read_agent`, `write_agent`).
    fn names_for(&self, card: &ToolCard) -> Option<String> {
        if !matches!(card.name.as_str(), "read_agent" | "write_agent") {
            return None;
        }
        let one = card.args.get("agent_id").and_then(Value::as_str);
        let many = card.args.get("agent_ids").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        let names: Vec<&str> = one.into_iter().chain(many).filter_map(|id| Some(self.subagent(id)?.card.name.as_str())).collect();
        (!names.is_empty()).then(|| names.join(", "))
    }

    /// Say who the tool call at `at` in the session's own conversation is about.
    pub(super) fn name_agents_at(&mut self, at: usize) {
        let Some(about) = self.items.get(at).and_then(|i| if let Item::Tool(c) = i { self.names_for(c) } else { None }) else { return };
        if let Some(Item::Tool(c)) = self.items.get_mut(at) {
            c.about = Some(about);
        }
    }

    /// The same in a subagent's conversation, for one tool call or (None) all of them.
    fn name_agents_in(&mut self, i: usize, call: Option<&str>) {
        let Some(t) = self.subagents[i].thread() else { return };
        let named: Vec<(usize, String)> = match call {
            Some(call) => t.index.get(&format!("tool:{call}")).into_iter().copied().collect::<Vec<_>>(),
            None => (0..t.items.len()).collect(),
        }
        .into_iter()
        .filter_map(|at| match t.items.get(at) {
            Some(Item::Tool(c)) if c.about.is_none() => Some((at, self.names_for(c)?)),
            _ => None,
        })
        .collect();
        if let Body::Here(t) = &mut self.subagents[i].body {
            for (at, about) in named {
                if let Item::Tool(c) = &mut t.items[at] {
                    c.about = Some(about);
                }
            }
        }
    }

    // -------------------------------------------------------------- conversations, here and away

    /// Someone wants to see what a subagent did: what couldn't be read is tried again.
    pub fn open_subagent(&mut self, id: &str) -> Result<(), String> {
        let i = self.position(id).ok_or("That subagent isn't in this session any more.")?;
        let x = &mut self.subagents[i];
        if x.thread().is_some_and(|t| t.failed) {
            x.body = Body::Away;
        }
        Ok(())
    }

    /// A subagent's conversation is being shown. Returns whether it has to be read from the history.
    pub fn read_subagent(&mut self, id: &str) -> bool {
        let Some(i) = self.position(id) else { return false };
        let away = matches!(self.subagents[i].body, Body::Away);
        if away {
            self.subagents[i].body = Body::Reading(Vec::new());
        }
        away
    }

    /// What the history has of a subagent (or why it couldn't be read).
    pub fn subagent_read(&mut self, id: &str, events: Result<Vec<SessionEvent>, String>) {
        let Some(i) = self.position(id) else { return };
        let Body::Reading(later) = std::mem::replace(&mut self.subagents[i].body, Body::Away) else { return };
        let mut thread = Thread::default();
        let mut seen = HashSet::new();
        let (events, problem) = match events {
            Ok(events) => (events, None),
            Err(e) => (Vec::new(), Some(e)),
        };
        if let Some(e) = problem {
            thread.failed = true;
            thread.items.push(Item::Notice { level: Level::Error, text: format!("Couldn't read what it did before: {e}") });
        } else if let Some(prompt) = self.subagents[i].prompt.clone().filter(|_| !events.iter().any(|e| e.event_type == "user.message")) {
            thread.items.push(Item::User { text: prompt, files: Vec::new(), took: None, event_id: None, tokens: 0 });
            thread.asked = Some(self.subagents[i].card.started);
        }
        for ev in events.iter().chain(&later) {
            if ev.id.is_empty() || seen.insert(ev.id.as_str()) {
                thread.apply(ev);
            }
        }
        self.show_thread(i, thread);
    }

    /// Keep a conversation just read, with the cards of the subagents it started in it.
    fn show_thread(&mut self, i: usize, mut thread: Thread) {
        if !self.subagents[i].running() {
            thread.settle(self.subagents[i].card.state, self.subagents[i].last);
        }
        self.subagents[i].body = Body::Here(Box::new(thread));
        self.name_agents_in(i, None);
        let id = self.subagents[i].card.id.clone();
        for child in 0..self.subagents.len() {
            if self.subagents[child].card.parent.as_ref() == Some(&id) {
                self.place_card(child);
            }
        }
        self.subagents[i].rev = self.next_rev();
    }

    /// Let go of what subagents did once they're done, unless it's shown.
    pub fn let_go_of_subagents(&mut self, now: i64, shown: impl Fn(&str) -> bool) {
        for x in &mut self.subagents {
            if matches!(x.body, Body::Here(_)) && !x.running() && now - x.last > LET_GO_AFTER && !shown(&x.card.id) {
                x.body = Body::Away;
            }
        }
    }

    // -------------------------------------------------------------- reading the whole session again

    /// Forget the subagents, to build them from the history again. Returns the ones whose
    /// conversation was here.
    pub(super) fn reset_subagents(&mut self) -> Vec<String> {
        self.calls.clear();
        std::mem::take(&mut self.subagents).into_iter().filter(|x| !matches!(x.body, Body::Away)).map(|x| x.card.id).collect()
    }

    /// Build the conversations that were here from the same history.
    pub(super) fn restore_subagents(&mut self, here: Vec<String>, events: &[SessionEvent]) {
        for id in here {
            let Some(i) = self.position(&id) else { continue };
            let call = self.subagents[i].call.clone();
            let its = |ev: &&SessionEvent| ev.agent_id.as_deref() == Some(id.as_str()) || (ev.agent_id.is_none() && !call.is_empty() && ev.data.get("parentToolCallId").and_then(Value::as_str) == Some(call.as_str()));
            let mut thread = Thread::default();
            for ev in events.iter().filter(its) {
                thread.apply(ev);
            }
            self.show_thread(i, thread);
        }
    }

    /// Forget the subagents started from `index` on in the session's own conversation, which is
    /// rewound to there. What the others did is read again: it may have been taken back too.
    pub(super) fn drop_subagents_from(&mut self, index: usize) {
        let gone: HashSet<String> = self.index.iter().filter(|(k, i)| **i >= index && k.starts_with("sub:")).map(|(k, _)| k["sub:".len()..].to_owned()).collect();
        let gone = self.family(gone);
        self.subagents.retain(|x| !gone.contains(&x.card.id));
        self.calls.clear();
        for i in 0..self.subagents.len() {
            self.subagents[i].body = Body::Away;
            self.subagents[i].rev = self.next_rev();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{Mode, PermissionPrompt, Status};
    use serde_json::json;

    /// An event at `at` seconds, about `agent` ("" for the session's own).
    fn ev(id: &str, agent: &str, at: i64, ty: &str, data: Value) -> SessionEvent {
        let time = chrono::DateTime::from_timestamp(1_798_000_000 + at, 0).unwrap().to_rfc3339();
        let mut e = json!({ "id": id, "timestamp": time, "type": ty, "data": data });
        if !agent.is_empty() {
            e["agentId"] = json!(agent);
        }
        serde_json::from_value(e).unwrap()
    }

    fn view() -> AgentView {
        let mut v = AgentView::new(1, std::env::temp_dir(), Mode::Interactive);
        v.status = Status::Idle;
        v
    }

    /// As the runtime reports the session's agent starting a reviewer.
    fn started() -> Vec<SessionEvent> {
        vec![
            ev("u1", "", 0, "user.message", json!({ "content": "Review my change" })),
            ev("t1s", "", 1, "tool.execution_start", json!({ "toolCallId": "c1", "toolName": "task", "arguments": { "agent_type": "code-review", "name": "reviewer", "description": "Review the diff", "prompt": "Look for bugs." } })),
            ev("a1s", "a1", 2, "subagent.started", json!({ "toolCallId": "c1", "agentName": "code-review", "agentDisplayName": "reviewer", "agentDescription": "Review the diff", "model": "haiku", "agentType": "code-review", "executionMode": "background" })),
            ev("t1c", "", 2, "tool.execution_complete", json!({ "toolCallId": "c1", "success": true, "result": { "content": "Agent started in background with agent_id: a1." } })),
            ev("a1f", "a1", 2, "subagent.configured", json!({ "model": "haiku-4.5", "reasoningEffort": "low", "multiTurn": true })),
            ev("a1u", "a1", 2, "user.message", json!({ "content": "Look for bugs.", "source": "agent-main" })),
        ]
    }

    fn worked() -> Vec<SessionEvent> {
        vec![
            ev("a1m", "a1", 5, "assistant.message", json!({ "messageId": "m1", "content": "", "toolRequests": [{ "toolCallId": "x1", "name": "edit" }], "parentToolCallId": "c1" })),
            ev("a1t", "a1", 5, "tool.execution_start", json!({ "toolCallId": "x1", "toolName": "edit", "arguments": { "path": "app.ts" }, "parentToolCallId": "c1" })),
            ev("a1r", "a1", 5, "assistant.usage", json!({ "inputTokens": 1000, "outputTokens": 50 })),
        ]
    }

    fn answered() -> Vec<SessionEvent> {
        vec![
            ev("a1d", "a1", 9, "tool.execution_complete", json!({ "toolCallId": "x1", "success": true, "result": { "content": "Edited." }, "fileEdits": [{ "kind": "edit", "path": "app.ts" }] })),
            ev("a1n", "a1", 12, "assistant.message", json!({ "messageId": "m2", "content": "No bugs.", "toolRequests": [] })),
            ev("a1e", "a1", 12, "assistant.turn_end", json!({})),
            ev("a1z", "a1", 12, "subagent.completed", json!({ "toolCallId": "c1", "totalToolCalls": 1, "totalTokens": 1050, "durationMs": 10_000 })),
        ]
    }

    fn apply(v: &mut AgentView, events: &[SessionEvent]) -> Vec<Effect> {
        events.iter().flat_map(|e| v.apply(e)).collect()
    }

    fn card(v: &AgentView) -> &SubagentCard {
        let Some(Item::Subagent(c)) = v.items.iter().find(|i| matches!(i, Item::Subagent(_))) else { panic!("no card") };
        c
    }

    /// A conversation in words: "? asked", "> said", "- step", "* subagent".
    fn told(v: &AgentView, id: &str) -> Vec<String> {
        let t = v.subagent(id).and_then(Subagent::thread).expect("its conversation");
        t.items
            .iter()
            .map(|i| match i {
                Item::User { text, .. } => format!("? {text}"),
                Item::Assistant { text, done } => format!("{} {text}", if *done { ">" } else { "…" }),
                Item::Tool(c) => format!("- {} {}", c.name, c.target().unwrap_or_default()),
                Item::Subagent(c) => format!("* {} {}", c.name, c.state.label()),
                Item::Notice { text, .. } => format!("! {text}"),
                _ => "other".into(),
            })
            .collect()
    }

    #[test]
    fn a_subagent_shows_as_one_card_and_its_work_is_a_conversation_of_its_own() {
        let mut v = view();
        apply(&mut v, &started());
        // One row, where it was started: not a tool call and a card.
        assert_eq!(v.items.len(), 2);
        assert_eq!((card(&v).name.as_str(), card(&v).kind.as_str(), card(&v).description.as_str(), card(&v).state), ("reviewer", "code-review", "Review the diff", SubState::Running));
        assert_eq!((card(&v).model.as_deref(), card(&v).effort.as_deref()), (Some("haiku-4.5"), Some("low")));
        apply(&mut v, &worked());
        assert_eq!(card(&v).step, Some(("Edit".into(), Some("app.ts".into()))));
        assert_eq!((card(&v).tools, card(&v).tokens, v.subagents_running()), (1, 1050, 1));
        apply(&mut v, &answered());
        let c = card(&v);
        assert_eq!((c.state, c.took, c.since, c.tools, c.tokens), (SubState::Done, 10_000, None, 1, 1050));
        assert_eq!(told(&v, "a1"), ["? Look for bugs.", "- edit app.ts", "> No bugs."]);
        // The session's own conversation has none of it, but what it changed is the session's.
        assert_eq!(v.items.len(), 2);
        assert_eq!(v.files, ["app.ts"]);
        assert_eq!(v.subagents_running(), 0);
    }

    #[test]
    fn asking_it_something_more_sets_it_to_work_until_it_answers() {
        let mut v = view();
        apply(&mut v, &[started(), worked(), answered()].concat());
        apply(&mut v, &[ev("f1", "a1", 100, "user.message", json!({ "content": "And the tests?", "source": "agent-main" }))]);
        assert_eq!((card(&v).state, card(&v).since), (SubState::Running, Some(1_798_000_100_000)));
        apply(&mut v, &[ev("f2", "a1", 104, "assistant.message", json!({ "messageId": "m3", "content": "They pass.", "toolRequests": [] }))]);
        assert!(card(&v).state == SubState::Running);
        // The runtime doesn't report it done a second time: its turn's end does, or the news that it's idle.
        let mut told_so = view();
        apply(&mut told_so, &[started(), worked(), answered()].concat());
        apply(&mut told_so, &[ev("f1", "a1", 100, "user.message", json!({ "content": "And the tests?" })), ev("n1", "", 105, "system.notification", json!({ "kind": { "type": "agent_idle", "agentId": "a1" } }))]);
        assert_eq!((card(&told_so).state, card(&told_so).took), (SubState::Done, 15_000));
        apply(&mut v, &[ev("f3", "a1", 104, "assistant.turn_end", json!({}))]);
        assert_eq!((card(&v).state, card(&v).took), (SubState::Done, 14_000));
        assert_eq!(told(&v, "a1")[3..], ["? And the tests?", "> They pass."]);
    }

    #[test]
    fn a_reopened_session_reads_what_a_subagent_did_only_when_it_s_asked_for() {
        let history = [started(), worked(), answered()].concat();
        let mut v = view();
        v.replay(&history);
        v.settle();
        assert_eq!((card(&v).state, card(&v).tools, card(&v).took), (SubState::Done, 1, 10_000));
        assert!(v.subagent("a1").unwrap().thread().is_none());
        assert!(v.open_subagent("a1").is_ok() && v.read_subagent("a1") && !v.read_subagent("a1"));
        let its = || history.iter().filter(|e| e.agent_id.is_some()).cloned().collect::<Vec<_>>();
        // The first try fails, and says so; asking again reads it again.
        v.subagent_read("a1", Err("the runtime is busy".into()));
        assert_eq!(told(&v, "a1"), ["! Couldn't read what it did before: the runtime is busy"]);
        assert!(!v.read_subagent("a1"));
        v.open_subagent("a1").unwrap();
        assert!(v.read_subagent("a1"));
        v.subagent_read("a1", Ok(its()));
        assert_eq!(told(&v, "a1"), ["? Look for bugs.", "- edit app.ts", "> No bugs."]);
        let Some(Item::Tool(step)) = v.subagent("a1").unwrap().thread().unwrap().items.get(1) else { panic!() };
        assert_eq!(step.elapsed, Some(4.0));
        assert!(matches!(v.subagent("a1").unwrap().thread().unwrap().items[0], Item::User { took: Some(10_000), tokens: 1050, .. }));
        assert!(v.open_subagent("gone").is_err());
    }

    #[test]
    fn what_happens_while_it_s_read_is_added_once() {
        let history = [started(), worked(), answered()].concat();
        let mut v = view();
        v.replay(&history);
        v.settle();
        // It's asked something more: what it did before is read, and this comes after it.
        let delta = |id: &str, text: &str| {
            let mut e = ev(id, "a1", 103, "assistant.message_delta", json!({ "messageId": "m3", "deltaContent": text }));
            e.ephemeral = Some(true);
            e
        };
        let more = [
            ev("f1", "a1", 100, "user.message", json!({ "content": "And the tests?" })),
            delta("d1", "They "),
            delta("d2", "pass."),
            ev("f2", "a1", 104, "assistant.message", json!({ "messageId": "m3", "content": "They pass.", "toolRequests": [] })),
        ];
        let fx = apply(&mut v, &more[..3]);
        assert_eq!(fx.iter().filter(|e| matches!(e, Effect::ReadSubagent(id) if id == "a1")).count(), 1);
        assert_eq!(card(&v).state, SubState::Running);
        // By the time it's read, the history has the whole answer.
        let read: Vec<_> = history.iter().filter(|e| e.agent_id.is_some()).chain([&more[0], &more[3]]).cloned().collect();
        v.subagent_read("a1", Ok(read));
        assert_eq!(told(&v, "a1")[3..], ["? And the tests?", "> They pass."]);
        apply(&mut v, &more[3..]);
        assert_eq!(told(&v, "a1").len(), 5);
    }

    #[test]
    fn a_subagent_s_own_subagents_are_in_its_conversation() {
        let nested = [
            ev("x2s", "a1", 6, "tool.execution_start", json!({ "toolCallId": "c2", "toolName": "task", "arguments": { "name": "helper", "description": "Find callers" } })),
            ev("a2s", "a2", 6, "subagent.started", json!({ "toolCallId": "c2", "agentName": "explore", "agentDisplayName": "helper", "agentDescription": "Find callers", "parentId": "a1" })),
            ev("a2u", "a2", 6, "user.message", json!({ "content": "Who calls it?" })),
            ev("a2z", "a2", 8, "subagent.completed", json!({ "toolCallId": "c2" })),
            ev("x3s", "a1", 9, "tool.execution_start", json!({ "toolCallId": "c3", "toolName": "read_agent", "arguments": { "agent_id": "a2" } })),
        ];
        let mut v = view();
        apply(&mut v, &started());
        apply(&mut v, &nested[..3]);
        assert_eq!(told(&v, "a1"), ["? Look for bugs.", "* helper running"]);
        apply(&mut v, &nested[3..]);
        // It's named where its id is all there was.
        assert_eq!(told(&v, "a1"), ["? Look for bugs.", "* helper done", "- read_agent helper"]);
        assert_eq!(v.items.len(), 2);
        // The same read from the history.
        let history = [started(), nested.to_vec()].concat();
        let mut later = view();
        later.replay(&history);
        later.settle();
        assert_eq!(later.subagents.iter().map(|x| (x.card.name.as_str(), x.card.parent.as_deref())).collect::<Vec<_>>(), [("reviewer", None), ("helper", Some("a1"))]);
        assert!(later.read_subagent("a1"));
        later.subagent_read("a1", Ok(history.iter().filter(|e| e.agent_id.as_deref() == Some("a1")).cloned().collect()));
        assert_eq!(told(&later, "a1"), ["? Look for bugs.", "* helper done", "- read_agent helper"]);
    }

    #[test]
    fn a_stopped_subagent_says_so_and_so_does_its_last_step() {
        let mut v = view();
        apply(&mut v, &started());
        apply(&mut v, &worked());
        // The session can be idle before the runtime reports it.
        apply(&mut v, &[ev("i", "", 7, "session.idle", json!({})), ev("a1z", "a1", 7, "subagent.completed", json!({ "toolCallId": "c1", "cancelled": true }))]);
        assert_eq!((card(&v).state, card(&v).took, card(&v).step.clone()), (SubState::Stopped, 3_000, None));
        let mut failed = view();
        apply(&mut failed, &started());
        apply(&mut failed, &worked());
        apply(&mut failed, &[ev("a1z", "a1", 7, "subagent.failed", json!({ "toolCallId": "c1", "error": "Rate limited" }))]);
        assert_eq!((card(&failed).state, card(&failed).error.as_deref()), (SubState::Failed, Some("Rate limited")));
        let did = &failed.subagent("a1").unwrap().thread().unwrap().items;
        assert!(matches!(&did[0], Item::User { took: Some(5_000), .. }));
        assert!(matches!(&did[1], Item::Tool(c) if c.state == ToolState::Failed && c.error.is_some()));
    }

    #[test]
    fn a_request_says_which_subagent_is_asking() {
        let ask = |v: &mut AgentView, agent: Option<String>| {
            let raw = json!({ "promptRequest": { "kind": "write", "toolCallId": "x1" } });
            v.push(Item::Permission(PermissionPrompt { request_id: "r".into(), raw, agent, reply: Some(tokio::sync::oneshot::channel().0), outcome: None, feedback: String::new(), about: None }));
            v.refresh_waiting();
        };
        let mut v = view();
        apply(&mut v, &started());
        apply(&mut v, &worked());
        assert_eq!(v.asker(Some("x1")).as_deref(), Some("a1"));
        assert_eq!((v.asker(Some("c9")), v.asker(None)), (None, None));
        let asker = v.asker(Some("x1"));
        ask(&mut v, asker);
        assert!(card(&v).asking);
        let Some(Item::Permission(p)) = v.items.last_mut() else { panic!() };
        p.reply.take();
        v.refresh_waiting();
        assert!(!card(&v).asking);
        // The request came first: the event about it says whose it is.
        let mut v = view();
        apply(&mut v, &started());
        ask(&mut v, None);
        apply(&mut v, &[ev("p", "a1", 6, "permission.requested", json!({ "requestId": "r", "permissionRequest": { "toolCallId": "x1" } }))]);
        assert!(card(&v).asking && matches!(v.items.last(), Some(Item::Permission(p)) if p.agent.as_deref() == Some("a1")));
    }

    #[test]
    fn rewinding_takes_back_the_subagents_started_since() {
        let mut v = view();
        apply(&mut v, &[started(), worked(), answered()].concat());
        apply(
            &mut v,
            &[
                ev("u2", "", 50, "user.message", json!({ "content": "Another" })),
                ev("t2", "", 51, "tool.execution_start", json!({ "toolCallId": "c5", "toolName": "task", "arguments": {} })),
                ev("a5s", "a5", 51, "subagent.started", json!({ "toolCallId": "c5", "agentName": "explore", "agentDisplayName": "Explore Agent" })),
                ev("a6s", "a6", 52, "subagent.started", json!({ "toolCallId": "c6", "agentName": "explore", "parentId": "a5" })),
                ev("a6t", "a6", 53, "tool.execution_start", json!({ "toolCallId": "x6", "toolName": "create", "arguments": { "path": "b.ts" } })),
            ],
        );
        assert_eq!((v.subagents.len(), v.files.len()), (3, 2));
        v.truncate_at(2);
        assert_eq!(v.subagents.iter().map(|x| x.card.id.as_str()).collect::<Vec<_>>(), ["a1"]);
        assert_eq!(v.files, ["app.ts"]);
        // What it did may have been taken back too: it's read again.
        assert!(v.read_subagent("a1"));
        v.truncate_at(0);
        assert!(v.subagents.is_empty() && v.files.is_empty());
    }

    #[test]
    fn reading_the_session_again_keeps_the_conversations_that_were_here() {
        let history = [started(), worked(), answered()].concat();
        let mut v = view();
        apply(&mut v, &history[..7]);
        let rev = v.subagent("a1").unwrap().rev;
        v.rebuild(&history);
        assert_eq!(told(&v, "a1"), ["? Look for bugs.", "- edit app.ts", "> No bugs."]);
        assert_eq!((card(&v).state, v.subagents.len(), v.items.len()), (SubState::Done, 1, 2));
        assert!(v.subagent("a1").unwrap().rev > rev);
        // Clearing the transcript forgets the cards in it, not the subagents.
        v.clear_transcript();
        assert_eq!((v.items.len(), v.subagents.len()), (0, 1));
        apply(&mut v, &[ev("f1", "a1", 100, "user.message", json!({ "content": "More?" }))]);
        assert!(v.items.is_empty() && v.subagents_running() == 1);
    }

    #[test]
    fn a_finished_conversation_is_let_go_of_after_a_while_unless_it_s_shown() {
        let mut v = view();
        apply(&mut v, &[started(), worked()].concat());
        let end = 1_798_000_012_000;
        let here = |v: &AgentView| v.subagent("a1").unwrap().thread().is_some();
        v.let_go_of_subagents(end + 600_000, |_| false);
        assert!(here(&v), "it's still working");
        apply(&mut v, &answered());
        v.let_go_of_subagents(end + 5_000, |_| false);
        v.let_go_of_subagents(end + 600_000, |id| id == "a1");
        assert!(here(&v));
        v.let_go_of_subagents(end + 600_000, |_| false);
        assert!(!here(&v) && v.read_subagent("a1"));
    }

    #[test]
    fn older_sessions_without_agent_ids_have_them_by_the_call_that_started_them() {
        let history = [
            ev("u1", "", 0, "user.message", json!({ "content": "Explore" })),
            ev("t1", "", 1, "tool.execution_start", json!({ "toolCallId": "c1", "toolName": "task", "arguments": { "agent_type": "explore", "description": "Map the code", "prompt": "Where is it?" } })),
            ev("s1", "", 1, "subagent.started", json!({ "toolCallId": "c1", "agentName": "explore", "agentDisplayName": "Explore Agent", "agentDescription": "Fast agent for exploring codebases" })),
            ev("x1", "", 2, "tool.execution_start", json!({ "toolCallId": "x1", "toolName": "grep", "arguments": { "pattern": "main" }, "parentToolCallId": "c1" })),
            ev("m1", "", 3, "assistant.message", json!({ "messageId": "m1", "content": "In main.rs.", "parentToolCallId": "c1" })),
            ev("z1", "", 4, "subagent.completed", json!({ "toolCallId": "c1", "agentName": "explore" })),
        ];
        let mut v = view();
        v.replay(&history);
        v.settle();
        assert_eq!(v.items.len(), 2);
        assert_eq!((card(&v).id.as_str(), card(&v).description.as_str(), card(&v).state, card(&v).tools), ("c1", "Map the code", SubState::Done, 1));
        assert!(v.read_subagent("c1"));
        v.subagent_read("c1", Ok(history[3..5].to_vec()));
        assert_eq!(told(&v, "c1"), ["? Where is it?", "- grep main", "> In main.rs."]);
    }

    #[test]
    fn the_session_waits_for_its_subagents_when_its_own_turn_is_over() {
        let mut v = view();
        apply(&mut v, &started());
        let idle = |id: &str| {
            let mut e = ev(id, "", 3, "assistant.idle", json!({}));
            e.ephemeral = Some(true);
            e
        };
        apply(&mut v, &[idle("i1")]);
        assert_eq!(v.status, Status::Delegating);
        // One of them asks you something: once you've answered, it's waiting for them again.
        v.status = Status::Waiting("approval".into());
        v.refresh_waiting();
        assert_eq!(v.status, Status::Delegating);
        // It reads a message at once: it isn't kept waiting under the conversation.
        v.echo_user("Anything yet?");
        assert_eq!(v.queued().count(), 0);
        apply(&mut v, &[ev("u2", "", 4, "user.message", json!({ "content": "Anything yet?" })), ev("r1", "", 5, "tool.execution_start", json!({ "toolCallId": "r1", "toolName": "read_agent", "arguments": { "agent_id": "a1", "wait": true } }))]);
        // While it waits for one mid-turn, a message does wait for its next step.
        assert_eq!(v.status, Status::Delegating);
        v.echo_user("Hurry");
        assert_eq!(v.queued().count(), 1);
        apply(&mut v, &[ev("r2", "", 6, "tool.execution_complete", json!({ "toolCallId": "r1", "success": true }))]);
        assert_eq!(v.status, Status::Thinking);
        // With none working, the end of its turn is the session's.
        apply(&mut v, &answered());
        apply(&mut v, &[idle("i2")]);
        assert_eq!(v.status, Status::Thinking);
    }
}
