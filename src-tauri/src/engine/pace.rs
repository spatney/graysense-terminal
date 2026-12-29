//! Keeping to the window's pace. The window says when it has painted an update; until then the next
//! one waits, gathering what changes meanwhile. Sent regardless, updates pile up in a window that
//! takes longer over each than the time between them: it falls further behind for as long as agents
//! work, and clicks and keys wait behind all of them.

use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// How long an update the window says nothing about holds up the next one (its page reloaded, say).
const PATIENCE: Duration = Duration::from_secs(2);
/// The longest the window is left alone after an update, however long it took over it.
const MAX_REST: Duration = Duration::from_secs(1);
/// How often to look whether the window is done while it isn't.
const LOOK: Duration = Duration::from_millis(10);
/// Not painting an update for this long is worth a line in the log.
const STALLED: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Pace(Mutex<State>);

#[derive(Default)]
struct State {
    /// The last update sent, and when.
    sent: u64,
    sent_at: Option<Instant>,
    /// When the window got to the oldest update it hasn't painted; None when it has painted them all.
    working_since: Option<Instant>,
    /// It's left alone until then, for clicks and keys.
    rest_until: Option<Instant>,
    /// The longest it took over an update since [`Pace::take_longest`].
    longest: Duration,
    /// The log has been told of the stall that's going on.
    told: bool,
}

impl Pace {
    /// Update `seq` is on its way to the window.
    pub fn sent(&self, seq: u64) {
        self.sent_at(seq, Instant::now());
    }

    /// The window has painted update `seq`, and with it those before.
    pub fn painted(&self, seq: u64) {
        self.painted_at(seq, Instant::now());
    }

    /// The window starts over with the state as of update `seq`: it won't say anything about earlier ones.
    pub fn restart(&self, seq: u64) {
        *self.0.lock() = State::default();
        self.sent(seq);
    }

    /// How long until the next update can go, as far as can be told now (zero: it can).
    pub fn wait(&self) -> Duration {
        self.wait_at(Instant::now())
    }

    /// The longest the window took over an update since this was last asked.
    pub fn take_longest(&self) -> Duration {
        std::mem::take(&mut self.0.lock().longest)
    }

    /// How long the window has painted nothing, once for each time it takes too long.
    pub fn take_stall(&self) -> Option<Duration> {
        self.take_stall_at(Instant::now())
    }

    fn sent_at(&self, seq: u64, now: Instant) {
        let mut s = self.0.lock();
        s.sent = seq;
        s.sent_at = Some(now);
        s.working_since.get_or_insert(now);
    }

    fn painted_at(&self, seq: u64, now: Instant) {
        let mut s = self.0.lock();
        let Some(since) = s.working_since else { return };
        let took = now.saturating_duration_since(since);
        s.longest = s.longest.max(took);
        s.told = false;
        // As long again for everything else it has to do, so it's never busy with updates alone.
        s.rest_until = Some(now + took.min(MAX_REST));
        // Anything sent since, it only gets to now.
        s.working_since = (seq < s.sent).then_some(now);
    }

    fn wait_at(&self, now: Instant) -> Duration {
        let s = self.0.lock();
        match s.sent_at.filter(|_| s.working_since.is_some()) {
            Some(sent) => PATIENCE.saturating_sub(now.saturating_duration_since(sent)).min(LOOK),
            None => s.rest_until.map_or(Duration::ZERO, |t| t.saturating_duration_since(now)),
        }
    }

    fn take_stall_at(&self, now: Instant) -> Option<Duration> {
        let mut s = self.0.lock();
        let stalled = now.saturating_duration_since(s.working_since?);
        if stalled < STALLED || std::mem::replace(&mut s.told, true) {
            return None;
        }
        Some(stalled)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn the_next_update_waits_until_the_window_has_painted_the_last() {
        let (pace, t) = (Pace::default(), Instant::now());
        assert_eq!(pace.wait_at(t), Duration::ZERO);
        pace.sent_at(1, t);
        assert!(pace.wait_at(t + 300 * MS) > Duration::ZERO);
        pace.painted_at(1, t + 300 * MS);
        // It gets as long again for clicks and keys.
        assert_eq!(pace.wait_at(t + 300 * MS), 300 * MS);
        assert_eq!(pace.wait_at(t + 600 * MS), Duration::ZERO);
        assert_eq!((pace.take_longest(), pace.take_longest()), (300 * MS, Duration::ZERO));
    }

    #[test]
    fn a_quick_window_is_not_held_back() {
        let (pace, t) = (Pace::default(), Instant::now());
        pace.sent_at(1, t);
        pace.painted_at(1, t + 12 * MS);
        assert_eq!(pace.wait_at(t + 40 * MS), Duration::ZERO);
    }

    #[test]
    fn an_action_s_update_sent_meanwhile_is_waited_for_too() {
        let (pace, t) = (Pace::default(), Instant::now());
        pace.sent_at(1, t);
        pace.sent_at(2, t + 50 * MS);
        pace.painted_at(1, t + 100 * MS);
        assert!(pace.wait_at(t + 1000 * MS) > Duration::ZERO);
        pace.painted_at(2, t + 130 * MS);
        // It got to the second once it was done with the first.
        assert_eq!(pace.wait_at(t + 130 * MS), 30 * MS);
    }

    #[test]
    fn a_window_that_says_nothing_does_not_stop_updates_for_good() {
        let (pace, t) = (Pace::default(), Instant::now());
        pace.sent_at(1, t);
        assert_eq!(pace.wait_at(t + PATIENCE), Duration::ZERO);
        // One more goes out then, not all that come after.
        pace.sent_at(2, t + PATIENCE);
        assert!(pace.wait_at(t + PATIENCE + 40 * MS) > Duration::ZERO);
        // Even a window that took minutes is only left alone for so long.
        pace.painted_at(2, t + 90_000 * MS);
        assert_eq!(pace.wait_at(t + 90_000 * MS), MAX_REST);
    }

    #[test]
    fn a_stall_is_told_once() {
        let (pace, t) = (Pace::default(), Instant::now());
        pace.sent_at(1, t);
        assert_eq!(pace.take_stall_at(t + 1000 * MS), None);
        assert_eq!(pace.take_stall_at(t + STALLED), Some(STALLED));
        assert_eq!(pace.take_stall_at(t + STALLED * 2), None);
        pace.painted_at(1, t + STALLED * 2);
        assert_eq!(pace.take_stall_at(t + STALLED * 3), None);
        pace.sent_at(2, t + STALLED * 3);
        assert_eq!(pace.take_stall_at(t + STALLED * 4), Some(STALLED));
    }
}
