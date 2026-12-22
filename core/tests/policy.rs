use shaa_core::*;
use std::time::Duration;

fn person(id: u64) -> Actor {
    Actor {
        id,
        department: 1,
        active: true,
        private_grant: true,
        manager: false,
        approver: true,
        checker: true,
        acceptor: true,
        telemetry: false,
    }
}

const GOAL: Goal = Goal { level: Level::Low, small_one_shift: true };

#[test]
fn department_policy_matrix() {
    for owner in [false, true] {
        for same_department in [false, true] {
            for manager in [false, true] {
                assert_eq!(pilot_can_read(owner, same_department, manager),
                    owner || (same_department && manager));
                for small in [false, true] {
                    for level in [0, 1, 2, 3, 4, 5, u32::MAX] {
                        let expected = (1..=4).contains(&level) && if owner {
                            small && level <= 2
                        } else {
                            same_department && manager
                        };
                        assert_eq!(pilot_can_approve(owner, same_department, manager, level, small), expected);
                    }
                }
            }
        }
    }
}

fn started(id: u64) -> Review {
    Review::start(id, person(1), person(1), GOAL, true).unwrap()
}

#[test]
fn pilot_matrix_and_unknown_inputs() {
    for (state, expected) in [
        ("queued", [true, true, true, true]),
        ("held", [true, true, true, false]),
        ("stopped", [false, false, true, false]),
        ("other", [false; 4]),
    ] {
        for (action, answer) in ["stop", "update", "issue", "commit"].into_iter().zip(expected) {
            assert_eq!(pilot_policy(action, state), answer, "{action} {state}");
        }
    }
    assert!(!pilot_policy("publish", "queued"));
}

#[test]
fn current_access_and_approval_are_distinct() {
    let review = started(7);
    assert!(Review::start(7, person(1), person(1), GOAL, false).is_none());
    let mut other = person(2);
    other.private_grant = false;
    other.telemetry = true;
    assert!(!review.can_read(other));
    other.manager = true;
    assert!(review.can_read(other));
    other.department = 2;
    assert!(!review.can_read(other));
    other.department = 1;
    other.active = false;
    assert!(!review.can_read(other));
    assert!(!review.can_approve(person(1), GOAL, false));
    for level in [Level::Low, Level::Medium, Level::High, Level::Critical] {
        let goal = Goal { level, ..GOAL };
        assert_eq!(review.can_approve(person(1), goal, true), matches!(level, Level::Low | Level::Medium));
        let large = Goal { small_one_shift: false, ..goal };
        assert!(!review.can_approve(person(1), large, true));
        assert!(review.can_approve(person(2), large, true));
    }
}

#[test]
fn stop_fences_old_work_and_update_does_not_clear_hold() {
    let owner = person(1);
    let mut review = started(7);
    let mut other = started(8);
    let old = review.dispatch().unwrap();
    let live = other.dispatch().unwrap();
    assert!(!other.commit(old));
    assert!(review.hold(old));
    assert!(!review.update(owner, 1, owner, Goal { level: Level::High, ..GOAL }, true));
    assert!(review.update(owner, 1, person(2), GOAL, true));
    assert!(review.dispatch().is_none());
    assert!(!review.resume(owner, 2, true));
    assert!(review.resume(person(2), 2, true));
    let new = review.dispatch().unwrap();
    assert!(!review.commit(old));
    assert!(!review.stop(owner, 1));
    assert!(review.stop(owner, 2));
    assert!(!review.commit(new));
    assert!(review.dispatch().is_none());
    assert!(!review.update(owner, 2, owner, GOAL, true));
    assert!(other.commit(live));
    assert!(!other.commit(live));
}

