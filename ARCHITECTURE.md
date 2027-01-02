# Architecture

This guide is for developers who change or operate Threads Auto-Post. It explains how the parts work together and where to look when something fails. For installation and daily use, read the [README](./README.md).

## Overview

```mermaid
flowchart LR
    ui["React UI"] -->|"HTTP /api"| api["API<br/>index.ts"]
    api -->|"events (SSE)"| ui
    api -->|"read and write"| mongo[("MongoDB<br/>replica set")]
    mongo -->|"change stream"| api
    mongo -->|"change stream"| worker["Worker<br/>worker.ts"]
    api -->|"add jobs"| redis[("Redis<br/>BullMQ")]
    worker <-->|"add and run jobs"| redis
    worker -->|"read and write"| mongo
    worker -->|"publish"| threads["Threads API"]
```

| Part | Responsibility |
| --- | --- |
| UI | React 19 and Vite. The classic screens are at `/`. Studio is at `/studio-v2`. |
| API | Serves the HTTP routes and the event stream. It accepts work but never publishes. |
| Worker | Finds due work, publishes posts and comments, and recovers interrupted work. |
| MongoDB | Holds all durable state: posts, accounts, deadlines, and delivery results. |
| Redis | Holds the BullMQ job queue. The worker can rebuild lost jobs from MongoDB. |

The API and the worker are separate processes. They share code but no memory. They learn about each other's changes from MongoDB and Redis.

Three rules explain most of the design:

1. **MongoDB is the source of truth.** A queue job is only a request to look at a stored record.
2. **Changes start the work.** The UI and the API do not poll. The worker has one repeating read, a sweep every five minutes.
3. **An uncertain send is never repeated.** A person checks it on Threads.

## Data model

**Post** ([Post.ts](./apps/backend/src/models/Post.ts)) holds the content, the account, the schedule, and the status that the UI shows. `revision` lets the server refuse an edit that is based on old data.

**PublishingExecution** ([PublishingExecution.ts](./apps/backend/src/models/PublishingExecution.ts)) holds one accepted request to publish one post. It keeps a copy of the content, so a later edit cannot change what the worker sends. It also records the Threads container, the start of the send, and the result. The comment has its own state in the same record.

**ThreadsCredential** ([ThreadsCredential.ts](./apps/backend/src/models/ThreadsCredential.ts)) holds the accounts, their tokens, and the date of the next renewal. The tokens and client secrets are encrypted with AES-256-GCM. The key is `CREDENTIALS_KEY`. API answers contain only the public fields of an account.

**OperatorSession** ([OperatorSession.ts](./apps/backend/src/models/OperatorSession.ts)) holds the open sign-ins. MongoDB removes them when they end.

Post status:

```mermaid
stateDiagram-v2
    DRAFT --> SCHEDULED: schedule
    SCHEDULED --> DRAFT: cancel
    DRAFT --> PUBLISHING: publish now
    SCHEDULED --> PUBLISHING: due
    PUBLISHING --> PUBLISHED: confirmed
    PUBLISHING --> SCHEDULED: confirmed, and the schedule has a next date
    PUBLISHING --> FAILED: failed or uncertain
    FAILED --> PUBLISHING: retry
```

An uncertain result has the status `FAILED` with `publishingNeedsReview`. The app refuses to retry it.

Execution state: `QUEUED`, `RUNNING`, then `SUCCEEDED`, `FAILED`, `REVIEW`, or `CANCELLED`.

## From schedule to Threads

1. The API stores the post with the status `SCHEDULED` and a `scheduledAt` date. It creates no delayed job.
2. The change stream tells the worker that a post changed. The worker reads the earliest deadline and sets one timer for it.
3. When the timer ends, the worker creates a `PublishingExecution` for each due post and adds a job to the `post-publishing` queue.
4. A job handler claims the execution with a conditional write. Only one handler can hold the claim. The claim ends after 15 minutes if the process stops.
5. The handler creates a Threads container and waits until Threads has prepared the media.
6. The handler stores `sendStartedAt`, then sends the publish request once.
7. The handler stores the result and copies it to the post. For a recurring schedule, it also stores the next date.
8. If the post has a comment, a separate job publishes it as a reply.

"Publish now" starts at step 3 and runs in the API. The worker continues from step 4.

### If the result is uncertain

Threads can publish a post while its answer is lost. After `sendStartedAt` is stored, the worker never sends the same container again. It asks Threads for the state of the container and then stores one of these results:

- `FAILED` when Threads reports that the container expired or has an error. You can retry it.
- `REVIEW` in all other cases. The status answer of Threads has no post ID, so the worker cannot confirm the post by itself. Check the account on Threads.

This protects against repeated posts. It does not guarantee exactly one delivery, because Threads offers no way to make a publish request safe to repeat.

[IdempotencyService.ts](./apps/backend/src/services/IdempotencyService.ts) is not part of this path. Do not rely on its locks or its duplicate check.

### Comments

