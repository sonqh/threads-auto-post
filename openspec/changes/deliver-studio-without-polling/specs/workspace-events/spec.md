# workspace events

## Purpose

Each workspace receives relevant changes promptly and can recover a consistent view without scheduled data requests.

## ADDED Requirements

### Requirement: REQ-PUSH-001 Prohibit recurring application reads

The application SHALL NOT periodically read business data to detect changes, including during outages. This covers all UI modes, mocks, monitoring, progress hooks, scheduler and recovery. Two exceptions are allowed: external readiness checks in the adapter, and one bounded worker reconciliation sweep at least five minutes apart.

#### Scenario: SCN-PUSH-001-1 Measure an idle system

- **WHEN** a healthy system with no due work stays idle for 15 minutes after initial synchronization
- **THEN** browsers and the API make zero timer-driven business reads, and the worker reads only in its indexed reconciliation sweep, at most once per five minutes

#### Scenario: SCN-PUSH-001-2 Disconnect the stream

- **WHEN** a stream fails while a job is pending
- **THEN** the UI marks stale data, restricts unsafe actions and retries only the connection with capped backoff and jitter until a successful handshake or explicit intervention

### Requirement: REQ-PUSH-002 Deliver minimal scoped invalidations

The service SHALL share a single subscription per mounted workspace and emit only permitted invalidation metadata. A client SHALL refresh only affected visible resources. Switching scope SHALL release listeners and suppress late results.

Refs: REQ-DESK-001

#### Scenario: SCN-PUSH-002-1 Change the scope

- **WHEN** the operator changes accounts while an earlier response or event is in flight
- **THEN** the old scope cannot replace the new list, counts or details and only one stream remains open

#### Scenario: SCN-PUSH-002-2 Check information boundaries

- **WHEN** an unauthorized scope is requested or a post moves between scopes
- **THEN** access outside policy is denied and old and new permitted views converge without exposing content, credentials or unauthorized identifiers

### Requirement: REQ-PUSH-003 Recover without missed changes

The workspace SHALL obtain an authoritative snapshot after stream readiness and after any gap. Duplicate or out-of-order events SHALL NOT regress visible state. Recovery SHALL work across API restarts without a sticky session.

Refs: REQ-PUSH-002

#### Scenario: SCN-PUSH-003-1 Overlap an initial read and update

- **WHEN** a write commits between subscription readiness and completion of the first read
- **THEN** the client converges to the new revision even if the prior response arrives last

#### Scenario: SCN-PUSH-003-2 Resume on another instance

- **WHEN** the API restarts or the upstream change cursor expires during a disconnection
- **THEN** the next healthy connection triggers a scoped resync and clears the stale indicator only after a successful current read

### Requirement: REQ-PUSH-004 Bound cost and latency

The system SHALL meet the design workload budgets for page and event latency, bounded buffering and connection cleanup. Event processing SHALL coalesce bursts and isolate slow consumers.

Refs: REQ-PUSH-003

#### Scenario: SCN-PUSH-004-1 Absorb an import burst

- **WHEN** 100 changes reach a scope within 100 ms under the reference workload
- **THEN** each visible resource issues at most two follow-up reads for that burst and the final display includes every committed change

#### Scenario: SCN-PUSH-004-2 Isolate a blocked client

- **WHEN** one subscriber stops consuming while others continue
- **THEN** the service disconnects the slow consumer within the documented bound, frees its resources and maintains the healthy-client latency target

### Requirement: REQ-PUSH-005 Expose degraded operation

Operators SHALL see stream health, last successful synchronization and actionable delivery delays. Monitoring SHALL distinguish unavailable queue data from a true zero and protect private payloads.

Refs: REQ-UX-003

#### Scenario: SCN-PUSH-005-1 Observe Redis loss

- **WHEN** Redis fails while MongoDB is healthy
- **THEN** the UI retains verified MongoDB outcomes and pending requests, marks queue statistics unavailable and offers explicit refresh

#### Scenario: SCN-PUSH-005-2 Observe source loss

- **WHEN** a watcher loses its source while browser connections remain reachable
- **THEN** the API signals degraded state or closes affected streams, records the failure and does not claim freshness until recovery
