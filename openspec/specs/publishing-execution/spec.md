# publishing-execution Specification

## Purpose

Track a Threads publication from operator or scheduler submission through delivery, recovery, and comment processing.

## Requirements

### Requirement: REQ-PUB-001 Track each publishing occurrence

The system SHALL persist each accepted publishing occurrence with a stable identity and its selected Threads account. Publish Now and both scheduler modes SHALL submit to the same worker path. The worker SHALL reconcile an ambiguous result before retrying a send.

#### Scenario: SCN-PUB-001-1 Claim overlapping submissions

- **WHEN** requests or jobs overlap for the same occurrence
- **THEN** they refer to the same execution and only one worker can claim it for dispatch

#### Scenario: SCN-PUB-001-2 Preserve the selected account

- **WHEN** an execution's selected account is missing or unusable
- **THEN** the execution reports an account error and no other account sends the post

#### Scenario: SCN-PUB-001-3 Recover from an ambiguous publish

- **WHEN** the worker loses the result of a publish request
- **THEN** it uses the original account and container to reconcile the result and presents the execution for review if the result remains unclear

#### Scenario: SCN-PUB-001-4 Recover a missed enqueue

- **WHEN** the API commits a publishing execution but Redis is unavailable
- **THEN** the worker recovers the same execution after Redis returns

#### Scenario: SCN-PUB-001-5 Resolve cancellation before dispatch

- **WHEN** cancellation commits before the worker claims a scheduled occurrence
- **THEN** the worker records the cancellation and makes no Threads publish request for that occurrence

### Requirement: REQ-PUB-002 Retry comments independently

The system SHALL store progress for each comment part on the publishing execution. Comment retries SHALL use the execution's account and confirmed platform post ID and SHALL preserve the published post and completed parts.

Refs: REQ-PUB-001

#### Scenario: SCN-PUB-002-1 Resume a partial comment

- **WHEN** a post and its first comment part succeed but the next part fails
- **THEN** retry resumes at the failed part on the original Threads post

#### Scenario: SCN-PUB-002-2 Preserve the published result

- **WHEN** comment processing fails after publication
- **THEN** the UI shows the published post ID and a separate comment error