A comment failure never changes a published post. The worker splits a long comment into parts and waits 30 seconds between them. A retry continues with the first part that Threads did not confirm. `COMMENT_MAX_RETRIES` limits the retries. An uncertain part goes to review, like a post.

### Limits

[limits.ts](./apps/backend/src/queue/limits.ts) sets five jobs at a time and ten jobs per minute. A post job has three attempts with exponential backoff. Check the current Threads quota before you raise these values.

## Scheduling and recovery

[WorkCoordinator.ts](./apps/backend/src/services/WorkCoordinator.ts) is the only scheduler. It runs in the worker and looks for these kinds of due work:

| Work | Deadline |
| --- | --- |
| Scheduled post | `scheduledAt` |
| Accepted request without a queue job | 2 seconds after the last write |
| Interrupted publish or comment | End of the claim |
| Result that is not yet copied to the post | 5 seconds |
| Comment retry | `commentRetryAt` |
| Token renewal | `refreshAt` |

It reads MongoDB only when one of these events occurs:

- A post, an execution, or an account changed.
- The timer for the earliest deadline ended.
- The change stream opened again.
- Redis returned, or it lost or stalled a job.
- Five minutes passed. This sweep repairs a loss that no signal reported.

The worker reads 50 rows of each kind at a time and in turn, so a long list of one kind cannot block the others. A row that fails gets five more attempts within about a minute. Then it waits for the next event or sweep.

After a restart, the worker reads the stored state and continues. Overdue posts publish immediately, within the job limits.

### Token renewal

[ThreadsService.ts](./apps/backend/src/services/ThreadsService.ts) renews a token 10 days before it expires. Threads renews only a token that still works, so the old token has to be valid. A renewal never delays a due post.

After a temporary failure the worker tries again in an hour. After a refusal it tries again in a day. The account stays active until the token expires. Then its status becomes `EXPIRED`, and the operator has to enter a new token. A token that the operator enters during a renewal is kept.

### Recurring schedules and time zones

[scheduleOccurrences.ts](./apps/backend/src/services/scheduleOccurrences.ts) calculates the next date for `WEEKLY`, `MONTHLY`, and `DATE_RANGE`. It uses the time zone in the schedule. When the schedule has none, it uses the time zone of the server (`TZ`). Stored dates are UTC. Dates that passed while the worker was away do not each get a post. The overdue post publishes once, and the next date is in the future.

## Live updates

1. [ChangeSource.ts](./apps/backend/src/services/ChangeSource.ts) opens one MongoDB change stream for each process. MongoDB removes content and tokens before the change leaves the database.
2. [WorkspaceEvents.ts](./apps/backend/src/services/WorkspaceEvents.ts) groups changes for 150 to 500 ms and sends them to the browser at `GET /api/events`. An event says which kind of data changed. It never contains the data.
3. [WorkspaceStream.ts](./apps/frontend/src/live/WorkspaceStream.ts) reads the affected data again through the normal API. A hidden tab waits until you return to it.

A deleted post or a post that moves to another account makes every open page read all its data once.

When the stream ends, the page keeps its data and shows that it can be old. It connects again after a delay that grows to 30 seconds. After each connection it reads the visible data once. It does not poll while it waits.

The nginx configuration of the frontend turns off buffering for `/api/events`. A different proxy must do the same.

## Sign-in

[session.ts](./apps/backend/src/routes/session.ts) protects every route under `/api`. `/health` and `/ready` stay open for the health checks.

1. `POST /api/session` compares the password with `OPERATOR_PASSWORD` and sets a cookie for 14 days. Scripts in the page cannot read the cookie.
2. MongoDB stores only a keyed hash of the session, not the cookie value. The password is the key, so a new password ends every session.
3. The API refuses requests that the browser sends from another site or port.
4. When a request gets `401`, [SessionGate.tsx](./apps/frontend/src/session/SessionGate.tsx) asks for the password above the open page. Text that is not saved stays.

Five wrong passwords within a minute block new sign-ins for everyone for a short time. The API cannot trust the client address, so the limit is not for each client. Each API process counts on its own.

## Studio

Studio uses its own API at `/api/desk`. The API provides it only when `STUDIO_TRUSTED_OPERATOR=true`. Studio uses the same sign-in. It shows only accounts that belong to the configured operator (`ADMIN_USER_ID`, default `admin`).

Each action sends the `revision` that the user saw. The server answers with a conflict if the post changed after that, and Studio keeps the text that the user typed. Database writes run in a transaction, and queue jobs start only after it commits.

## API

| Path | Purpose |
| --- | --- |
| `/api/session` | Sign in, check the session, and sign out |
| `/api/posts` | Create, edit, schedule, cancel, publish, retry, bulk actions |
| `/api/posts/monitoring/*` | Queue health, statistics, and recent jobs |
| `/api/excel` | Duplicate check, import, and bulk deletion |
| `/api/credentials` | Accounts. Accepts tokens but never returns them. |
| `/api/content/suggestions` | Optional draft suggestions. Needs the `CONTENT_LLM_*` keys. |
| `/api/desk` | Studio |
| `/api/events` | Event stream |
| `/health` | The API process runs |
| `/ready` | The API can do its work |

