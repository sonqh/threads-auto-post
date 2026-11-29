# Improve publishing and content creation

## Why

Publish Now and scheduled publishing run through different code paths. Operators need a single record of each publish attempt, especially when a timeout leaves the result unclear. A more capable draft editor can then reuse that publishing workflow.

## What Changes

- Give Publish Now, scheduled occurrences, and their retries a shared publishing workflow with persistent execution state.
- Preserve the selected Threads account throughout the workflow and surface uncertain results for review.
- Keep comment retry attached to the published post and track progress across comment parts.
- Add content suggestions to the draft editor. The operator reviews, edits, and explicitly saves a suggestion as a draft.
- Make account targets, local schedule times, and the scope of bulk actions explicit. Improve post discovery, failure recovery, Excel import review, and keyboard navigation.

## Capabilities

### New Capabilities

- `publishing-execution` tracks each publication and the comments attached to its platform post.
- `content-drafts` generates draft suggestions that the operator can review and save.
- `operator-workflow` defines the operator's controls for drafting, scheduling, and recovering posts.

### Modified Capabilities

None.

## Impact

The API, BullMQ worker, MongoDB persistence, both scheduler modes, Threads adapter, and frontend post editor will change. Publish Now currently returns a Threads result from the request. Moving it to the worker requires a coordinated API and frontend change that returns an accepted response and shows progress as the job runs.
