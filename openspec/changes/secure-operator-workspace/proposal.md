# Secure the operator workspace

## Why

The API has no login and returns Threads tokens to the browser. MongoDB stores tokens as plain text. No code path renews a token before it expires after about 60 days, and the manual renewal calls the wrong Threads endpoint. Scheduled posts then fail.

## What Changes

- One operator signs in with one password. Every API route except the sign-in route needs the session.
- MongoDB stores tokens and client secrets encrypted. The key stays in the environment. Existing rows are encrypted at startup.
- API responses never contain a token or a client secret.
- The worker renews each token before it expires. The screens warn when renewal fails or a token has expired.
- The Compose file requires the password and the key.

## Choices

Son approved each recommended option on 2026-12-31.

- Users: one operator, not several users with roles.
- Host: Docker Compose on a local machine or private network, not a public server.
- Storage: encryption in MongoDB, not only hidden responses.
- Renewal: automatic with a warning, not only a warning.
- Accounts: paste a token as today, not OAuth.
- Delivery: a separate pull request on top of pull request 3.

## Layer and benefit

Layer: API boundary, credential storage and worker. Benefit: no unauthenticated request reads or changes data, no response holds a token, and an account keeps publishing after 60 days without a manual step.

## Out of scope

Several users, HTTPS, OAuth connection, JSON import, key rotation and live publishing.
