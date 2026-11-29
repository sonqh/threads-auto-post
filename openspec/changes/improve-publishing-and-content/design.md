# Design

## Context

The Express API publishes immediately through `PostService.publishPost()`. Scheduled jobs publish through `worker.ts`, which starts one of two schedulers. The two paths resolve credentials, update MongoDB, and handle retries independently. The worker can fall back to the default credential when an explicit account lookup fails. Its execution lock is commented out. The existing editor already saves drafts through the posts API.

## Goals / Non-Goals

**Goals:** Execute publishing through a single worker path, preserve the selected account, recover safely from crashes, and let operators generate and edit draft suggestions.

**Non-Goals:** Provider selection, content calendars, approval roles, and unattended publication of generated content are outside this change.

## Decisions

- Keep the npm monorepo and separate Express and BullMQ processes. Extract publishing logic from the worker into a backend service. Let both scheduler modes calculate due occurrences and submit the same publishing command as Publish Now. Refs: REQ-PUB-001
- Store each execution in MongoDB with its post, fixed account, occurrence identity, content snapshot, state, optional container ID, and optional published post ID. Key scheduled submissions by post, account, and occurrence timestamp. Key Publish Now by the post and its publishable revision so concurrent requests for the same revision converge even if they use different client operation keys. Reuse that key for retries. Refs: REQ-PUB-001
- Persist an accepted execution before enqueueing it. Recover committed executions that missed enqueue with a bounded scan and the same BullMQ job ID. Write both the cancellation decision and the dispatch claim with conditional updates to the same post document and schedule revision. A claim stores the execution ID so recovery can resume it after a crash. Acquire the execution lease before any external request. Refs: REQ-PUB-001
- Save the Threads container ID before the publish request and the returned post ID before sending comments. After an ambiguous request, reconcile using the stored container and account. If the platform cannot establish the outcome or return the post ID, surface the unresolved result for operator review. The legacy `Post` status remains a projection for existing clients and uses the current status values. Refs: REQ-PUB-001
- Store comment progress by publishing execution and part index. Use the execution's account and confirmed platform post ID for every comment retry, and apply the same reconciliation rule to an ambiguous comment send. Refs: REQ-PUB-002
- Add a synchronous suggestion action to the existing draft editor for the MVP. Send the operator's brief and requested language to a server-side provider. Limit the input, response size, and request duration. Validate the returned text against the existing draft rules. Keep suggestions in the editor until the operator saves through the current draft endpoint. Refs: REQ-DRAFT-001

## Proposed flow

```mermaid
flowchart LR
    Brief["Content brief"] --> Suggest["Generate suggestion"]
    Suggest --> Editor["Review and edit"]
    Editor --> Draft["Save draft"]
    Draft --> Manual["Publish Now"]
    Draft --> Schedulers["Polling or event scheduler"]
    Manual --> Execution["Persist publishing execution"]
    Schedulers --> Execution
    Execution --> Queue["BullMQ"]
    Queue --> Worker["Worker claims execution"]
    Worker --> Threads["Threads adapter"]
    Threads --> Result["Save platform result"]
    Result --> Comments["Process comment parts"]
    Threads --> Review["Reconcile ambiguous result"]
```

## Risks / Trade-offs

- A Redis outage can delay an accepted request until the recovery scan enqueues it. Monitoring should show accepted executions that have not been queued within the expected interval.
- A timeout between Threads accepting a publish and the worker saving the result can leave an execution unresolved. Meta documents a container status lookup. Confirm which fields can identify the published post before automating reconciliation. [Meta Threads API](https://www.postman.com/meta/threads/request/34203612-72c20362-5b0c-4f14-b9cd-4315ff91cd85)
- The current MongoDB deployment is standalone. Keep claim and execution updates atomic at document scope. Resolve cross-document drift through explicit reconciliation before reading legacy post state as proof of delivery.
- Old jobs may lack an execution ID, and existing posts may lack an account or a platform post ID. Verify a cutover on disposable data with legacy jobs present, and resolve active or ambiguous jobs before taking new worker traffic.
- Suggestion quality, latency, and cost depend on the provider. Select the provider and input data policy before enabling real requests. Use a deterministic fake in integration tests.
