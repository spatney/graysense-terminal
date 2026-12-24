//! Forking a conversation: copying a session (all of it, or up to one of its messages) into a new
//! one that goes its own way. The copy works in the same folder (files aren't copied), unless it's
//! forked into a worktree of its own (see `worktrees.rs`).

use std::sync::atomic::Ordering;

use super::Core;
use super::actions::Action;
use crate::agent::backend::{Cmd, ForkJob};
use crate::agent::{BayId, Level};
use crate::sessions;

/// The copy's name.
fn fork_name(title: &str) -> String {
    format!("{}{}", sessions::FORK_OF, title.trim()).chars().take(100).collect()
}

impl Core {
    /// What forking the session in `bay` copies: up to the message at `index` (which goes in the
    /// new session's message box, to send or change), or all of it.
    pub(super) fn fork_job(&self, bay: BayId, index: Option<usize>) -> Result<ForkJob, String> {
        let v = self.agent(bay).ok_or("That agent is closed.")?;
        let session_id = v.session_id.clone().filter(|_| !v.deferred).ok_or("There's nothing to fork yet: send a message first.")?;
        let (before_event, text, files) = match index {
            Some(index) => {
                let (event_id, text, files) = v.rewind_point(index)?;
                (Some(event_id), Some(text), files)
            }
            // A turn half done would be copied half done.
            None if v.status.is_busy() => return Err("Wait for the agent to finish, or fork from one of your messages.".into()),
            None => (None, None, Vec::new()),
        };
        let name = fork_name(&v.display_title());
        Ok(ForkJob { bay, session_id, before_event, name, named: v.name.is_some(), text, files, cwd: None, compare: None })
    }

    /// Fork the session in `bay` into a new one (see [`Self::fork_job`]).
    pub(super) fn fork(&mut self, bay: BayId, index: Option<usize>) -> Result<(), String> {
        let job = self.fork_job(bay, index)?;
        self.backend.send(Cmd::Fork { job });
        Ok(())
    }

    /// The runtime copied the session: open the copy, set up like the original.
    pub(super) fn forked(&mut self, job: ForkJob, result: Result<String, String>) {
        let worktree = job.cwd.as_deref().and_then(crate::worktree::detect);
        let id = match result {
            Ok(id) => id,
            Err(e) => {
                // The worktree made for the copy has nothing to do now.
                if let Some(info) = worktree {
                    self.remove_worktree(info, true);
                }
                self.toast(Level::Error, format!("Couldn't fork the session: {e}"));
                return;
            }
        };
        let (name, title) = if job.named { (Some(job.name.clone()), None) } else { (None, Some(job.name.clone())) };
        let bay = match self.agent(job.bay) {
            // The original closed meanwhile: open the copy like any past session.
            None => {
                let meta = self.session_index.entry(&id);
                (meta.name, meta.auto_name) = (name, title);
                if let Some(cwd) = &job.cwd {
                    meta.folder = Some(cwd.display().to_string());
                    meta.copy_id = worktree.as_ref().map(|w| w.id.clone());
                }
                self.resume_session(id)
            }
            Some(v) => {
                let (cwd, incognito) = (job.cwd.clone().unwrap_or_else(|| v.cwd.clone()), v.incognito);
                let (mut model, mut effort, mut tier) = (v.model.clone(), v.effort.clone(), v.context_tier.clone());
                // A copy for comparing runs its own model.
                if let Some(c) = &job.compare {
                    effort = self.effort_for(Some(&c.model), effort);
                    tier = self.tier_for(Some(&c.model), tier);
                    model = Some(c.model.clone());
                }
                let compare = job.compare.as_ref().map(|c| c.group);
                let auto_approve = v.auto_approve.load(Ordering::Relaxed);
                let called = (name.clone(), title.clone());
                let bay = self.open_agent(cwd.clone(), None, Some(id.clone()), None, incognito, move |v| {
                    v.model = model;
                    v.effort = effort;
                    v.context_tier = tier;
                    v.auto_approve.store(auto_approve, Ordering::Relaxed);
                    (v.name, v.title) = called;
                    v.compare = compare;
                });
                let meta = self.session_index.entry(&id);
                (meta.name, meta.auto_name) = (name, title);
                meta.folder = Some(cwd.display().to_string());
                meta.copy_id = worktree.as_ref().map(|w| w.id.clone());
                bay
            }
        };
        // The runtime's copy is in the original's folder: it goes on in its own.
        if let Some(dir) = job.cwd.clone() {
            let project = self.project_for(&dir);
            self.backend.send(Cmd::SetCwd { bay, dir, project });
        }
        self.dirty.sessions = true;
        // A copy for comparing gets the message straight away.
        if let Some(c) = job.compare {
            // Opened like a past session (the original closed meanwhile): it still runs its model.
            if self.agent(bay).is_some_and(|v| v.compare.is_none()) {
                let _ = self.act(Action::SetModel { bay, model: c.model.clone(), effort: None, context: None });
            }
            if let Some(v) = self.agent_mut(bay) {
                v.compare = Some(c.group);
                v.attachments = c.files;
            }
            if let Err(e) = self.send(bay, c.text, false) {
                self.toast(Level::Error, e);
            }
            return;
        }
        if let Some(text) = job.text {
            self.give_back(bay, text, &job.files);
        }
        match worktree {
            Some(info) => self.toast(Level::Ok, format!("Continued in a separate copy on {}. Review changes before applying them to the original.", info.branch)),
            None => self.toast(Level::Ok, "Forked into a new session. It works in the same folder as the original, so file changes show up in both."),
        }
    }
}
