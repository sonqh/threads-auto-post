# studio desk

## Purpose

Operators can plan posts and diagnose delivery on a scoped, responsive workspace backed by production records.

## ADDED Requirements

### Requirement: REQ-DESK-001 Query a bounded workspace

The desk SHALL filter by authorized account, folder, type, search term and local calendar day before pagination. It SHALL provide deterministic ordering, bounded calendar results, account totals and filtered totals independent of page size.

Refs: REQ-UX-001

#### Scenario: SCN-DESK-001-1 Find an older item

- **WHEN** a matching post is older than the first 1,000 records and other accounts contain similar posts
- **THEN** the search returns it only in the correct scope and reports the correct total across pages

#### Scenario: SCN-DESK-001-2 Select a calendar day

- **WHEN** a local day starts or ends at a timezone transition
- **THEN** the calendar and schedule list include the same occurrences in the half-open local day and exclude the next midnight

### Requirement: REQ-DESK-002 Enforce conditional commands

The API SHALL derive allowed actions from authoritative post, execution and account state. Each Studio write to an existing post SHALL conditionally check its expected revision and target. Conflicts SHALL have no side effects.

Refs: REQ-POST-001, REQ-POST-003

#### Scenario: SCN-DESK-002-1 Race a stale command

- **WHEN** two tabs submit the same revision or an account changes after confirmation opens
- **THEN** only an eligible command can commit and a stale command returns 409 without a new dispatch or silent account switch

#### Scenario: SCN-DESK-002-2 Prevent unsafe retries

- **WHEN** an execution requires review, lacks a required platform ID for a reply, or has exhausted its retries
- **THEN** the corresponding retry is absent and the server refuses a direct request without changing the outcome

### Requirement: REQ-DESK-003 Report publication and reply separately

The workspace SHALL show the selected account, occurrence and confirmed post ID independently from reply state. Acceptance alone SHALL never display successful publication. Operators SHALL see a safe next step for each failure.

Refs: REQ-PUB-001, REQ-PUB-002

#### Scenario: SCN-DESK-003-1 Observe acceptance through confirmation

- **WHEN** the API accepts a send and Redis cannot enqueue it immediately
- **THEN** the workspace shows acceptance and a pending or delayed state until the matching execution confirms a terminal result

#### Scenario: SCN-DESK-003-2 Retry a partial reply on a recurring post

- **WHEN** an earlier publication has a failed reply and a later occurrence is scheduled
- **THEN** the UI preserves the confirmed ID and next schedule and retries only remaining reply parts on the original execution and account

### Requirement: REQ-DESK-004 Keep the workspace usable

The UI SHALL support keyboard and mobile operation, scoped selection and unsaved draft protection. Classic import, bulk actions, monitoring and account management SHALL remain reachable. It SHALL distinguish empty, loading, stale and failed states.

Refs: REQ-UX-002, REQ-UX-003, REQ-UX-004

#### Scenario: SCN-DESK-004-1 Navigate narrow layouts

- **WHEN** an operator at 390 by 844 pixels opens details, cancels a dialog and changes accounts
- **THEN** focus returns to the trigger or list heading, the page has no horizontal overflow and no hidden selection can trigger a write

#### Scenario: SCN-DESK-004-2 Refresh while editing

- **WHEN** a live change affects a draft being edited or removes its account
- **THEN** the unsaved text survives, a conflict explains the change and the operator must reconcile before saving
