//! Offline policy only. The host supplies current authenticated grants, canonical
//! actor IDs, validated artifact metadata and elapsed times, never client claims.
//! Serialize changes with the corresponding checkpoint and audit event in storage.
#![forbid(unsafe_code)]

use std::time::Duration;

/// State eligibility alone; this never authorizes a user or validates a lease.
pub fn pilot_policy(action: &str, state: &str) -> bool {
    matches!(
        (action, state),
        ("issue", "queued" | "held" | "stopped" | "pending" | "waiting")
            | ("commit", "queued")
            | ("stop" | "update", "queued" | "held" | "pending" | "waiting")
    )
}

#[derive(Clone, Copy)]
pub struct Actor {
    pub id: u64,
    pub department: u64,
    pub active: bool,
    pub private_grant: bool,
    pub manager: bool,
    pub approver: bool,
    pub checker: bool,
    pub acceptor: bool,
    pub telemetry: bool,
}

#[derive(Clone, Copy)]
pub enum Level {
    Low,
    Medium,
    High,
    Critical,
}

#[derive(Clone, Copy)]
pub struct Goal {
    pub level: Level,
    pub small_one_shift: bool,
}

impl Goal {
    fn permits_self_approval(self) -> bool {
        self.small_one_shift && matches!(self.level, Level::Low | Level::Medium)
    }
}

/// The trusted host compares canonical string identities without hashing or truncation.
pub fn pilot_can_read(owner: bool, same_department: bool, manager: bool) -> bool {
    owner || (same_department && manager)
}

