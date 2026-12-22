//! Whether a process is doing anything: it used the processor, or something is connected to it. What only sits there can be put away.
use std::collections::HashMap;

/// What was last seen of each process, by its id and when it began, since ids are used again: its processor time, when, and since when it has done nothing.
#[derive(Default)]
pub struct Activity { seen: HashMap<(u32, u64), (u64, i64, i64)> }
/// Using more of one core than this, in hundredths, is doing something. Less is a program that only keeps itself going.
const BUSY: i64 = 1;

impl Activity {
    /// A look at a process: the processor time it has used in all, and how many connections it has open now.
    pub fn seen(&mut self, pid: u32, began: u64, cpu_ms: u64, conns: usize, now: i64) { self.look(pid, began, cpu_ms, conns, now, now) }
    /// The same, for a process seen for the first time, which counts as quiet since then unless it is in use now.
    pub fn look(&mut self, pid: u32, began: u64, cpu_ms: u64, conns: usize, now: i64, quiet_if_new: i64) {
        let was = self.seen.entry((pid, began)).or_insert((cpu_ms, now, quiet_if_new));
        let used = cpu_ms.saturating_sub(was.0) as i64;
        if conns > 0 || used * 100 > BUSY * (now - was.1).max(1) { was.2 = now }
        (was.0, was.1) = (cpu_ms, now);
    }
    /// Something was connected to it just now, seen between looks.
    pub fn busy(&mut self, pid: u32, now: i64) { for (k, v) in self.seen.iter_mut() { if k.0 == pid { v.2 = v.2.max(now) } } }
    /// Since when it has done nothing. None for one never seen.
    pub fn quiet_since(&self, pid: u32, began: u64) -> Option<i64> { self.seen.get(&(pid, began)).map(|s| s.2) }
    /// Forgets the processes that have ended, or whose id another one has now.
    pub fn forget_ended(&mut self) { self.seen.retain(|k, _| crate::base::win::started(k.0) == Some(k.1)) }
    /// Forgets the processes that are gone.
    pub fn forget_gone(&mut self, alive: &[(u32, u64)]) { self.seen.retain(|k, _| alive.contains(k)) }
}

#[cfg(test)]
mod tests {
    use super::*;
    const M: i64 = 60_000;
    #[test]
    fn a_process_is_quiet_since_it_last_used_cpu_or_had_a_connection() {
        let mut a = Activity::default();
        assert_eq!(a.quiet_since(1, 7), None);
        a.seen(1, 7, 100, 0, 0);
        a.seen(1, 7, 150, 0, M);
        assert_eq!(a.quiet_since(1, 7), Some(0), "50 ms in a minute is a program that only sits there");
        a.seen(1, 7, 2000, 0, 2 * M);
        assert_eq!(a.quiet_since(1, 7), Some(2 * M), "it used the processor");
        a.seen(1, 7, 2000, 1, 3 * M);
        a.seen(1, 7, 2000, 1, 4 * M);
        assert_eq!(a.quiet_since(1, 7), Some(4 * M), "something is connected: it is in use while that lasts");
        a.seen(1, 7, 2000, 0, 5 * M);
        assert_eq!(a.quiet_since(1, 7), Some(4 * M), "quiet from the last time it was in use");
        a.seen(1, 9, 10, 0, 6 * M);
        assert_eq!(a.quiet_since(1, 9), Some(6 * M), "an id used again is another process");
        a.forget_gone(&[(1, 9)]);
        assert_eq!(a.quiet_since(1, 7), None);
        assert_eq!(a.quiet_since(1, 9), Some(6 * M));
    }
    #[test]
    fn a_connection_seen_between_looks_counts() {
        let mut a = Activity::default();
        a.seen(4, 1, 10, 0, 0);
        a.busy(4, M / 2);
        a.seen(4, 1, 10, 0, M);
        assert_eq!(a.quiet_since(4, 1), Some(M / 2), "something connected half a minute in");
        a.busy(99, M);
        assert_eq!(a.quiet_since(99, 1), None, "only processes that are watched");
    }
    #[test]
    fn what_has_ended_is_forgotten() {
        let (me, began) = (std::process::id(), crate::base::win::started(std::process::id()).unwrap());
        let mut a = Activity::default();
        a.seen(me, began, 0, 0, 0);
        a.seen(me, began + 1, 0, 0, 0);
        a.forget_ended();
        assert!(a.quiet_since(me, began).is_some(), "it still runs");
        assert_eq!(a.quiet_since(me, began + 1), None, "one that had this id before");
    }
    #[test]
    fn a_process_first_seen_can_count_as_quiet_since_it_began() {
        let mut a = Activity::default();
        a.look(2, 5, 40, 0, 10 * M, 3 * M);
        assert_eq!(a.quiet_since(2, 5), Some(3 * M), "nothing says it did anything since it began");
        a.look(3, 5, 40, 1, 10 * M, 3 * M);
        assert_eq!(a.quiet_since(3, 5), Some(10 * M), "something is connected to it now");
    }
}
