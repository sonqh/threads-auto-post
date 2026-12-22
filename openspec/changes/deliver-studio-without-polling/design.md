# Design

## Context

Baseline commit `51757a8`. This is a target design. The mock desk runs only in Vite. Its timers, fixture IDs and revision checks do not provide production guarantees.

| Verified surface | Consequence |
| --- | --- |
| `apps/frontend/src/studio-v2/useDesk.ts` repeats the desk read after one second while pending. Classic Posts uses three seconds and JobMonitoring uses ten. | Switching screens or deploying the prototype unchanged would retain polling. |
| `apps/backend/src/worker.ts` selects EventDrivenScheduler only for the literal string `true`. Both modes run a 60-second recovery loop. Compose specifies false. | A flag change alone leaves periodic scans. |
| PublishingService and CommentPublishingService persist separate outcomes, claims, retry times and projection markers. The worker processes stable execution IDs. | Preserve these services and their reconciliation behavior. A queue completion alone cannot establish remote success. |
| Compose runs MongoDB without replica-set configuration. nginx currently applies upgrade headers to all API traffic. | Prepare topology and proxy changes before enabling live reads. |
| The Express entry point has CORS and no visible workspace authorization middleware. | Existing deployment trust is a constraint. An account filter cannot authorize access. |

## Goals / Non-Goals

Deliver Studio behind a reversible entry point with production reads, commands and push updates. Remove application polling from all supported screens, scheduled dispatch and recovery. Keep the existing post states, timezone, schedule patterns, Excel normalization, account binding and publishing limits.

Keep one API and a separate worker. Exclude a new broker, a new login system, automatic data migration, a full historic execution explorer, exactly-once delivery claims and an increase in Meta throughput. Planning does not change runtime configuration or data.

## Decisions

Son amended the approved plan on 22 December 2026 with three decisions:

- Keep one reconciliation sweep in the worker, five minutes apart. A purely event-driven worker cannot notice a job that Redis loses without a signal, so a scheduled post could wait for manual repair. The sweep uses the same indexed selectors, batches and claims as every other trigger. Browsers and the API still never poll.
- Do not enable MongoDB pre-images. They would store extra copies of post content and, for credentials, access tokens. One operator owns every account, so a delete or an account move sends every stream a reset without identifiers. The cost is a few extra reads on streams that show another account.
- No production deployment holds data. Convert Compose to a one-member replica set without a volume migration path, and size the benchmark for one operator.

- Use MongoDB as the durable source. One database change stream per API process and one per worker process observe relevant commits. A single Redis Pub/Sub notification could be lost between a write and delivery. A second outbox would add another persisted lifecycle. Use existing post and execution records to reconstruct work.
- Send invalidations over same-origin Server-Sent Events (SSE). Commands stay on HTTP. One-way notifications need no bidirectional protocol. A fresh snapshot on each connection avoids durable per-browser event history.
- Keep query composition in a desk query service. Reuse PostService, PublishingService and CommentPublishingService for commands. Compute eligibility on the server and enforce it again at commit.
- Use a worker-local one-shot alarm for the earliest persisted deadline. Mongo changes re-arm it. BullMQ continues to deliver publication and reply jobs. This removes the need to coordinate a second Redis clock with MongoDB.
- Default to the approved v2 list and detail layout. Preserve a classic route until equivalent import, bulk, account and monitoring flows exist. Both routes share one subscription owner and the same safety rules.

## Data and control flow

~~~mermaid
flowchart LR
  UI[Studio or classic] -->|queries and commands| API[Express]
  API -->|conditional writes| DB[(MongoDB replica set)]
  DB -->|committed changes| Hub[API event hub]
  Hub -->|SSE invalidations| UI
  DB -->|changes and deadlines| Wake[Worker coordinator]
  Wake -->|reserve and enqueue| Queue[(BullMQ)]
  Queue --> Worker[Existing publishing worker]
  Worker -->|claim and project| DB
  Worker -->|post or reply| Meta[Threads]
