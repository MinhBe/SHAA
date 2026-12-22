//! Numeric, import-free boundary for the trusted local Node host.
use shaa_core::{pilot_policy, route, Next, Verdict};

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
