//! What the performance HUD shows about the core: how often it updates the window, how much it
//! sends, and how long it holds its lock (while it does, the UI's actions wait).

use std::io;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::{Duration, Instant};

use serde::Serialize;

/// The longest the core's lock was held (µs) since the HUD last read it.
static LOCK_MAX_US: AtomicU64 = AtomicU64::new(0);

/// Note how long the core's lock has been held, since `since`.
pub fn held(since: Instant) {
    LOCK_MAX_US.fetch_max(since.elapsed().as_micros() as u64, Relaxed);
}

/// Counts what's written, to size a value without keeping it.
struct Count(usize);

impl io::Write for Count {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0 += buf.len();
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// How many bytes `value` takes as JSON.
pub fn json_size<T: Serialize>(value: &T) -> usize {
    let mut count = Count(0);
    let _ = serde_json::to_writer(&mut count, value);
    count.0
}

/// The core's updates to the window since the HUD last read them.
pub struct Meter {
    since: Instant,
    updates: u32,
    bytes: u64,
    flush_max: Duration,
}

/// One reading of the [`Meter`].
pub struct Reading {
    pub window: Duration,
    pub updates: u32,
    pub bytes: u64,
    pub flush_max: Duration,
    pub lock_max: Duration,
}

impl Default for Meter {
    fn default() -> Self {
        Self { since: Instant::now(), updates: 0, bytes: 0, flush_max: Duration::ZERO }
    }
}

impl Meter {
    /// An update of `bytes` went to the window; making it took `took`.
    pub fn flushed(&mut self, bytes: usize, took: Duration) {
        self.updates += 1;
        self.bytes += bytes as u64;
        self.flush_max = self.flush_max.max(took);
    }

