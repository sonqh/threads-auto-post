## Why

Operators need to create, edit, cancel, and retry posts without corrupting the publication state or sending a second post.

## What Changes

- Save new drafts only after the editor has valid content.
- Keep scheduling and publishing state under the control of dedicated operations.
- Keep the event scheduler informed of cancelled and retried posts.
- Make malformed bulk-delete entries harmless to valid entries.

## Capabilities

### New Capabilities

- `post-workflow`: Draft editing, cancellation, bulk deletion, and failed-post retry.
