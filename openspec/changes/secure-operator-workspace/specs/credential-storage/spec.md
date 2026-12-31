# credential storage

## Purpose

Tokens stay readable only for the API and the worker.

## ADDED Requirements

### Requirement: REQ-CRED-001 Encrypt stored secrets

The system SHALL store access tokens, refresh tokens and client secrets with authenticated encryption under a key from the environment. It SHALL encrypt existing plain rows at startup. It SHALL refuse to start when the key is missing, malformed or does not match the stored rows.

#### Scenario: SCN-CRED-001-1 Upgrade a database with plain tokens

- **WHEN** the API and the worker start at the same time on rows with plain tokens
- **THEN** each secret is encrypted once and publishing still receives the original token

#### Scenario: SCN-CRED-001-2 Start with another key

- **WHEN** a process starts with a key that cannot decrypt the stored rows
- **THEN** it stops with an instruction and changes no row

### Requirement: REQ-CRED-002 Keep secrets out of responses

Account responses SHALL contain only named public fields. They SHALL include an expired account so that the operator can repair it.

#### Scenario: SCN-CRED-002-1 Read accounts

- **WHEN** a signed-in operator calls any account route that returns an account
- **THEN** the response has no access token, refresh token or client secret, encrypted or plain
