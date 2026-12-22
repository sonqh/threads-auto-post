# Agent Instructions

These rules apply to the whole repository.

## Scope and communication

- Reply to Son in the language of his prompt. Keep technical terms in English when that is clearer.
- Write repository documentation in English, unless Son asks for another language.
- Do not write or update documentation unless Son asks for it.
- Do not write or suggest example code or integration code.
- Finish the implementation work that Son authorizes.
- Make routine decisions that you can reverse without asking again.
- Ask when missing information changes the scope, the architecture, compatibility, or what is authorized.
- Keep each change focused on the task.
- Do not add unrelated refactors, dependencies, abstractions, or agents.
- Keep the changes that Son already made in the working tree.

## Project context

Threads Auto-Post manages posts, Excel imports, account credentials, schedules, publishing, and comment retries for Meta Threads. The repository uses npm workspaces and Turborepo. Both applications use TypeScript and ES modules.

| Area | Location | Responsibility |
| --- | --- | --- |
| API entry | `apps/backend/src/index.ts` | Express server and route registration |
| API routes | `apps/backend/src/routes/` | HTTP requests and responses |
| Business logic | `apps/backend/src/services/` | Posts, schedules, imports, credentials, and monitoring |
| Persistence | `apps/backend/src/models/` | Mongoose schemas and indexes |
| Queues | `apps/backend/src/queue/` | BullMQ queue and its limits |
| Worker entry | `apps/backend/src/worker.ts` | Publishing jobs, startup checks, and shutdown |
| Scheduling | `apps/backend/src/services/WorkCoordinator.ts` | Deadlines, recovery, and the reconciliation sweep |
| Platform adapters | `apps/backend/src/adapters/` | Threads API calls and media handling |
| Frontend | `apps/frontend/src/` | React 19, Vite, Tailwind, and Radix UI |
| API client | `apps/frontend/src/lib/api.ts` | Frontend HTTP calls and response types |
| Studio | `apps/frontend/src/studio-v2/` | Second workspace at `/studio-v2` |
| Live updates | `apps/frontend/src/live/` | Event stream client for all screens |
| Mock API | `apps/frontend/mock/` | Sample data for `npm run dev:mock` and the browser tests |
| Shared types | `shared/` | Types that the API and the frontend share |
| Frontend state | `apps/frontend/src/hooks/`, `apps/frontend/src/context/` | Request state and account selection |
| Backend tests | `apps/backend/tests/` | `integration/` for services, `studio/` for events and recovery, `performance/` for load |
| Browser tests | `apps/frontend/tests/` | UI tests against the mock API |

The Express API and the BullMQ worker run as separate processes. MongoDB stores the application data and every deadline. It must run as a replica set, because both processes read change streams. Redis stores only the queue.

## Before you change code

1. Check the working tree and the files that the task touches.
2. Read the section of `BUSINESS_FEATURES.md` that applies to the task.
3. Read `ARCHITECTURE.md` when the task touches scheduling, publishing, infrastructure, or recovery.
4. Compare the documented behavior with the current code, package scripts, and configuration.
5. Trace each affected request through the frontend client, routes, services, models, queues, and worker as needed.

- The documentation is context, not truth. The code decides when they differ.
- Read `react-use.md` before you change imports or behavior that depend on `react-use`.
- Read the applicable files in `.agents/skills/` when the task needs guidance on React performance, component architecture, or UI review.

## Implementation rules

- Follow the conventions of each file that you change.
- In the backend, keep the `.js` extension on relative imports. The compiled ES modules need it.
- Keep business logic in the existing services.
- Keep Threads HTTP behavior in the adapters.
- In the frontend, reuse the hooks, the account context, the API client, and the components in `components/ui/`.
- Do not make network calls during component rendering.
- Do not add polling. Register reads with `useLiveResource`, so they run again when the event stream reports a change.
- When you change `/api/desk`, change the mock in the same task. `contract.studio.ts` compares them.
- Keep the existing UI language, unless the task includes copy changes.
- When the task changes an API contract, update all affected callers and types in the same change.
- Check the affected types in both `apps/frontend/src/types.ts` and `apps/frontend/src/lib/api.ts`.
- Reject invalid request inputs at the backend boundary.
- Type new untyped errors as `unknown`. Narrow a value before you read its fields.
- Do not add `any` types or suppressed checks when a concrete type can describe the data.
- Change dependencies only when the task needs it. Use npm and update `package-lock.json` when dependencies change.

## Scheduling and publishing