    /// What happened since the last reading, starting over.
    pub fn take(&mut self) -> Reading {
        let reading = Reading {
            window: self.since.elapsed(),
            updates: self.updates,
            bytes: self.bytes,
            flush_max: self.flush_max,
            lock_max: Duration::from_micros(LOCK_MAX_US.swap(0, Relaxed)),
        };
        *self = Self::default();
        reading
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{AgentView, Mode};
    use crate::engine::dto::SentItems;
    use github_copilot_sdk::SessionEvent;
    use serde_json::{Value, json};

    fn ev(id: usize, ty: &str, data: Value) -> SessionEvent {
        serde_json::from_value(json!({ "id": id.to_string(), "timestamp": "2026-12-11T00:00:00Z", "type": ty, "data": data })).unwrap()
    }

    #[test]
    fn a_reading_counts_updates_and_starts_over() {
        let mut m = Meter::default();
        m.flushed(100, Duration::from_millis(2));
        m.flushed(50, Duration::from_millis(5));
        held(Instant::now() - Duration::from_millis(30));
        let r = m.take();
        assert_eq!((r.updates, r.bytes, r.flush_max), (2, 150, Duration::from_millis(5)));
        assert!(r.lock_max >= Duration::from_millis(30));
        let r = m.take();
        assert_eq!((r.updates, r.bytes), (0, 0));
        assert_eq!(json_size(&serde_json::json!({ "a": [1, 2] })), r#"{"a":[1,2]}"#.len());
    }

    /// Resuming a real session: `cargo test --release perf_ -- --ignored --nocapture`, with
    /// `GRAYSENSE_PERF_EVENTS` naming a session's `events.jsonl`.
    #[test]
    #[ignore]
    fn perf_resuming_a_real_session() {
        let Ok(path) = std::env::var("GRAYSENSE_PERF_EVENTS") else {
            eprintln!("set GRAYSENSE_PERF_EVENTS to a session's events.jsonl");
            return;
        };
        let t = Instant::now();
        let text = std::fs::read_to_string(&path).unwrap();
        let events: Vec<SessionEvent> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
        let read = t.elapsed();
        let t = Instant::now();
        let mut v = AgentView::new(1, std::env::temp_dir(), Mode::Interactive);
        v.replay(&events);
        v.settle();
        let replay = t.elapsed();
        let t = Instant::now();
        let first = SentItems::default().patch(1, &v.items, true).unwrap();
        let made = t.elapsed();
        let t = Instant::now();
        let bytes = json_size(&first);
        let sized = t.elapsed();
        eprintln!(
            "PERF resume: {} MB, {} events read in {read:?}; replayed into {} items in {replay:?} (the core's lock is held this long); the transcript's first update is {} KB, made in {made:?} and serialized in {sized:?}",
            text.len() / 1_048_576,
            events.len(),
            v.items.len(),
            bytes / 1024,
        );
        // Opening each of its subagents: reading what it did, and sending it in pieces.
        let mut slowest = (Duration::ZERO, String::new());
        for (id, name) in v.subagents.iter().map(|x| (x.card.id.clone(), x.card.name.clone())).collect::<Vec<_>>() {
            let its: Vec<SessionEvent> = events.iter().filter(|e| e.agent_id.as_deref() == Some(id.as_str())).cloned().collect();
            assert!(v.read_subagent(&id));
            let t = Instant::now();
            v.subagent_read(&id, Ok(its));
            let built = t.elapsed();
            let thread = v.subagent(&id).unwrap().thread().unwrap();
            let mut sent = SentItems::default();
            sent.show_from(0);
            let (mut pieces, mut total, mut longest) = (0, 0, Duration::ZERO);
            loop {
                let t = Instant::now();
                let Some(p) = sent.patch_up_to(1, &thread.items, false, 384 * 1024) else { break };
                total += json_size(&p);
                longest = longest.max(t.elapsed());
                pieces += 1;
                if !p.more {
                    break;
                }
            }
            if built + longest > slowest.0 {
                slowest = (built + longest, format!("{name}: {} items built in {built:?}, {} KB sent in {pieces} pieces (the longest took {longest:?})", thread.items.len(), total / 1024));
            }
        }
        eprintln!("PERF {} subagents; the slowest to open is {}", v.subagents.len(), slowest.1);
        let states = v.subagents.iter().fold(std::collections::BTreeMap::<&str, usize>::new(), |mut n, x| {
            *n.entry(x.card.state.label()).or_default() += 1;
            n
        });
        eprintln!("PERF subagents by state: {states:?}; {} files changed, {} KB of paths", v.files.len(), json_size(&v.files) / 1024);
    }

    /// A long answer and a noisy command streaming into a conversation of 300 items: what the core
    /// sends the window and how long making it takes. `cargo test --release perf_ -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn perf_streaming_an_answer_and_a_noisy_command() {
        let mut v = AgentView::new(1, std::env::temp_dir(), Mode::Interactive);
        let mut id = 0;
        let mut next = || {
            id += 1;
            id
        };
        for turn in 0..150 {
            v.apply(&ev(next(), "user.message", json!({ "content": format!("Question {turn}: what does this do?") })));
            v.apply(&ev(next(), "assistant.message", json!({ "messageId": format!("m{turn}"), "content": "An answer of a few lines. ".repeat(40) })));
        }
        let mut sent = SentItems::default();
        sent.patch(1, &v.items, true);
        #[derive(Default)]
        struct Tally {
            bytes: usize,
            updates: u32,
            took: Duration,
        }
        let flush = |v: &AgentView, sent: &mut SentItems, tally: &mut Tally| {
            let t = Instant::now();
            if let Some(p) = sent.patch(1, &v.items, false) {
                tally.bytes += json_size(&p);
                tally.updates += 1;
            }
            tally.took += t.elapsed();
        };
        // A 20 KB answer, 60 characters at a time, flushed every 3 deltas (a flush every 40 ms).
        let mut answer = Tally::default();
        v.apply(&ev(next(), "user.message", json!({ "content": "Explain the build" })));
        let chunk = "The build runs in three stages, and each one caches. ";
        for n in 0..(20_000 / chunk.len()) {
            v.apply(&ev(next(), "assistant.message_delta", json!({ "messageId": "live", "deltaContent": chunk })));
            if n % 3 == 2 {
                flush(&v, &mut sent, &mut answer);
            }
        }
        // A command printing 200 KB, 1 KB at a time, flushed every 2 chunks.
        let mut command = Tally::default();
        v.apply(&ev(next(), "tool.execution_start", json!({ "toolCallId": "t1", "toolName": "powershell", "arguments": { "command": "npm run build" } })));
        let line = format!("{}\n", "x".repeat(1023));
        for n in 0..200 {
            v.apply(&ev(next(), "tool.shell_output", json!({ "toolCallId": "t1", "output": line })));
            if n % 2 == 1 {
                flush(&v, &mut sent, &mut command);
            }
        }
        eprintln!(
            "PERF streaming: a 20 KB answer sent {} KB in {} updates ({:?}); a 200 KB command output sent {} KB in {} updates ({:?})",
            answer.bytes / 1024,
            answer.updates,
            answer.took,
            command.bytes / 1024,
            command.updates,
            command.took,
        );
    }
}
