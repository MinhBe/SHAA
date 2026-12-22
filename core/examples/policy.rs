//! Numeric, import-free boundary for the trusted local Node host.
use shaa_core::{pilot_can_approve, pilot_can_read, pilot_policy, route, Next, Verdict};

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
           ["queued", "held", "stopped"].get(state)) {
        (Some(a), Some(s)) => pilot_policy(a, s) as u32,
        _ => 0,
    }
}

#[no_mangle]
pub extern "C" fn retry_failure(attempt: u32) -> u32 {
    if !(1..=4).contains(&attempt) { return 0; }
    matches!(route(Verdict::Fail, (attempt - 1) as u8), Next::Correct(_)) as u32
}