~~~

### Query and command contract

Use one shared TypeScript DTO definition for the Express serializer, Vite mock and frontend client. Keep Mongoose documents, tokens, container IDs and raw provider errors private. Return UTC ISO timestamps and string IDs. Replace the prototype's broad Post intersection at this boundary. Keep old API shapes for existing callers.

| Interface | Contract |
| --- | --- |
| GET /api/desk | Optional accountId, folder, type, q, day with IANA timeZone, cursor and limit. Default 20, maximum 50. Return compact items, nextCursor, account-scoped folder counts, filtered total and asOf. No upcoming array. |
| GET /api/desk/calendar | Account scope, timeZone and local month. Return day counts for at most 42 visible dates and the next four scheduled summaries. A day click queries the scheduled folder. |
| GET /api/desk/:postId | Scoped detail with post revision, selected account, current execution, most recent confirmed publication and its reply, safe error reason, progress and allowed actions. Include the relevant execution IDs and attempts. |
| POST /api/desk/:postId/actions | Action, expected revision, accountId, applicable execution ID and schedule or editable fields. Return 200 with updated state for synchronous edits, schedule or cancel. Return 202 with execution ID for accepted publish or retry. A legacy reset returns its actual draft or schedule result. |
| POST /api/posts | Preserve draft creation and validation. The new editor requires an explicit active account. Never replay an uncertain create automatically. |
| GET /api/events | Same origin and validated account scope. The client ignores resources that are not visible. Stream versioned ready, invalidate, degraded and reset events. No content or credentials. Mounted without the Studio flag, because classic screens need it. It reveals less than the classic API. |

Validate enums, IDs, cursor shape, dates, timezone, date range and query length (120 characters). Reject malformed requests with 400, disallowed scope with 403, absent records with 404, stale or ineligible writes with 409, unavailable dependencies with 503 before acceptance. Return a safe reason and request ID. Avoid leaking the existence of inaccessible resources. Never use browser-provided permissions or query tokens.

The desk entry point is /studio-v2 during canary. Use a single feature switch for the production entry and keep mock middleware dev-only. Give the API and Vite the same route names and response validation. Reject malformed or out-of-scope cursors. Detail must stay bound to the selected account even if a record moves. For a conflict, return the reason and the current revision only when still authorized.

Use ordered keys (createdAt descending, _id descending) and (scheduledAt ascending, _id ascending) for schedules. Bind opaque cursors to filters and ordering. Keep prior page cursors in the client. Reset on filter change. Use the record ID for selection and fetch detail separately when the selected row moves. Cancel obsolete reads. Search normalized words in content, topic and reply plus exact platform ID. Specify word matching in UI and test Vietnamese diacritics. Reject unbounded regular expressions. Use a Mongo text index with language none or the existing compatible index after inventory. Compare account/status/time/_id and global time/_id indexes with executionStats. Measure counts separately. Avoid per-row execution queries and unbounded joins. Calendar counts represent stored next occurrences. Preserve browser local day boundaries including DST and the configured server TZ.

Folder totals use the account scope. Search, type and date narrow the result count. Attention and in-progress folders can overlap the post folders. Do not add these totals together. Show the pending schedule independently from the previous occurrence's reply. Bind a reply retry to the exact confirmed execution and platform ID. Reject mismatched or superseded targets. Use the execution's original credential and resume only unconfirmed parts.

Use a monotonic integer revision on Post, default zero for preexisting rows. Increment atomically on every relevant write including classic edits, bulk paths, account moves, import updates and worker projections. Check revision, target and lifecycle predicates in the write selector. In a short Mongo transaction reserve the post and create or transition the execution together when both change. Include execution state and attempt guards. Check active credentials again before dispatch. Keep Redis and HTTP calls outside retriable transactions. On ambiguous HTTP failure fetch current detail once. Never automatically resubmit. Preserve current lease and dispatch-attempt guards. Enqueue after commit with the existing stable job ID. A queue failure leaves durable accepted work.