`/api/accounts` is an older account API. The UI uses `/api/credentials`.

The [routes directory](./apps/backend/src/routes/) has the full list of endpoints.

## Operations

### Startup

The API does not start without `OPERATOR_PASSWORD`. The API and the worker do not start without a valid `CREDENTIALS_KEY`, or when the key cannot read a stored token. At the first start, they encrypt tokens that an older release stored.

The worker checks its environment before it schedules or sends anything. It also stops with an explanation in these cases:

- MongoDB is not a replica set or has no writable primary.
- A worker from an older release is still connected to the queue.
- `USE_EVENT_DRIVEN_SCHEDULER` is set to a value other than `true`. The polling scheduler no longer exists.

In Docker, PM2 starts the process again and waits longer after each failure.

### Health

`/health` says that the process runs. `/ready` returns `200` when MongoDB is connected and the change stream is open, and `503` with a suggested action when they are not. `queue` in the answer shows the state of Redis. A Redis failure does not change the status code, because the app can still show and store posts.

The API answers on its own port. The worker answers on `127.0.0.1:3003`. The Docker health check uses both.

### Shutdown

On `SIGTERM` the worker takes no new work and lets an active send finish. Work that it did not send goes back to the queue for the next worker. If MongoDB or Redis is gone, the worker waits for active jobs, then five more seconds, and exits with code 1. It never needs more than 45 seconds. PM2 stops it by force after 50 seconds, and Docker after 60.

### What happens during a failure

| Failure | Effect | Recovery |
| --- | --- | --- |
| Redis is away | New requests stay in MongoDB. Nothing publishes. | The worker adds the missing jobs when Redis returns. |
| MongoDB is away | Nothing publishes and pages show old data. | Both processes open the change stream again and read the stored state. |
| Worker stops before a send | The post waits. | The next worker continues with the same container. After a crash this can take 15 minutes, until the claim ends. |
| Worker stops during a send | The result is unknown. | When the claim ends, a worker checks the container. The post usually needs a review. |
| A token cannot be renewed | Posts continue until the token expires. The UI names the account. | The worker tries again. Enter a new token if it continues. |
| Threads refuses the post | The post is `FAILED`. | Correct the cause and retry. |

## Troubleshooting

**A scheduled post did not publish.**

1. Check that the worker runs: `curl http://127.0.0.1:3003/ready`. In Docker, run `docker exec threads-backend curl -s http://localhost:3003/ready`.
2. If `events` is `false`, MongoDB is not a replica set or has no primary. Read the worker log.
3. If `queue` is `false`, check `REDIS_HOST`, `REDIS_PORT`, and `REDIS_PASSWORD`.
4. If both are `true`, open the post. Its status, error, and account show the cause. Check that the account is active.

**The worker stops immediately.** The last line of its log gives the reason and the correction. Read [Startup](#startup).

**The host cannot connect to MongoDB in Docker, but the containers can.** The replica set announces the address `mongodb:27017`, which the host does not know. Add `directConnection=true` to `MONGODB_URI`.

**A post needs review.** Look for it on Threads. The app does not send it again.

**A post from an older release stays in `PUBLISHING`.** Run `npm run cleanup-stuck-posts`. The script handles only posts without an execution. The worker manages all others.

**A page does not say "Live".** Check `http://localhost:3001/ready`. If the API is ready, check that the proxy does not buffer `/api/events`.

Logs: `docker logs threads-backend`, or `apps/backend/logs/` for the PM2 files.

## Tests

| Suite | What it covers | Services |
| --- | --- | --- |
| `npm run test:integration:isolated` | Services, routes, and Excel import | Disposable MongoDB and Redis |
| `npm run test:studio:isolated` | Change streams, scheduling, recovery, transactions, and release changes | Disposable replica set and Redis |
| `npm run test:browser -w apps/frontend` | UI in a real browser | Mock API |
| `npm run test:studio:performance` | Load for 10 minutes and an idle window of 15 minutes, with the built processes | Disposable containers |

All suites replace the Threads API with a fake. No suite proves that Threads accepts a post. The performance run writes its numbers to `.ctx/reports/deliver-studio-without-polling/`.

Never run the integration tests against a database or Redis that you want to keep. Their cleanup deletes all data.

## Source map

| Location | Content |
| --- | --- |
| `apps/backend/src/routes/` | HTTP routes |
| `apps/backend/src/services/` | Business logic, scheduling, recovery, and events |
| `apps/backend/src/adapters/` | Requests to Threads |
| `apps/backend/src/models/` | Mongoose schemas and indexes |
| `apps/backend/src/queue/` | Queue and its limits |
| `apps/frontend/src/components/`, `hooks/`, `pages/` | Classic screens |
| `apps/frontend/src/studio-v2/` | Studio |
| `apps/frontend/src/live/` | Event stream client |
| `apps/frontend/mock/` | Mock API for `npm run dev:mock` and the browser tests |
| `shared/` | Types that the API and the UI share |
