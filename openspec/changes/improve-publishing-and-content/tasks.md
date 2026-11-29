# Tasks

## 1. Publishing workflow

- [ ] 1.1 Persist and atomically claim publishing executions. Cover duplicate enqueue, lost enqueue, and ambiguous Meta responses with a fake Threads API. [REQ-PUB-001] Verify: `npm run build -w apps/backend && npm run test:integration:isolated`
- [ ] 1.2 Move Publish Now and both schedulers to the execution path. Verify existing queue payloads, cancellation before dispatch, and repeated schedule occurrences. Update the frontend for the accepted response and account errors. [REQ-PUB-001] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`
- [ ] 1.3 Persist per-part comment progress and display independent comment recovery. Verify that retry resumes from the last confirmed part on the original platform post. [REQ-PUB-002] Verify: `npm run build --workspaces && npm run lint -w apps/frontend && npm run test:integration:isolated`

## 2. Content draft MVP

- [ ] 2.1 Add a bounded suggestion API with an injectable provider. Validate the brief, language, and generated text. Cover timeouts, invalid output, and the absence of draft and publishing writes. [REQ-DRAFT-001] Verify: `npm run build -w apps/backend && npm run test:integration:isolated`
- [ ] 2.2 Add generation, review, and explicit save to the existing editor. Exercise generate, edit, save, and provider failure in the browser with a fake response. [REQ-DRAFT-001] Verify: `npm run build -w apps/frontend && npm run lint -w apps/frontend`