### Browser synchronization

~~~mermaid
sequenceDiagram
  participant B as Workspace
  participant A as API
  participant M as MongoDB
  B->>A: Open scoped stream
  A->>M: Ensure shared watcher is ready
  A-->>B: ready with generation
  B->>A: Read visible snapshot
  M-->>A: Change during read
  A-->>B: invalidate
  A-->>B: Snapshot
  B->>A: One follow-up for dirty resource
  A-->>B: Current snapshot
~~~

The event envelope carries schema version, connection generation, sequence, resource class and optional scoped post ID. Resource classes are list, detail, calendar, accounts and monitoring. A change to an account or schedule marks all affected projections. Merge invalidations by resource and cap tracked IDs at 100 before switching to a single scoped reset. Never send a stale event payload as an authoritative outcome.

Register each client before ready. Use primary majority reads and a ready generation plus per-connection sequence. During a read mark changed resources dirty. Apply only current-generation responses, then drain dirty flags once per resource. Coalesce for 150 ms with a 500 ms maximum wait. Drop duplicates. On a gap, source error, reconnect, scope change or return from a suspended tab, discard the generation, resubscribe and resnapshot. Do not assume Last-Event-ID is replayable across instances. Race-proof the initial read even on an empty collection.

On a generation or sequence gap perform one reset, even if an old snapshot is in flight. On an isolated HTTP read failure retain the last snapshot as stale and offer retry. Never close a healthy stream just to force a reread. Instrument the SSE handshake separately from snapshot requests.

Use one stream owner above routes. Remove request timers in PostsList, JobMonitoring, SchedulerDebug, useScheduler and useDesk, including mocks. Replace PostRow age checks with one local threshold timer. Replace token-refresh busy waiting with a shared in-flight promise. UI debounce, clock display, connection keepalive, infrastructure probes, blocking driver waits, lease renewal and BullMQ internals are permitted only if they do not trigger periodic business reads. Never substitute long polling or repeated reconnect snapshots on healthy links. The worker reconciliation sweep is the only repeating scan.

Watch posts, executions and credential status changes. Observe queue lifecycle using shared BullMQ QueueEvents and Redis ready/error notifications for monitoring. Rebuild queue metrics once on recovery. Do not query on every subscriber heartbeat. Project content and secrets out in the stream pipeline. When a delete or an account move hides the previous owner, reset the trusted audience without sending record identifiers. For an untrusted deployment require an authenticated upstream and server-enforced scope before enabling the workspace. Keep private single-operator deployments within their existing trusted network. Do not expose the stream publicly.

Use text/event-stream, no-store, no compression or proxy buffering, no upgrade header and a proxy read timeout of at least 75 seconds. Send an SSE comment every 20 seconds without touching business data. Bound each client to 64 KiB of pending writes and close on backpressure lasting five seconds. Dispose timers and listeners on disconnect. On transport failure close the old EventSource and retry with randomized exponential delay from 1 to 30 seconds, respecting offline state. Avoid simultaneous native and custom retries. On forbidden access stop and request operator action. Show last sync and disable remote actions while stale. Preserve editor content and offer manual refresh. Never mark live until both watcher and scoped snapshot are healthy.

### Scheduling and recovery

Use the same indexed work selectors for startup, reconnect and targeted recovery. Start watching before reading heads. Buffer a dirty flag while reading. On a watcher gap or invalid token, re-open first, then rebuild. Read durable state and recompute affected heads on a committed change. Coalesce overlapping triggers and use a generation guard against stale reads. No deadline means no timer. For very distant dates split only the local wait, without querying early. At wake, check current time and revision before claiming. Two workers may wake, but only a guarded claim can dispatch.