- Keep the post states: `DRAFT`, `SCHEDULED`, `PUBLISHING`, `PUBLISHED`, and `FAILED`.
- Keep the schedule patterns: `ONCE`, `WEEKLY`, `MONTHLY`, and `DATE_RANGE`.
- Keep post status, scheduled time, queue jobs, cancellation, and recurring runs consistent on every affected path.
- `WorkCoordinator.ts` is the only scheduler. Do not add a second one, and do not add delayed jobs for scheduled posts.
- A write to a post or an execution wakes the worker through the change stream. Do not notify the scheduler from a service.
- The worker refuses to start when `USE_EVENT_DRIVEN_SCHEDULER` has a value other than `"true"`.
- Keep the five-minute sweep. It is the only repeating read of business data.
- Keep the selected account from the request through the stored post, the job data, and the credential lookup.
- Handle comment retries separately from post publishing.
- A comment failure must not cause a published post to publish again.
- `PublishingService.ts` protects a send with a claim on the `PublishingExecution` and with `sendStartedAt`. Never send again after `sendStartedAt` is stored.
- An uncertain send ends in review. Do not add an automatic retry for it.
- `IdempotencyService.ts` is not part of the publishing path. Do not rely on its locks or its duplicate check.
- Do not claim exactly-once publishing. Threads offers no safe way to repeat a publish request.
- `publishPost` and `publishComment` in `ThreadsAdapter.ts` have no callers and can repeat a send. Do not use them.
- Keep the configured concurrency, retry attempts, backoff, and rate limits, unless the task requires a change.
- Check the current Threads API quotas before you increase publishing throughput.
- Before you change date handling, trace browser local time, ISO serialization, and the server timezone.
- Keep the configured `TZ`, unless the task includes a timezone change.
- When you change imports, keep the Vietnamese Excel headers and the existing cell normalization.

## Commands and verification

Run these commands from the repository root. Install dependencies with `npm ci` when needed and permitted.

| Purpose | Command |
| --- | --- |
| Start the API | `npm run dev:backend` |
| Start the worker | `npm run dev:worker` |
| Start the frontend | `npm run dev:frontend` |
| Build the backend | `npm run build --workspace=@thread-auto-post/backend` |
| Build the frontend | `npm run build --workspace=@thread-auto-post/frontend` |
| Lint the frontend | `npm run lint --workspace=@thread-auto-post/frontend` |
| Run the integration tests | `npm run test:integration:isolated` |
| Run one integration test file | `npm run test:integration:isolated -- tests/integration/PostService.test.ts` |
| Run the Studio, scheduling, and recovery tests | `npm run test:studio:isolated` |
| Run one Studio test file | `npm run test:studio:isolated -- tests/studio/events.studio.ts` |
| Run the browser tests | `npm run test:browser --workspace=@thread-auto-post/frontend` |
| Measure load and idle behavior | `npm run test:studio:performance` |

- `npm run dev` starts the workspace `dev` scripts. It does not start the publishing worker.
- The root package has no `test` script. The backend has no lint script.
- Set `PLAYWRIGHT_CHANNEL=chrome` for the browser and performance tests when Playwright has no Chromium of its own.
- The performance run needs a build first and takes about 17 minutes. Do not run other heavy work at the same time.
- Read `docker-compose.yml` before you connect local processes to container services. The host ports differ from the container ports.
- Run the checks that fit the changed workspace and behavior.
- For a UI change, inspect the affected flow in a browser when one is available.
- For a behavior change, add focused regression tests when they give useful coverage inside the authorized scope.
- For a documentation-only change, check the instructions, file paths, and commands. Then run `git diff --check`.
- Report each check that fails or cannot run.
- Do not claim runtime verification from static inspection or a successful build.

## Test isolation and external actions

- Read `apps/backend/tests/integration/setup.ts` before you run integration tests.
- Its cleanup deletes MongoDB records, obliterates the queues, and runs Redis `FLUSHDB`.
- Use the isolated scripts. They start disposable containers and remove them at the end.
- If you run `test:run` directly, use only a disposable MongoDB database and a separate Redis instance.
- `.env.test` alone does not isolate the tests. The Redis configuration has no database selector.
- The configuration modules can load `.env` before the test setup loads `.env.test`.
- Check the effective test targets before any destructive cleanup runs.
- Do not start a worker against existing queues as a routine check. It can publish pending posts.
- Do not publish posts, send comments, or change live credentials without explicit authorization for that action.
- Do not run recovery or import scripts against existing data, unless the task authorizes those changes.
- Keep tokens, client secrets, and credentials out of logs, commits, and responses.
- Do not commit real `.env` values.
- Do not replace existing credentials during setup.
- Do not merge or deploy without explicit authorization.

## Commits

- Complete the scope and pass its required checks before you commit.
- Create one local commit for each completed scope before you start the next scope or report completion.
- Include the implementation, tests, and other files that the scope needs. Keep unrelated changes in the working tree or index.
- Check the commit diff before you commit. If a file contains changes from multiple scopes, stage only the relevant hunks.
- Write a commit message that describes the outcome. Include the commit hash in the completion report.
- Get Son's permission before you push or rewrite Git history.

## Completion report

- Start with the result and the changed behavior.
- Link the relevant files.
- State what you verified and which checks you ran.
- Separate verified facts, inferences, and unknowns when they affect the conclusion.
- Name the remaining blockers and the limits of your verification.
- For a repository or PR review, include the reviewed commit.
- For each finding, state the problem, the impact, and the fix you propose.

## Spec-driven development

- Install the pinned `spec-ctx` CLI with the root `npm ci`.
- Run `npm exec -- specctx status` to inspect OpenSpec changes and select the next task. Use `npm exec -- specctx task start <task>` to load its requirements and verification command.
- Give changes stable requirement and scenario IDs. Link implementation and tests to those IDs. Record a successful Verify command with `npm exec -- specctx task done <task>` and keep its evidence under `.ctx/evidence/`.
- Run `npm exec -- specctx gate --strict` before requesting review. It uses the pinned OpenSpec release in `spec-ctx.toml`.
- Record reproducible CLI issues in `docs/spec-ctx-bugs.md`.
