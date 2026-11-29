# Threads Auto-Post product roadmap

The first target is a dependable publishing workflow for an operator managing several Threads accounts. Measure successful publication, wrong-account incidents, duplicate posts, and the time it takes an operator to recover a failed run. Collect initial measurements in staging before setting service-level targets.

| Priority | Outcome | Scope and acceptance criteria |
| --- | --- | --- |
| P0 · Publishing reliability | Operators can trust a scheduled run and recover ambiguous results | Give each occurrence a durable identity shared by the API, worker, and both schedulers. Prevent duplicate execution for overlapping requests. Preserve the platform identifier and reconcile a timeout or crash after the platform accepts a post. Test simultaneous requests, restarts between external publish and database save, and comment-only retries against a fake Threads API. |
| P0 · Deployment and account safety | The service can be deployed and operated with predictable access | Fix Compose health probes to use container ports and give BullMQ a Redis policy that preserves queue keys. Add app authentication and account-level authorization before a shared rollout. Verify dependency health, cross-account isolation, OAuth callback integrity, and that credential values stay out of responses and logs. |
| P1 · Scheduling clarity | Operators can predict when each post will run | Define timezone and missed-run behavior once for both schedulers. Cover weekly and monthly boundaries, date-range expiry, retry, and cancel-vs-dispatch races. Show next execution, timezone, account, attempt count, and actionable error state in the UI. |
| P1 · Reliable Excel import | An operator can review a batch and safely retry an import | Preserve the Vietnamese headers, validate rows with actionable previews, and report accepted, skipped, and rejected rows. Test duplicate detection, large workbooks, partial write failures, and repeat imports. |
| P2 · Team workflows | Operators can plan and review campaigns across accounts | Use a limited pilot to validate demand for a calendar, approvals, and audit history. Prioritize the feature that saves the most operator time without increasing wrong-account or duplicate publishes. |

Start with the publishing reliability and deployment work together. The current PR covers draft creation, edit integrity, cancellation, bulk delete, and retry eligibility. It does not validate live OAuth or publishing. Run the controlled staging pilot after the P0 acceptance checks pass.

Capture each roadmap increment as an OpenSpec change. Link its requirements, scenarios, code, and tests by ID. Use the ledger's Verify evidence to decide when an increment is ready for review.