#[test]
fn exact_report_requires_independent_check_and_separate_acceptance() {
    let mut review = started(7);
    let lease = review.dispatch().unwrap();
    assert!(review.commit(lease));
    let report = Report { review: 7, revision: 1, version: 1, digest: [3; 32], maker: 2 };
    assert!(!review.check_report(person(3), Report { review: 8, ..report }, true, true));
    assert!(!review.accept(person(4), report, true));
    assert!(!review.check_report(person(2), report, true, true));
    assert!(!review.check_report(person(3), report, false, true));
    assert!(!review.check_report(person(3), report, true, true));
    let report = Report { version: 2, digest: [7; 32], ..report };
    assert!(!review.check_report(person(3), report, true, false));
    let report = Report { version: 3, digest: [8; 32], ..report };
    assert!(review.check_report(person(3), report, true, true));
    assert!(!review.accept(person(4), Report { digest: [99; 32], ..report }, true));
    for id in [1, 2, 3] {
        assert!(!review.accept(person(id), report, true));
    }
    let correction = Report { version: 4, digest: [4; 32], ..report };
    assert!(!review.accept(person(4), correction, true));
    assert!(!review.check_report(person(3), correction, false, true));
    assert!(!review.accept(person(4), report, true));
    let correction = Report { version: 5, digest: [5; 32], ..correction };
    assert!(review.check_report(person(3), correction, true, true));
    assert!(!review.accept(person(4), report, true));
    assert!(review.accept(person(4), correction, true));
    assert!(!review.accept(person(4), correction, true));
    assert!(!review.update(person(1), 1, person(2), GOAL, true));
}

#[test]
fn only_fail_consumes_three_corrections() {
    for retries in 0..=3 {
        assert_eq!(route(Verdict::Pass, retries), Next::Verified);
        assert_eq!(route(Verdict::InsufficientEvidence, retries), Next::RequestData);
        assert_eq!(route(Verdict::Fail, retries), if retries < 3 { Next::Correct(retries + 1) } else { Next::Escalate });
    }
}

#[test]
fn independent_clocks_and_recheck_at_expiry() {
    use Job::*;
    let s = Duration::from_secs;
    let mut clock = DataWait::default();
    assert!(!clock.expired(s(0), &[]));
    assert!(!clock.expired(s(1), &[Data, Complete]));
    assert!(!clock.expired(s(300), &[Data]));
    assert!(!clock.expired(s(301), &[Data, Human]));
    assert!(!clock.expired(s(302), &[Data, Working]));
    assert!(!clock.expired(s(303), &[Data, Capacity]));
    assert!(!clock.expired(s(304), &[Data]));
    assert!(!clock.expired(s(603), &[Data]));
    assert!(clock.expired(s(604), &[Data]));
    assert_eq!(queue_estimate(s(60)), s(960));
    assert!(!queue_slipped(s(960), s(60)));
    assert!(queue_slipped(s(961), s(60)));
    assert!(!tool_overdue(s(959), s(60)));
    assert!(tool_overdue(s(960), s(60)));
}

#[test]
fn fair_slots_rotate_and_idle_capacity_is_usable() {
    let mut slots = Rotation::default();
    assert_eq!(slots.allocate(&[(1, 0), (2, 0)], 1), [1]);
    assert_eq!(slots.allocate(&[(1, 0), (2, 0)], 1), [2]);
    assert_eq!(slots.allocate(&[(1, 1), (2, 0)], 3), [2]);
    assert_eq!(slots.allocate(&[(2, 1)], 3), [2, 2, 2]);
    assert!(slots.allocate(&[], 3).is_empty());
}

#[test]
fn unproven_or_shallow_identity_never_counts_as_a_normal_check() {
    let maker = Receipt { model: 1, version: 1, instance: 1, context: 1, cache: 1 };
    let other = Receipt { model: 1, version: 2, instance: 2, context: 2, cache: 2 };
    assert_eq!(verification(maker, None, false), Gate::Blocked);
    assert_eq!(verification(maker, Some(other), false), Gate::Independent);
    assert_eq!(verification(maker, Some(other), true), Gate::Copied);
    assert_eq!(verification(maker, Some(Receipt { version: 1, ..other }), false), Gate::SameModel);
    assert_eq!(verification(maker, Some(Receipt { cache: 1, ..other }), false), Gate::Blocked);
    assert_eq!(verification(maker, Some(Receipt { version: 0, ..other }), false), Gate::Blocked);
}
