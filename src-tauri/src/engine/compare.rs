//! Comparing models: one message sent to several at once. Each model gets a copy of the session (a
//! fork of its conversation, or a new session when it has none yet), optionally in a worktree of
//! its own, and the window shows the copies side by side until one is kept. The session compared
//! from stays as it was, and the one kept takes its place.

use std::sync::atomic::Ordering;

use serde_json::json;

use super::{Bay, BayKind, Core};
use crate::agent::backend::{Cmd, CompareJob};
use crate::agent::{AgentView, BayId, Level, Mode, Status};
use crate::sessions;
use crate::settings::short_path;
use crate::worktree;

/// Most models a message goes to at once.
const MOST: usize = 4;

/// The models to compare, each once: two to four.
fn chosen(models: Vec<String>) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for m in models {
        let m = m.trim();
        if !m.is_empty() && !out.iter().any(|o| o == m) {
            out.push(m.to_owned());
        }
    }
    match out.len() {
        0 | 1 => Err("Pick at least two models to compare.".into()),
        n if n > MOST => Err(format!("Pick up to {MOST} models to compare at once.")),
        _ => Ok(out),
    }
}

/// The tabs once `keep` is kept: `closing` close, and `keep` takes the place of the session it was
/// compared from (`replaces`) when that closes too.
fn kept_order(order: &[BayId], keep: BayId, replaces: Option<BayId>, closing: &[BayId]) -> Vec<BayId> {
    order
        .iter()
        .filter_map(|&b| match b {
            b if Some(b) == replaces => Some(keep),
            b if b == keep && replaces.is_some() => None,
            b if closing.contains(&b) => None,
            b => Some(b),
        })
        .collect()
}

impl Core {
    /// The sessions in the comparison made from `group`.
    fn compared(&self, group: BayId) -> Vec<BayId> {
        self.bays.iter().filter(|b| matches!(&b.kind, BayKind::Agent(v) if v.compare == Some(group))).map(|b| b.id).collect()
    }

    fn model_name(&self, id: &str) -> String {
        self.models.iter().find(|m| m.id == id).map_or_else(|| id.to_owned(), |m| m.name.clone())
    }

    /// Send `text` (with the files attached in `bay`) to each of `models`, each in a copy of the
    /// session in `bay`, in worktrees of their own with `worktrees`.
    pub(super) fn compare(&mut self, bay: BayId, text: String, models: Vec<String>, worktrees: bool) -> Result<(), String> {
        let models = chosen(models)?;
        let text = text.trim_end().to_owned();
        if text.trim().is_empty() {
            return Err("Write a message first.".into());
        }
        let v = self.agent(bay).ok_or("That agent is closed.")?;
        if v.status.is_busy() {
            return Err("Wait for the agent to finish, then compare.".into());
        }
        if let Some(busy) = v.worktree_busy {
            return Err(format!("{busy} Compare when it's done."));
        }
        if v.rewind.as_ref().is_some_and(|r| r.running) {
            return Err("Wait for the conversation to finish rewinding.".into());
        }
        let history = v.has_history && !v.deferred && v.session_id.is_some();
        let from = v.cwd.clone();
        if worktrees && (v.deferred || !worktree::in_repo(&from)) {
            return Err(format!("{} isn't in a Git repository, so the copies can't have worktrees of their own.", short_path(&from)));
        }
        // With nothing to name it yet (it was cleared, or undone to its start), the message does.
        let title = if v.name.is_none() && v.title.is_none() { sessions::short_title(&text) } else { v.display_title() };
        let n = models.len();
        // The message's files go with it, to every copy.
        let files = self.agent_mut(bay).map(|v| std::mem::take(&mut v.attachments)).unwrap_or_default();
        // So does the mission it starts: the one that's kept has it (see `compare_keep`).
        let mission = self.agent(bay).and_then(|v| v.mission_due);
        for model in models {
            let job = CompareJob { group: bay, model, text: text.clone(), files: files.clone() };
            if history {
                let mut fork = self.fork_job(bay, None)?;
                fork.name = title.clone();
                let hint = format!("{title} {}", self.model_name(&job.model));
                fork.compare = Some(job);
                if worktrees {
                    self.fork_job_into_worktree(fork, from.clone(), hint);
                } else {
                    self.backend.send(Cmd::Fork { job: fork });
                }
            } else {
                self.compare_new(bay, job, worktrees)?;
            }
        }
        if let Some(v) = self.agent_mut(bay).filter(|_| mission.is_some()) {
            v.mission_due = None;
        }
        self.toast(Level::Info, if worktrees { format!("Sending to {n} models, each in a worktree of its own…") } else { format!("Sending to {n} models…") });
        Ok(())
    }