/// Department-head approval, with self-approval restricted to small level 1/2 work.
pub fn pilot_can_approve(owner: bool, same_department: bool, manager: bool, level: u32, small: bool) -> bool {
    let level = match level {
        1 => Level::Low,
        2 => Level::Medium,
        3 => Level::High,
        4 => Level::Critical,
        _ => return false,
    };
    if owner {
        Goal { level, small_one_shift: small }.permits_self_approval()
    } else {
        same_department && manager
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Lease {
    review: u64,
    revision: u64,
    sequence: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Report {
    pub review: u64,
    pub revision: u64,
    pub version: u64,
    pub digest: [u8; 32],
    pub maker: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Queued,
    Working,
    Held,
    Stopped,
    AwaitingReport,
    Checked(Report, u64),
    Accepted(Report, u64, u64),
}

/// Single-branch offline review. A lease identifies exactly one dispatch.
pub struct Review {
    requester: u64,
    department: u64,
    lease: Lease,
    state: State,
    last_version: u64,
}

impl Review {
    pub fn start(id: u64, owner: Actor, by: Actor, goal: Goal, head_present: bool) -> Option<Self> {
        let review = Self {
            requester: owner.id,
            department: owner.department,
            lease: Lease { review: id, revision: 1, sequence: 0 },
            state: State::Queued,
            last_version: 0,
        };
        (review.can_read(owner) && review.can_approve(by, goal, head_present)).then_some(review)
    }

    pub fn state(&self) -> State {
        self.state
    }

    pub fn revision(&self) -> u64 {
        self.lease.revision
    }

    pub fn can_read(&self, actor: Actor) -> bool {
        actor.active && actor.department == self.department && (actor.private_grant || actor.manager)
    }

    pub fn can_approve(&self, actor: Actor, goal: Goal, head_present: bool) -> bool {
        head_present && self.can_read(actor) && if actor.id == self.requester {
            goal.permits_self_approval()
        } else {
            actor.approver
        }
    }

    fn controls(&self, actor: Actor, revision: u64) -> bool {
        self.revision() == revision && self.can_read(actor)
            && (actor.id == self.requester || actor.manager)
            && !matches!(self.state, State::Stopped | State::Accepted(..))
    }

    pub fn stop(&mut self, actor: Actor, revision: u64) -> bool {
        if !self.controls(actor, revision) {
            return false;
        }
        self.state = State::Stopped;
        true
    }

    pub fn update(&mut self, actor: Actor, revision: u64, by: Actor, goal: Goal, head_present: bool) -> bool {
        if !self.controls(actor, revision) || !self.can_approve(by, goal, head_present) {
            return false;
        }
        let Some(next) = revision.checked_add(1) else { return false };
        self.lease.revision = next;
        self.last_version = 0;
        if self.state != State::Held {
            self.state = State::Queued;
        }
        true
    }

    pub fn dispatch(&mut self) -> Option<Lease> {
        if self.state != State::Queued {
            return None;
        }
        self.lease.sequence = self.lease.sequence.checked_add(1)?;
        self.state = State::Working;
        Some(self.lease)
    }

    fn finish(&mut self, lease: Lease, next: State) -> bool {
        if self.state != State::Working || lease != self.lease {
            return false;
        }
        self.state = next;
        true
    }

    pub fn hold(&mut self, lease: Lease) -> bool {
        self.finish(lease, State::Held)
    }

    pub fn resume(&mut self, actor: Actor, revision: u64, checked: bool) -> bool {
        if self.state != State::Held || self.revision() != revision || !checked
            || !self.can_read(actor) || !actor.checker || actor.id == self.requester
        {
            return false;
        }
        self.state = State::Queued;
        true
    }

    pub fn commit(&mut self, lease: Lease) -> bool {
        self.finish(lease, State::AwaitingReport)
    }

    /// A newer candidate invalidates the old verdict even when the new check fails.
    pub fn check_report(&mut self, actor: Actor, report: Report, structure_ok: bool, substance_ok: bool) -> bool {
        if !matches!(self.state, State::AwaitingReport | State::Checked(..))
            || !self.can_read(actor) || !actor.checker || actor.id == report.maker
            || actor.id == self.requester || report.review != self.lease.review
            || report.revision != self.revision()
            || report.version <= self.last_version
        {
            return false;
        }
        self.last_version = report.version;
        if !structure_ok || !substance_ok {
            self.state = State::AwaitingReport;
            return false;
        }
        self.state = State::Checked(report, actor.id);
        true
    }

    pub fn accept(&mut self, actor: Actor, report: Report, head_present: bool) -> bool {
        let State::Checked(checked, verifier) = self.state else { return false };
        if !head_present || !self.can_read(actor) || !actor.acceptor || checked != report
            || [self.requester, report.maker, verifier].contains(&actor.id)
        {
            return false;
        }
        self.state = State::Accepted(report, verifier, actor.id);
        true
    }
}

#[derive(Clone, Copy)]
pub enum Verdict { Pass, Fail, InsufficientEvidence }

#[derive(Debug, PartialEq, Eq)]
pub enum Next { Verified, Correct(u8), RequestData, Escalate }

/// `retries` is the persisted count for this deliverable, excluding the first attempt.
pub fn route(verdict: Verdict, retries: u8) -> Next {
    match verdict {
        Verdict::Pass => Next::Verified,
        Verdict::InsufficientEvidence => Next::RequestData,
        Verdict::Fail if retries < 3 => Next::Correct(retries + 1),
        Verdict::Fail => Next::Escalate,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Job { Working, Data, Human, Capacity, Stopped, Complete }

#[derive(Default)]
pub struct DataWait(Option<Duration>);

impl DataWait {
    pub fn active(&self) -> bool { self.0.is_some() }

    /// Observe every job change and recheck at expiry. Polling never resets the clock.
    pub fn expired(&mut self, now: Duration, jobs: &[Job]) -> bool {
        if !jobs.contains(&Job::Data) || jobs.iter().any(|j| !matches!(j, Job::Data | Job::Complete)) {
            self.0 = None;
            return false;
        }
        now.saturating_sub(*self.0.get_or_insert(now)) >= Duration::from_secs(300)
    }
}

const BUFFER: Duration = Duration::from_secs(900);

pub fn queue_estimate(backlog: Duration) -> Duration {
    backlog.saturating_add(BUFFER)
}

pub fn queue_slipped(elapsed: Duration, backlog: Duration) -> bool {
    elapsed > queue_estimate(backlog)
}

pub fn tool_overdue(elapsed: Duration, expected: Duration) -> bool {
    elapsed.checked_sub(expected).is_some_and(|late| late >= BUFFER)
}

#[derive(Default)]
pub struct Rotation(Option<u64>);

impl Rotation {
    /// At a job boundary, provide one (request ID, in-use slots) per runnable
    /// request in stable queue order. A lone request may take all free slots.
    pub fn allocate(&mut self, runnable: &[(u64, usize)], free: usize) -> Vec<u64> {
        if let [(id, _)] = runnable {
            if free > 0 {
                self.0 = Some(*id);
            }
            return vec![*id; free];
        }
        let start = runnable.iter().position(|(id, _)| Some(*id) == self.0)
            .map_or(0, |index| index + 1);
        let mut selected = Vec::new();
        for &(id, used) in runnable[start..].iter().chain(&runnable[..start]) {
            if selected.len() == free {
                break;
            }
            if used == 0 && !selected.contains(&id) {
                selected.push(id);
                self.0 = Some(id);
            }
        }
        selected
    }
}

/// Trusted canonical IDs, not display aliases; zero means unknown.
#[derive(Clone, Copy)]
pub struct Receipt {
    pub model: u64,
    pub version: u64,
    pub instance: u64,
    pub context: u64,
    pub cache: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Gate {
    Blocked,
    Independent,
    SameModel,
    Copied,
}

/// Only Independent permits normal verification. SameModel and Copied require
/// a shallow warning and an independent human hold, never a model-only PASS.
pub fn verification(maker: Receipt, checker: Option<Receipt>, copied: bool) -> Gate {
    let Some(checker) = checker else { return Gate::Blocked };
    for r in [maker, checker] {
        if [r.model, r.version, r.instance, r.context, r.cache].contains(&0) {
            return Gate::Blocked;
        }
    }
    if maker.instance == checker.instance || maker.context == checker.context || maker.cache == checker.cache {
        Gate::Blocked
    } else if copied {
        Gate::Copied
    } else if maker.model == checker.model && maker.version == checker.version {
        Gate::SameModel
    } else {
        Gate::Independent
    }
}
