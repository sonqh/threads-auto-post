# Threads Auto-Post · Studio implementation handoff

22 December 2026 · Reviewed at `6089443` · OpenSpec change `deliver-studio-without-polling`

**3 of 12 tasks complete.** The backend baseline is ready for the API event stream. Studio v2 still uses mock data. The application still polls, and no production cutover has taken place.

## Resume here

Run this command from the repository root to load task 2.1 and its requirements.

```sh
npm exec -- specctx task start deliver-studio-without-polling/2.1
```

No task was active at handoff. Son approved the plan in Q3. The open Q2 concerns archiving a separate change, `improve-publishing-and-content`. Leave it open.

Use the [approved design](../openspec/changes/deliver-studio-without-polling/design.md) for decisions and the [task checklist](../openspec/changes/deliver-studio-without-polling/tasks.md) for current scope and Verify commands. The [generated handoff](../.ctx/handoff.md) tracks the latest session.

## What shipped locally

| Commit | Work | Where to look |
| --- | --- | --- |
| `49022cb` | Pinned spec-ctx 0.8.0 and checked publishing and reply safeguards. | [Tool configuration](../spec-ctx.toml) |
| `51757a8` | Built the paginated Studio v2 prototype with separate publication and reply states. | [Desk](../apps/frontend/src/studio-v2/Desk.tsx), [mock data flow](../apps/frontend/src/studio-v2/useDesk.ts) |
| `fbd6751` | Defined event delivery, worker recovery, UX, cutover and performance checks. | [Design](../openspec/changes/deliver-studio-without-polling/design.md) |
| `da95c38` · 1.1 | Added a disposable MongoDB replica set and Redis instance. Guards reject unexpected targets and block live Threads calls in Studio tests. | [Runner](../scripts/test-studio-isolated.sh), [test setup](../apps/backend/tests/studio/setup.ts) |
| `433479d` · 1.2 | Added account-scoped list, detail and calendar reads, stable cursors, counts, search and indexes. | [Shared DTOs](../shared/desk.d.ts), [queries](../apps/backend/src/services/DeskQuery.ts) |
| `6089443` · 1.3 | Added post revisions and conditional commands. Queue effects run after MongoDB commits. | [Commands](../apps/backend/src/services/DeskCommand.ts), [transaction boundary](../apps/backend/src/services/deskTransaction.ts), [eligibility](../apps/backend/src/services/deskActions.ts) |

## Runtime boundaries

- The [API entry point](../apps/backend/src/index.ts) mounts the [desk router](../apps/backend/src/routes/desk.ts) only when `STUDIO_TRUSTED_OPERATOR=true`. Keep it off on public networks. Account filters alone cannot authenticate an operator.
- Reads use `GET /api/desk`, `GET /api/desk/calendar` and `GET /api/desk/:id`. Commands use `POST /api/desk/:id/actions`. Studio writes require transaction support. The current standalone Compose MongoDB setup still needs migration.
- On HTTP 409, reload the affected record and ask the operator to review the target. Do not replay the command automatically. HTTP 202 means the execution was accepted. Redis enqueue may still be pending. Confirm success from the execution and platform ID.
- Preserve the account, original execution, published ID, completed reply parts and next occurrence when retrying a reply. Never republish the post to repair a comment.
- Do not start a worker against existing queues during verification. Use disposable targets and a fake adapter. No live publishing, credential changes, push or deployment occurred during baseline work.

## Verification record

The three recorded Verify commands exited with code 0 on 20 December. The final Studio run passed 10 tests. The isolated integration suite and strict spec-ctx gate passed locally. This handoff records those runs. It does not certify hosted CI, real provider delivery or production performance.

| Evidence | Checks |
| --- | --- |
| [1.1](../.ctx/evidence/deliver-studio-without-polling/1.1.json) | Backend build, change stream delivery, cursor loss and isolation guards |
| [1.2](../.ctx/evidence/deliver-studio-without-polling/1.2.json) | Workspace builds, indexed queries, older results, tied timestamps, account scope and a 23-hour DST day |
| [1.3](../.ctx/evidence/deliver-studio-without-polling/1.3.json) | Backend build, isolated Studio and integration suites, competing submissions, Redis enqueue failure, stale edits and partial reply retry |

Task 1.3 changed shared files covered by earlier evidence. The strict check reported stale-evidence advisories. After the last open task, run `npm exec -- specctx task reverify deliver-studio-without-polling` and check the gate again. Track other changes separately.

## Next implementation milestones

1. **2.1 · API events.** Share one MongoDB change stream per API process. Send scoped invalidations over same-origin SSE. Observe queue lifecycle through shared BullMQ QueueEvents. Handle account moves, deletes and missing pre-images without leaking identifiers. Test snapshot races and source loss. Disable nginx buffering. Send a comment every 20 seconds with zero business reads. Limit pending writes to 64 KiB per client and disconnect after five seconds of backpressure. Verify cleanup and proxy flushing.
2. **2.2–2.4 · Worker.** Replace recurring scans with the earliest durable deadline and targeted recovery. Bound provider waits and share in-flight token refresh. Preserve queue limits and reconciliation of uncertain sends.
3. **3.1–3.3 · UI.** Share one subscription across Studio and classic screens. Remove periodic reads from both and from mocks. Connect the real API behind a reversible flag. Preserve unsaved edits and focus during updates. Test mobile, keyboard, reconnect and stale states.
4. **4.1–4.2 · Release checks.** Rehearse replica-set cutover and rollback in isolation. Verify a single dispatch generation, idle traffic, latency, bursts, failover and resource cleanup. Production rollout requires separate authorization.

**Working rule:** avoid periodic business reads, including fallback polling during outages. Use event-driven invalidation and bounded recovery. For each task, run its Verify command through `specctx task done`, refresh the handoff, review the diff and create one local commit before starting the next task.