    /// A new session for one model of a comparison from `source`, which has no conversation yet:
    /// in the same folder, or started by the message in a worktree of its own or (when `source`
    /// hasn't started either) a session folder of its own.
    fn compare_new(&mut self, source: BayId, job: CompareJob, worktrees: bool) -> Result<(), String> {
        let v = self.agent(source).ok_or("That agent is closed.")?;
        let (from, deferred, incognito, mode, mission) = (v.cwd.clone(), v.deferred, v.incognito, v.mode, v.mission_due);
        let auto = v.auto_approve.load(Ordering::Relaxed);
        let effort = self.effort_for(Some(&job.model), v.effort.clone());
        let tier = self.tier_for(Some(&job.model), v.context_tier.clone());
        let CompareJob { group, model, text, files } = job;
        let setup = move |n: &mut AgentView| {
            n.model = Some(model);
            n.effort = effort;
            n.context_tier = tier;
            n.mode = mode;
            n.auto_approve.store(auto, Ordering::Relaxed);
            n.compare = Some(group);
            n.mission_due = mission;
        };
        let bay = if worktrees || deferred {
            let id = self.alloc_bay();
            let mut n = AgentView::new(id, from.clone(), Mode::Interactive);
            n.project = self.project_for(&from);
            n.deferred = true;
            n.status = Status::Idle;
            n.incognito = incognito;
            if worktrees {
                n.worktree = None;
                n.worktree_from = Some(from);
            }
            setup(&mut n);
            self.push_bay(Bay { id, kind: BayKind::Agent(Box::new(n)) });
            id
        } else {
            self.open_agent(from, None, None, None, incognito, setup)
        };
        if let Some(n) = self.agent_mut(bay) {
            n.attachments = files;
        }
        self.send(bay, text, false)
    }

    /// Keep `bay`, one of a comparison: the others close (a worktree goes with one only if nothing
    /// was done in it), and so does the session they were compared from unless it's working;
    /// `bay` takes its place.
    pub(super) fn compare_keep(&mut self, bay: BayId) -> Result<(), String> {
        let group = self.agent(bay).and_then(|v| v.compare).ok_or("This session isn't being compared anymore.")?;
        let mut closing: Vec<BayId> = self.compared(group).into_iter().filter(|&b| b != bay).collect();
        let replaces = Some(group).filter(|&s| s != bay && self.agent(s).is_some_and(|v| v.compare.is_none() && !v.status.is_busy()));
        closing.extend(replaces);
        let order = kept_order(&self.bays.iter().map(|b| b.id).collect::<Vec<_>>(), bay, replaces, &closing);
        for b in closing {
            self.close_with_worktree(b, None);
        }
        self.bays.sort_by_key(|b| order.iter().position(|&id| id == b.id).unwrap_or(usize::MAX));
        let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
        v.compare = None;
        let branch = v.worktree.as_ref().map(|w| w.branch.clone());
        let (mission, session, finished) = (v.mission, v.session_id.clone(), v.status == Status::Idle);
        if let Some(id) = mission {
            self.missions.hand_over(id, bay, session, finished);
        }
        self.dirty.sessions = true;
        self.focus(bay);
        if let Some(branch) = branch {
            self.toast_with(Level::Ok, format!("Kept it. Its work is on the branch {branch}."), Some(("Merge or open a pull request…".into(), json!({ "type": "worktreeDialog", "bay": bay }))));
        }
        Ok(())
    }

    /// Stop comparing: the sessions in `bay`'s comparison stay open, each a tab of its own.
    pub(super) fn compare_end(&mut self, bay: BayId) -> Result<(), String> {
        let group = self.agent(bay).and_then(|v| v.compare).ok_or("This session isn't being compared anymore.")?;
        for b in self.compared(group) {
            if let Some(v) = self.agent_mut(b) {
                v.compare = None;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_comparison_takes_two_to_four_models_each_once() {
        let m = |list: &[&str]| chosen(list.iter().map(|s| s.to_string()).collect());
        assert_eq!(m(&["gpt-5", " claude-sonnet-4.5 ", "gpt-5", ""]), Ok(vec!["gpt-5".to_owned(), "claude-sonnet-4.5".to_owned()]));
        assert!(m(&["gpt-5", "gpt-5"]).is_err());
        assert!(m(&["a", "b", "c", "d", "e"]).is_err());
    }

    #[test]
    fn the_one_kept_takes_the_place_of_the_session_it_was_compared_from() {
        // Tabs: 1 (compared from), 2 (another), 3–5 (the copies); 4 is kept.
        assert_eq!(kept_order(&[1, 2, 3, 4, 5], 4, Some(1), &[3, 5, 1]), [4, 2]);
        // The session compared from is working: it stays, and so does the kept one's place.
        assert_eq!(kept_order(&[1, 2, 3, 4, 5], 4, None, &[3, 5]), [1, 2, 4]);
    }
}
