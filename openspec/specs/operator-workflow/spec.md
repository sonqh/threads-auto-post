# operator-workflow Specification

## Purpose

Help Threads operators confirm what they send, schedule, or remove and recover when an operation fails.

## Requirements

### Requirement: REQ-UX-001 Confirm account targets and local schedule times

The UI SHALL show the account targets and local date, time, and timezone before scheduling. Viewing all accounts SHALL leave the account on an existing draft intact. Bulk distribution SHALL use each selected account as previewed by the UI.

#### Scenario: SCN-UX-001-1 Select a date before 07:00 in Vietnam

- **WHEN** an operator selects a calendar date and scheduled time while the local and UTC dates differ
- **THEN** the saved timestamp represents the selected date and time in the operator's timezone

#### Scenario: SCN-UX-001-2 Schedule from the all-accounts view

- **WHEN** an operator schedules a draft with a stored account from the all-accounts view
- **THEN** the scheduler initially targets the stored account and shows any additional account the operator explicitly selects

### Requirement: REQ-UX-002 Scope actions to the selected posts

Bulk selections SHALL clear when the account, filter, or page changes. The UI SHALL identify the affected posts and accounts before bulk deletion. Post publication states SHALL change through workflow actions.

#### Scenario: SCN-UX-002-1 Switch accounts with a selection

- **WHEN** an operator selects a post and switches accounts
- **THEN** the previous selection clears before another bulk action is available

#### Scenario: SCN-UX-002-2 Reject an arbitrary publication state

- **WHEN** a request attempts to directly mark a draft as published
- **THEN** the API refuses the change and preserves the draft

### Requirement: REQ-UX-003 Show actionable post and monitoring views

The UI SHALL distinguish empty data from a service failure. Posts SHALL show content, account, status, and schedule at mobile widths. Operators SHALL be able to connect their first account and review Excel rows before import.

#### Scenario: SCN-UX-003-1 Recover from an unavailable service

- **WHEN** the posts or monitoring request fails
- **THEN** the page shows an error and offers a retry action

#### Scenario: SCN-UX-003-2 Connect the first account

- **WHEN** the operator opens Posts with zero connected accounts
- **THEN** the page offers a direct link to connect an account

### Requirement: REQ-UX-004 Protect draft input and support keyboard use

The editor SHALL label the first comment and preview it separately from the post body. The editor SHALL confirm before discarding unsaved input. The editor and scheduler SHALL support keyboard navigation, focus management, and Escape.

#### Scenario: SCN-UX-004-1 Close a modified editor

- **WHEN** an operator attempts to close an editor with unsaved changes
- **THEN** the operator can return to the unsaved content or confirm discarding it

#### Scenario: SCN-UX-004-2 Use the scheduler from the keyboard

- **WHEN** an operator opens the scheduler with the keyboard
- **THEN** focus enters the scheduler, remains inside while open, and returns to the opening control after Escape