| Trigger | Work |
| --- | --- |
| Post created, moved, cancelled, deleted, imported or projected | Select earliest unreserved SCHEDULED by scheduledAt and _id. Process due rows only. Use scheduleOccurrences.ts for ONCE, WEEKLY, MONTHLY and DATE_RANGE. |
| New QUEUED or eligible PENDING reply | Ensure one matching queue job after reservation. A queued timestamp alone does not prove the job exists. |
| RUNNING or POSTING lease expiry | Recheck lease ID, attempt and deadline. Reconcile an observed send with its original container. Never create a new send on unknown outcome. |
| Failed reply with commentRetryAt | Wake at that time. Race manual retry through the same conditional transition and retry ceiling. |
| Terminal result without projection marker | Apply the matching attempt once, then mark projected. Recover replies after successful projection. |
| Startup, Redis ready, queue removal/stall, stream reset or repair request | Reconcile missing jobs, overdue schedules, leases, unprojected results and retries. Queue failures must not erase Mongo outcomes. |

Extend EventDrivenScheduler as the worker coordinator. Replace the current five-second lookahead with an eligibility check at the persisted instant. Remove API-side scheduling of scheduler-meta jobs only after both schedulers have parity tests. During cutover, stop the old producers before the consumer. Identify and retire only obsolete wake jobs after reconciliation. Keep post-publishing jobs intact. Worker startup must explicitly select the new mode. A false or missing legacy flag after migration must never select SchedulerService by default.

Add partial indexes for unreserved schedules, lease and comment lease expiry, pending enqueue, projection markers and comment retry deadlines. Use index-supported earliest-key reads per class with a stable _id tiebreaker. Test the update path against its execution plan and write cost before retaining each index.

Use keyset batches of up to 50 records per work class, fair rotation and bounded concurrency. Drain remaining pages on progress. Exclude already reconciled keys within one pass. Ignore writes that only repeat enqueue bookkeeping. Never requeue a waiting job on an age threshold. After a transient enqueue failure use a bounded per-execution retry with jitter, then mark degraded, expose the affected work and resume on dependency recovery or explicit repair. Rebuild on Redis reconnect even if no post changes. The five-minute sweep restores a job lost without a lifecycle signal. Explicit repair stays available. Alert on missing acknowledgements using a single deadline per enqueue attempt. Do not convert that deadline into a recurring scan. Start the next sweep five minutes after the previous one ends, and skip it while the watcher or Redis is down.

Keep concurrency 5, 10 jobs per minute, configured backoff, retry counts and limits. Stop scheduling new claims on watcher loss, drain active work safely and rebuild before resuming. Preserve ambiguous results for review. In the Threads adapter bound each readiness call by the remaining operation deadline, cancel in-flight requests on shutdown, and stop on terminal errors. Preserve the single-send path and current reconciliation logic. Readiness checks are the only repeated external requests. Reevaluate it if a reliable readiness notification becomes available.

### Interaction and verification

| Situation | Operator experience |
| --- | --- |
| Narrow screen or keyboard navigation | List to focused detail dialog to confirmation. Escape restores focus. Announce status changes without moving focus. Pair icons with text. |
| Accepted, queued, running | Show the stage confirmed by persisted state and original account. Keep selection by ID. Expose queue delay separately from provider latency. |
| Confirmed post and failed reply | Keep the platform ID visible. Offer reply retry only when eligible. Never show a second publish action. |
| Unknown outcome or conflict | Explain what to verify, retain unsaved changes and require a fresh decision. No retry for review. |
| Empty, expired account, unavailable source | Offer clear filters, manage accounts or reconnect respectively. Keep import and bulk controls scoped to current selection. |

The following numbers are proposed release targets, not measured performance. Run against a disposable replica set and dedicated Redis with a fake adapter. Record hardware, dataset, versions, command, p50, p95, errors, query plans and memory. Use a fixed seed with 10,000 posts across ten accounts, mixed statuses, 10 streams, 10 desk reads per second and five fixture mutations per second for ten minutes after one minute of warmup. Exclude provider latency and synthetic writes from production throughput claims.

