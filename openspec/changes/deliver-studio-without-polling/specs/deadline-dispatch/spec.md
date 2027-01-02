# deadline dispatch

## Purpose

Scheduled posts, publication recovery and reply retries proceed from durable changes and known deadlines. A slow reconciliation sweep repairs signals that were lost silently.

## ADDED Requirements

### Requirement: REQ-WAKE-001 Wake at the next due occurrence

Production workers SHALL schedule work only from committed changes, startup, recovery signals, known deadlines and the reconciliation sweep. They SHALL honor all four schedule patterns, account binding, cancellation and timezone. They SHALL NOT dispatch early or silently start the timer scheduler.

Refs: REQ-PUB-001, REQ-POST-002

#### Scenario: SCN-WAKE-001-1 Change the earliest deadline

- **WHEN** an earlier post is inserted and the previous head is moved or deleted while two workers are running
- **THEN** the new earliest eligible occurrence wakes on time and stale wake-ups cannot send a cancelled or superseded revision

#### Scenario: SCN-WAKE-001-2 Advance a recurring schedule

- **WHEN** a recurring send succeeds or a cancellation wins before dispatch
- **THEN** success advances exactly one schedule using existing occurrence rules and cancellation prevents the affected send

### Requirement: REQ-WAKE-002 Recover committed work

Workers SHALL recover missing enqueue, expired claims, unprojected outcomes and due reply retries from persisted state. Recovery SHALL drain bounded batches with stable progress, preserve execution identity and reconcile uncertain sends before any resend.

Refs: REQ-PUB-001, REQ-PUB-002

#### Scenario: SCN-WAKE-002-1 Crash between durable steps

- **WHEN** a process exits after commit but before enqueue or after remote acceptance but before projection
- **THEN** restart recovers the same occurrence and account, reconciles possible sends and records unresolved results for review without blind replay

#### Scenario: SCN-WAKE-002-2 Drain a backlog

- **WHEN** Redis reconnects with more than two batches of pending posts, due replies and expired leases
- **THEN** all eligible work progresses without a new user write, completed reply parts survive and duplicate wake-ups cannot bypass claims or configured limits

#### Scenario: SCN-WAKE-002-3 Repair a silent loss

- **WHEN** a queue job disappears or a wake-up is missed and no lifecycle signal reports it
- **THEN** the next reconciliation sweep restores the same execution within five minutes and cannot cause a second send

### Requirement: REQ-WAKE-003 Limit external status checks

Only the Threads adapter SHALL be allowed to check container readiness repeatedly for a specific active operation. The check SHALL stop at a terminal response, cancellation or its deadline and SHALL NOT restart indefinitely. No check may repeat a publish request.

Refs: REQ-PUSH-001

#### Scenario: SCN-WAKE-003-1 Wait for media

- **WHEN** a container remains in progress
- **THEN** readiness requests stay at least five seconds apart and stop within 300 seconds for a post or 60 seconds for a reply including request time

#### Scenario: SCN-WAKE-003-2 Stop after an ambiguous send

- **WHEN** a publish response is lost or the provider reports an unknown result
- **THEN** reconciliation uses the original account and container, then records review on unresolved ambiguity without a new send

### Requirement: REQ-WAKE-004 Fail safely during migration

The new runtime SHALL verify its event source before accepting dependent work, reject obsolete polling configuration and expose readiness separately from liveness. Rollout and rollback SHALL retain durable identities, limits and pending work.

Refs: REQ-WAKE-001, REQ-WAKE-002

#### Scenario: SCN-WAKE-004-1 Start without event support

- **WHEN** MongoDB lacks change streams or the old polling mode is requested after cutover
- **THEN** startup reports an actionable readiness failure and starts no polling loop or unguarded dispatch

#### Scenario: SCN-WAKE-004-2 Rehearse cutover

- **WHEN** operators drain old workers, start the new runtime and later reverse the release against isolated data
- **THEN** pending schedules, confirmed platform IDs and review flags survive and no two scheduler generations dispatch concurrently
