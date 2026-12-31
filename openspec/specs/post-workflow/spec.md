# post-workflow Specification

## Purpose

Protect publication state while operators create, edit, delete, and retry their Threads posts.

## Requirements

### Requirement: REQ-POST-001 Draft creation and editing
The editor SHALL create a draft on save with valid content. The post edit operation SHALL accept editable fields and preserve server-owned publication and scheduling state.

#### Scenario: SCN-POST-001-1 Create a draft
- **WHEN** an operator opens the new-post editor and saves valid content
- **THEN** the system creates a draft with that content and the selected account

#### Scenario: SCN-POST-001-2 Edit with server-owned fields
- **WHEN** an update includes content and a status or publishing identifier
- **THEN** the content changes and the server-owned values stay intact

### Requirement: REQ-POST-002 Cancellation and bulk deletion
Cancelling a scheduled post SHALL clear its schedule and update the event scheduler. Bulk deletion SHALL skip malformed IDs while processing valid IDs and update the scheduler if a scheduled post was deleted.

#### Scenario: SCN-POST-002-1 Cancel the last scheduled post
- **WHEN** an operator cancels the last scheduled post
- **THEN** the post returns to draft and the scheduler has no next execution

#### Scenario: SCN-POST-002-2 Delete a mixed batch
- **WHEN** a bulk delete contains a scheduled post ID and a malformed ID
- **THEN** the valid post is deleted and the scheduler recomputes its next execution

### Requirement: REQ-POST-003 Retry eligibility
A retry SHALL only reset failed posts that have no stored Threads post ID. A failed scheduled post SHALL notify the event scheduler when it returns to the schedule.

#### Scenario: SCN-POST-003-1 Retry a failed scheduled post
- **WHEN** a failed scheduled post without a Threads post ID is retried
- **THEN** the post returns to scheduled and the event scheduler receives its execution time

#### Scenario: SCN-POST-003-2 Retry a published post
- **WHEN** a post has a stored Threads post ID
- **THEN** retry is refused and the post stays unchanged
