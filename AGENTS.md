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
| Queues | `apps/backend/src/queue/` | BullMQ queues and scheduler state in Redis |
| Worker entry | `apps/backend/src/worker.ts` | Publishing jobs, retries, and scheduler startup |
| Platform adapters | `apps/backend/src/adapters/` | Threads API calls and media handling |
| Frontend | `apps/frontend/src/` | React 19, Vite, Tailwind, and Radix UI |
| API client | `apps/frontend/src/lib/api.ts` | Frontend HTTP calls and response types |
| Frontend state | `apps/frontend/src/hooks/`, `apps/frontend/src/context/` | Request state and account selection |
| Tests | `apps/backend/tests/integration/` | Post service and event scheduler tests |

The Express API and the BullMQ worker run as separate processes. MongoDB stores the application data. Redis stores the queues and the scheduler state.

## Before you change code

1. Check the working tree and the files that the task touches.
2. Read the implementation section of `BUSINESS_FEATURES.md` that applies to the task.
3. Read `ARCHITECTURE.md` when the task touches scheduling, publishing, infrastructure, or recovery.
4. Compare the documented behavior with the current code, package scripts, and configuration.
5. Trace each affected request through the frontend client, routes, services, models, queues, and worker as needed.

- The documentation is context, not truth. Some commands, ports, and feature claims in it do not match the code.
- Read `react-use.md` before you change imports or behavior that depend on `react-use`.
- Read the applicable files in `.agents/skills/` when the task needs guidance on React performance, component architecture, or UI review.

## Implementation rules

- Follow the conventions of each file that you change.
- In the backend, keep the `.js` extension on relative imports. The compiled ES modules need it.
- Keep business logic in the existing services.
- Keep Threads HTTP behavior in the adapters.
- In the frontend, reuse the hooks, the account context, the API client, and the components in `components/ui/`.
- Do not make network calls during component rendering.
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
- When you change shared scheduling behavior, check both `EventDrivenScheduler.ts` and `SchedulerService.ts`.
- `worker.ts` selects the event scheduler only when `USE_EVENT_DRIVEN_SCHEDULER` equals `"true"`. Any other value selects the polling scheduler.
- Do not assume that the event scheduler is active.
- Keep the selected account from the request through the stored post, the job data, and the credential lookup.
- Handle comment retries separately from post publishing.
- A comment failure must not cause a published post to publish again.
- Check `threadsPostId` before you change recovery or retry behavior.
- Read the actual idempotency checks before you rely on them. The publishing path in `worker.ts` skips several checks and execution locks.
- Do not claim exactly-once publishing because `IdempotencyService.ts` exists.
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
| Run the backend tests once | `npm run test:run --workspace=@thread-auto-post/backend` |
| Run one test file | `npm run test:run --workspace=@thread-auto-post/backend -- tests/integration/PostService.test.ts` |

- `npm run dev` starts the workspace `dev` scripts. It does not start the publishing worker.
- The root package has no test script. The backend has no lint script. The frontend has no test script.
- Use the workspace scripts. Do not use the test commands in older documentation until you check them.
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
- Run these tests only against a disposable MongoDB database and a separate Redis instance.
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
- Use `npm run test:integration:isolated` for integration tests. It uses a disposable database name and a dedicated Redis container.
- Record reproducible CLI issues in `docs/spec-ctx-bugs.md`.
