# Design

## Context

One Express API and one BullMQ worker share MongoDB. The worker already schedules from stored deadlines in `WorkCoordinator`. The product serves one operator on a private network.

## Decisions

- D1 Store sessions in MongoDB under an HMAC of the random cookie value, keyed with the password. A new password ends every session, and a database copy holds no usable cookie. A signed stateless cookie cannot be revoked. This is the decision record. Refs: REQ-ACC-001
- D2 Put the check in front of all `/api` routers, in an app factory that tests can mount without a server start. A new router is then closed by default. Refs: REQ-ACC-001
- D3 The cookie is `HttpOnly` and `SameSite=Strict`. It is `Secure` only behind an HTTPS proxy, because the approved host uses plain HTTP. Refs: REQ-ACC-001
- D4 The limit on failed attempts is global. Behind nginx every client has one address, and a forwarded address can be forged on the direct port. Refs: REQ-ACC-001
- D5 Encrypt fields with AES-256-GCM in Mongoose setters and getters, so every reader and writer shares one place. Lean reads return ciphertext. Refs: REQ-CRED-001
- D6 Renewal is a lane of `WorkCoordinator` with a stored `refreshAt`. It adds no timer of its own. Refs: REQ-TOK-001
- D7 A renewal writes only when the stored token is still the one it sent. Refs: REQ-TOK-001

## Lanes

- What must finish first? Storage, because sessions, renewal and screens use the public account shape.
- Which groups are independent? None is worth a second worktree. They share the model, the entry points and the test environment.
- Who owns a file that two groups need? The groups run in order.
- Is one group enough? Each group needs its own proof, so there are four in sequence.

## Risks / Trade-offs

- A lost key makes the stored tokens unreadable. The operator pastes them again.
- An older release cannot read encrypted tokens. Back up MongoDB before the upgrade.
- Anyone on the network can hold the sign-in limit. Open sessions continue.