| Check | Pass condition |
| --- | --- |
| Read latency | Warm p95 at most 300 ms for list and detail, 500 ms for calendar and search. No full collection scan on default list or due-work selectors. |
| Freshness | Healthy commit to rendered update p95 at most two seconds. At most two additional reads per visible resource for 100 changes in 100 ms. |
| Idle and failure | After sync, zero browser or API data polls in 15 minutes and at most three worker sweeps. Repeat with link loss and assert reconnect traffic only until ready. No duplicate send in overlapping-worker tests. |
| Resource bounds | Listener count returns to baseline within five seconds of disconnect. Test 100 reconnects and blocked writes. No unbounded per-client queues. |
| Dispatch | Under available worker capacity, no early send and p95 due-to-enqueue at most two seconds. Recovery starts within five seconds of dependency readiness. Measure backlog drain separately. |

The release benchmark exceeds the current 600-second spec-ctx Verify budget. Task 4.2 must set a finite 3,600-second Verify ceiling in spec-ctx.toml before closing that task. Bound the performance runner to 45 minutes, fail on cleanup errors and keep short checks independently bounded. Never shorten the idle observation to fit the runner. Run browser checks with the existing PLAYWRIGHT_CHANNEL setting when the default Chromium binary is unavailable.

Track stream clients, resets, slow disconnects, watcher health, oldest unqueued age, due-to-enqueue latency, lease recoveries, review totals, stale command conflicts and query latency. Use low-cardinality labels. Redact content, secrets, raw requests and provider payloads. Test virtual time for deterministic deadlines and real elapsed time for the release workload. Use query instrumentation and network counts to catch timer loops that static searches miss.

## Risks / Trade-offs

- [MongoDB change streams](https://www.mongodb.com/docs/manual/changestreams/) require a replica set or sharded deployment. A one-member development replica set offers no failover. Production needs a tested failover plan, sufficient oplog history and connection pool headroom.
- [SSE](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events) uses persistent connections. Test real nginx buffering and prefer HTTP/2 at the browser edge. Limit one subscription per workspace and avoid a watcher per browser.
- Event loss can delay delivery until a recognized recovery trigger. Keep a scoped, audited manual repair action with a dry-run count. It must invoke existing claims and reconciliation, never a direct send.
- Older open changes reference both scheduler modes. Preserve both contracts until cutover, then remove timer startup. Keep their task evidence and archive decisions separate.

## Migration Plan

1. Rehearse with an isolated replica set, a unique database and dedicated Redis. Keep the current standalone test runner usable. No automatic conversion of existing volumes. If a deployment with data appears before cutover, audit its MongoDB version, topology, member DNS, access model and backup restore first.
2. Ship additive indexes, revisions, conditional commands and desk reads. Compare fixture results to classic endpoints. Verify classic writes update revisions. Keep the current UI default.
3. Enable streams and nginx support. Deploy the coordinator in observation-only mode on isolated data. Compare expected due IDs with both scheduler paths. Disable all sends in shadow tests.
4. Pause command intake, drain old workers and record queue IDs, unresolved executions and next deadlines. Disable legacy wake producers. Start one new scheduler generation, reconcile, test readiness and resume intake. Handle existing BullMQ payloads through the legacy acceptance guard. Never discard queue contents.
5. Enable Studio for a canary and retain classic navigation. Promote after idle, load, fault and accessibility checks. Block deployment if topology, scope enforcement or recovery checks fail.
6. On failure disable the new UI, stop intake and drain the new generation. Keep additive fields and indexes. Restore the last compatible release with event scheduling explicitly enabled, reconcile before reopening and record any temporary legacy recovery scans. Never enable a hidden runtime polling fallback. Require operational approval for production changes.
