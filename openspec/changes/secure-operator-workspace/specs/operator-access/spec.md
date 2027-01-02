# operator access

## Purpose

Only the operator can read or change data through the API.

## ADDED Requirements

### Requirement: REQ-ACC-001 Require an operator session

The API SHALL answer 401 to every route under `/api` without a valid session, except the route that starts a session. It SHALL store only a keyed hash of a session, end it at sign-out, expiry or password change, and limit failed attempts. It SHALL refuse to start without a strong password.

#### Scenario: SCN-ACC-001-1 Call the API without a session

- **WHEN** a request without a valid cookie reaches any data route
- **THEN** the API answers 401 before the route reads or changes data

#### Scenario: SCN-ACC-001-2 Sign in and out

- **WHEN** the operator signs in with the right password and later signs out
- **THEN** the cookie is not readable by scripts, works until sign-out, and is refused after it

#### Scenario: SCN-ACC-001-3 Guess the password

- **WHEN** several wrong passwords arrive within a minute
- **THEN** the API answers 429 to new attempts and existing sessions continue

### Requirement: REQ-ACC-002 Keep work through a sign-in

The screens SHALL ask for the password when no session exists. When a session ends during work, they SHALL ask again over the current page and keep unsaved text.

#### Scenario: SCN-ACC-002-1 Session ends while editing

- **WHEN** a request returns 401 while a draft holds unsaved text and the operator signs in again
- **THEN** the draft still holds the text and live updates continue
