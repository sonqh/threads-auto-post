# Deliver Threads Studio without background polling

## Why

Studio v2 shows a post and its reply separately, but only the mock server supports its workflow. Operators need confirmed outcomes and timely schedules even when a browser disconnects or a queue loses jobs.

## What Changes

- Deliver the Studio v2 list and detail workflow on production services, with account scope, bounded queries, calendar dates, delivery progress and safe actions.
- Use one server-sent event stream per open workspace. Remove recurring data requests from Studio, classic Posts, progress hooks and monitoring. Show stale state during outages.
- Replace timed scheduler scans and worker recovery scans with committed changes, exact deadlines, bounded recovery on startup or reconnect and one five-minute reconciliation sweep. Keep the existing execution claims, rate limits and separate reply processing.
- **BREAKING** Require a change-stream-capable MongoDB deployment for the new operating mode. Migrate the Compose configuration and retire the polling scheduler after a controlled cutover. Preserve legacy behavior only in the previous release during migration.
- Keep bounded Meta container readiness checks isolated in the adapter. Measure latency, resource use, reconnect behavior and idle traffic before promotion.

## Capabilities

### New Capabilities

- `studio-desk`: Account-scoped reads, conditional actions and accessible delivery details.
- `workspace-events`: Live updates, failure visibility, bounded resource use and a ban on data polling in browsers and the API.
- `deadline-dispatch`: Durable wake-ups for schedules, publishing recovery and reply retries.

### Modified Capabilities

None in the main spec tree. Active publishing and operator changes remain independent. Their guarantees carry forward. Both existing scheduler paths must retain the same execution contract during transition. The final runtime retires the legacy timer.

## Impact

The change affects React, the Express API, Mongoose indexes, both scheduler paths, worker recovery, the Vite mock, nginx, Compose, PM2 and isolated tests. It introduces no additional broker. Existing Excel, bulk, credentials and monitoring workflows remain reachable. Redesigning those tools, adding a distributed event log and raising publishing throughput are out of scope.
