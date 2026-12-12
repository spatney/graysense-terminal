//! Sessions shown side by side (split view), kept as the bays in it, and how they're saved.

use crate::agent::BayId;

/// At most this many sessions show side by side.
pub const MAX_PANES: usize = 4;

/// Show `bay` beside the one in front (`focused`): the split it's in grows, or a split of the two
/// starts. When it's full, the pane opened earliest (other than the one in front) gives way.
pub fn open_beside(split: &mut Vec<BayId>, focused: Option<BayId>, bay: BayId) {
    let Some(front) = focused.filter(|&f| f != bay) else { return };
    if !split.contains(&front) {
        split.clear();
        split.push(front);
    }
    if split.contains(&bay) {
        return;
    }
    if split.len() >= MAX_PANES
        && let Some(i) = split.iter().position(|&b| b != front)
    {
        split.remove(i);
    }
    split.push(bay);
}

/// Take `bay` out of the split (its session stays open). A split of one is no split.
pub fn close_pane(split: &mut Vec<BayId>, bay: BayId) {
    split.retain(|&b| b != bay);
    if split.len() < 2 {
        split.clear();
    }
}

/// Where each of `ids` is in `order` (to save them), leaving out any that aren't there.
pub fn indexes(order: &[BayId], ids: &[BayId]) -> Vec<usize> {
    ids.iter().filter_map(|id| order.iter().position(|b| b == id)).collect()
}

/// The bays saved positions opened as (`opened[i]`: what saved bay `i` became, if it opened). A
/// split left with one pane is none.
pub fn reopened(saved: &[usize], opened: &[Option<BayId>]) -> Vec<BayId> {
    let mut split: Vec<BayId> = saved.iter().filter_map(|&i| opened.get(i).copied().flatten()).collect();
    split.dedup();
    if split.len() < 2 {
        split.clear();
    }
    split
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_split_grows_beside_the_session_in_front_and_ends_with_one_pane() {
        let mut split = Vec::new();
        open_beside(&mut split, Some(1), 2);
        assert_eq!(split, [1, 2]);
        // From a session outside it, a new split starts.
        open_beside(&mut split, Some(3), 4);
        assert_eq!(split, [3, 4]);
        open_beside(&mut split, Some(4), 5);
        open_beside(&mut split, Some(4), 6);
        assert_eq!(split, [3, 4, 5, 6]);
        // Full: the earliest pane that isn't in front gives way.
        open_beside(&mut split, Some(4), 7);
        assert_eq!(split, [4, 5, 6, 7]);
        // Itself, or one already there, changes nothing.
        open_beside(&mut split, Some(4), 4);
        open_beside(&mut split, Some(4), 5);
        assert_eq!(split, [4, 5, 6, 7]);
        close_pane(&mut split, 5);
        close_pane(&mut split, 6);
        assert_eq!(split, [4, 7]);
        close_pane(&mut split, 7);
        assert!(split.is_empty());
    }

    #[test]
    fn a_saved_split_comes_back_as_what_its_bays_opened_as() {
        assert_eq!(indexes(&[10, 11, 12], &[12, 10, 99]), [2, 0]);
        // Bay 1 didn't open (its folder is gone): the split keeps the others.
        assert_eq!(reopened(&[0, 2, 3], &[Some(20), None, Some(22), Some(23)]), [20, 22, 23]);
        // One pane left is no split.
        assert!(reopened(&[0, 1], &[Some(20), None]).is_empty());
    }
}
