//! Numeric, import-free boundary for the trusted local Node host.
use shaa_core::{pilot_can_approve, pilot_can_read, pilot_policy, route, Next, Verdict};
use shaa_core::{queue_estimate, queue_slipped, tool_overdue, DataWait, Job};
use std::time::Duration;

#[no_mangle]
pub extern "C" fn queue_estimate_ms(backlog: u64) -> u64 {
    queue_estimate(Duration::from_millis(backlog)).as_millis().min(u64::MAX as u128) as u64
}

#[no_mangle]
pub extern "C" fn queue_is_late(elapsed: u64, backlog: u64) -> u32 {
    queue_slipped(Duration::from_millis(elapsed), Duration::from_millis(backlog)) as u32
}

#[no_mangle]
pub extern "C" fn tool_is_late(elapsed: u64, expected: u64) -> u32 {
    tool_overdue(Duration::from_millis(elapsed), Duration::from_millis(expected)) as u32
}

// Job presence, not job multiplicity, determines when all unfinished work lacks data.
#[no_mangle]
pub extern "C" fn data_wait_state(elapsed: u64, mask: u32) -> u32 {
    let states = [Job::Working, Job::Data, Job::Human, Job::Capacity, Job::Stopped, Job::Complete];
    if mask >= 1 << states.len() { return 0; }
    let mut jobs = [Job::Complete; 6];
    for (index, state) in states.iter().enumerate() {
        if mask & (1 << index) != 0 { jobs[index] = *state; }
    }
    let mut clock = DataWait::default();
    clock.expired(Duration::ZERO, &jobs);
    if clock.expired(Duration::from_millis(elapsed), &jobs) { 2 }
    else if clock.active() { 1 } else { 0 }
}

#[no_mangle]
pub extern "C" fn can_read(owner: u32, same_department: u32, manager: u32) -> u32 {
    if owner > 1 || same_department > 1 || manager > 1 { return 0; }
    pilot_can_read(owner == 1, same_department == 1, manager == 1) as u32
}

#[no_mangle]
pub extern "C" fn can_approve(owner: u32, same_department: u32, manager: u32, level: u32, small: u32) -> u32 {
    if owner > 1 || same_department > 1 || manager > 1 || small > 1 { return 0; }
    pilot_can_approve(owner == 1, same_department == 1, manager == 1, level, small == 1) as u32
}

#[no_mangle]
pub extern "C" fn permits(action: usize, state: usize) -> u32 {
    match (["stop", "update", "issue", "commit"].get(action),
           ["queued", "held", "stopped", "pending", "waiting"].get(state)) {
        (Some(a), Some(s)) => pilot_policy(a, s) as u32,
        _ => 0,
    }
}

#[no_mangle]
pub extern "C" fn retry_failure(attempt: u32) -> u32 {
    if !(1..=4).contains(&attempt) { return 0; }
    matches!(route(Verdict::Fail, (attempt - 1) as u8), Next::Correct(_)) as u32
}
