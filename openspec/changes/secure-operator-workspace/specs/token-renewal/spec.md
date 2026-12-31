# token renewal

## Purpose

An account keeps publishing without a manual step while Threads accepts its token.

## ADDED Requirements

### Requirement: REQ-TOK-001 Renew before expiry

The worker SHALL renew each active token from a stored deadline, ten days before a known expiry and at once for an unknown expiry. It SHALL retry after a failure and mark the account expired once the known expiry passes. A renewal SHALL NOT overwrite a token that the operator replaced meanwhile.

Refs: REQ-WAKE-001, REQ-WAKE-003

#### Scenario: SCN-TOK-001-1 Reach the renewal deadline

- **WHEN** the deadline of an active account passes while the worker runs
- **THEN** the worker calls the Threads renewal endpoint once, stores the new token and expiry, and stores the next deadline

#### Scenario: SCN-TOK-001-2 Fail until expiry

- **WHEN** every renewal fails until the known expiry
- **THEN** the account stays active before expiry, becomes expired after it, and keeps the last error

#### Scenario: SCN-TOK-001-3 Replace a token during renewal

- **WHEN** the operator saves a new token while a renewal of the old one is in flight
- **THEN** the new token stays

### Requirement: REQ-TOK-002 Warn the operator

The screens SHALL show the expiry of each account and SHALL warn on every classic page when an account has expired or its renewal fails. An expired account SHALL NOT be offered for posting.

#### Scenario: SCN-TOK-002-1 Renewal fails

- **WHEN** an account has a renewal error or has expired
- **THEN** a warning names the account and leads to the page where the operator can paste a new token
