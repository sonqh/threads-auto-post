# Tasks

## 0. Operator workflow

- [x] 0.1 Fix local calendar dates, require explicit account targets, and scope bulk actions to visible posts. Verify account distribution and reject direct publication status changes. [REQ-UX-001] [REQ-UX-002] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`
- [x] 0.2 Simplify Posts on desktop and mobile, add actionable empty and error states, and make the editor and scheduler accessible. Add Excel review and draft preview. [REQ-UX-003] [REQ-UX-004] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`

## 1. Publishing workflow

- [x] 1.1 Persist and atomically claim publishing executions. Cover duplicate enqueue, lost enqueue, and ambiguous Meta responses with a fake Threads API. [REQ-PUB-001] Verify: `npm run build -w apps/backend && npm run test:integration:isolated`
- [x] 1.2 Move Publish Now and both schedulers to the execution path. Verify existing queue payloads, cancellation before dispatch, and repeated schedule occurrences. Update the frontend for the accepted response and account errors. [REQ-PUB-001] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`
- [x] 1.3 Persist per-part comment progress and display independent comment recovery. Verify that retry resumes from the last confirmed part on the original platform post. [REQ-PUB-002] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`
- [x] 1.4 Guard reserved publishing content against concurrent edits and keep older ambiguous posts in review. Verify that terminal results belong to the dispatch attempt that produced them. [REQ-PUB-001] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`
- [x] 1.5 Show overdue enqueue and review counts in Control Center, including during a Redis outage. [REQ-PUB-001] [REQ-UX-003] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`

## 2. Content draft MVP

- [x] 2.1 Add a bounded suggestion API with an injectable provider. Validate the brief, language, and generated text. Cover timeouts, invalid output, and the absence of draft and publishing writes. [REQ-DRAFT-001] Verify: `npm run build -w apps/backend && npm run test:integration:isolated`
- [x] 2.2 Add generation, review, and explicit save to the existing editor. Exercise generate, edit, save, and provider failure in the browser with a fake response. [REQ-DRAFT-001] Verify: `npm run build -w apps/frontend && npm run lint -w apps/frontend`

## 3. Regression verification

- [x] 3.1 Keep repeatable browser and HTTP regression tests for the operator scenarios and explicit draft save. [REQ-UX-001] [REQ-UX-002] [REQ-UX-003] [REQ-UX-004] [REQ-DRAFT-001] Verify: `npm run build -w apps/frontend && npm run lint -w apps/frontend && npm run test:browser -w apps/frontend && npm run test:integration:isolated`
