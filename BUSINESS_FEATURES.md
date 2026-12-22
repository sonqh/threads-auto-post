# Features and flows

This guide describes what an operator can do in Threads Auto-Post and which code does it. Read the section that applies before you change a feature. For scheduling internals, recovery, and operations, read [ARCHITECTURE.md](./ARCHITECTURE.md).

The app has one operator and no login. Every person who can reach it has full access.

## Screens

| Screen | Address | Code |
| --- | --- | --- |
| Posts | `/` | [PostsList.tsx](./apps/frontend/src/components/PostsList.tsx) |
| Control Center | `/?tab=control` | [JobMonitoring.tsx](./apps/frontend/src/components/JobMonitoring.tsx) |
| Accounts | `/?tab=settings` | [CredentialsPage.tsx](./apps/frontend/src/pages/CredentialsPage.tsx) |
| Studio | `/studio-v2` | [Desk.tsx](./apps/frontend/src/studio-v2/Desk.tsx) |

All screens update through one event stream and do not poll. When the stream stops, a screen keeps its data and shows that it can be old. The classic screens then refuse to publish or retry, and Studio disables its actions, until the data is current again. [Live updates](./ARCHITECTURE.md#live-updates)

## Write and edit posts

**Rules**

- A new post is always a `DRAFT`.
- The editor chooses the post type from the media: a video gives `VIDEO`, two or more images give `CAROUSEL`, one image gives `IMAGE`, and no media gives `TEXT`.
- Media are public HTTP or HTTPS links. The app does not host files.
- Only a draft can move to another account through the editor.
- A post that is queued or publishing cannot be edited or deleted. The server answers an edit with `409`.
- Duplicating a post to another account creates a new draft without the delivery history.

**When two people edit the same draft**, the editor keeps the text that the operator typed and shows the saved version. The operator chooses which one to keep, or saves the text as a new draft.

**Suggestions** are optional. The editor sends a short brief to `POST /api/content/suggestions`. The server calls the endpoint in `CONTENT_LLM_URL`. The operator decides whether to use the answer. Nothing is saved or published automatically.

Code: [EditPostModal.tsx](./apps/frontend/src/components/EditPostModal.tsx), [PostService.ts](./apps/backend/src/services/PostService.ts), [ContentSuggestionService.ts](./apps/backend/src/services/ContentSuggestionService.ts)

## Import from Excel

1. The operator selects an `.xlsx` file. `POST /api/excel/check-duplicates` reads it and saves nothing.
2. The preview shows each row as valid, invalid, or duplicate. Duplicates start unchecked, and invalid rows cannot be selected.
3. `POST /api/excel/import` saves the selected rows as drafts and reports each row that failed.

**Rules**

- An exact duplicate has the same text, comment, topic, and media as a stored post or an earlier row. A row with only the same text is "similar content".
- The import reads the worksheet `Danh Sách Bài Post`. It also accepts two older worksheet names.
- `Nội dung bài post` and `Loại bài viết` are required. Case and extra spaces in headers do not matter. The [README](./README.md#excel-format) lists all columns.
- Imported drafts have no account. The posts screen uses the default account when the operator publishes or schedules them.

Code: [ExcelImporter.tsx](./apps/frontend/src/components/ExcelImporter.tsx), [ExcelService.ts](./apps/backend/src/services/ExcelService.ts)

## Schedule posts

| Pattern | Meaning |
| --- | --- |
| `ONCE` | One date and time |
| `WEEKLY` | The selected days of each week |
| `MONTHLY` | One day of each month. A month without that day is skipped. |
| `DATE_RANGE` | Every day from the start date to the end date |

**Rules**

- The time must be in the future, the text must not be empty, and a media post needs a link.
- Only drafts and scheduled posts that never published can be scheduled.
- The browser sends the time in UTC together with its time zone. Recurring dates follow that time zone.
- Scheduling one post to several accounts creates a separate scheduled post for each account. The original draft stays.
- Cancelling returns the post to `DRAFT`. A recurring post that already published once becomes `PUBLISHED`.
- Editing a scheduled post is possible until the worker accepts it.

**Several posts at once**

- **Spread over a time window:** the server picks random times that are at least five minutes apart. The operator can shuffle the order and divide the posts between accounts. Each post gets one account.
- **Schedule Together:** all selected posts get the same schedule. Posts that fail stay selected.

Code: [SchedulerModal.tsx](./apps/frontend/src/components/SchedulerModal.tsx), [BulkSchedulerModal.tsx](./apps/frontend/src/components/BulkSchedulerModal.tsx), [parseSchedule.ts](./apps/backend/src/routes/parseSchedule.ts), [scheduleOccurrences.ts](./apps/backend/src/services/scheduleOccurrences.ts)

## Publish

**Publish now:** `POST /api/posts/:id/publish` stores the request and answers `202`. The answer means that the app accepted the post. It does not mean that Threads published it. If Redis is away, the request stays stored and continues later.

**Scheduled:** the worker accepts the post when its time comes.

From there both follow the same path. The worker sends the post to the account that the request stored, and the status changes to `PUBLISHED` or `FAILED`. A recurring post returns to `SCHEDULED` with its next date. Content is copied when the worker or the API accepts the post, so later changes do not affect that delivery.

The account must be active. A post without an account can publish only when `THREADS_USER_ID` and `THREADS_ACCESS_TOKEN` are set.

Code: [PublishingService.ts](./apps/backend/src/services/PublishingService.ts), [worker.ts](./apps/backend/src/worker.ts), [ThreadsAdapter.ts](./apps/backend/src/adapters/ThreadsAdapter.ts)

## Comments

A post can have a comment that the worker adds as a reply after the post is live.

- The comment has its own status: `NONE`, `PENDING`, `POSTING`, `POSTED`, or `FAILED`. Its failure never changes the post.
- A comment with more than five links becomes several replies to the original post, 30 seconds apart.
- After a temporary error the worker retries after one, two, and three minutes. `COMMENT_MAX_RETRIES` sets the number of retries.
- The operator can retry a failed comment. Parts that Threads confirmed are not sent again.

Code: [CommentPublishingService.ts](./apps/backend/src/services/CommentPublishingService.ts)

## Failed and uncertain posts

| What the operator sees | Meaning | Action |
| --- | --- | --- |
| `FAILED` with an error | Threads did not publish the post. | Correct the cause and retry. |
| "Verify on Threads" or "Result unknown" | Threads may have published the post. | Check the account on Threads. The app does not offer a retry. |
| "Comment failed" | The post is live and the comment is not. | Retry the comment. |
| "Comment needs review" | The comment may be live. | Check the post on Threads. |
| A warning on a `PUBLISHING` post | A post from an older release did not finish. | Use the recovery action. Without a Threads ID it marks the post for review. |

The filter **Needs Attention** shows failed posts and failed comments.

Code: [PostRow.tsx](./apps/frontend/src/components/PostRow.tsx), [StuckPostRecoveryModal.tsx](./apps/frontend/src/components/StuckPostRecoveryModal.tsx), [recoverLegacyPublishing.ts](./apps/backend/src/services/recoverLegacyPublishing.ts)

## Studio

Studio shows the same posts in a different layout. `STUDIO_TRUSTED_OPERATOR=true` turns it on.

- **Folders:** all posts, needs attention, in progress, drafts, scheduled, and published, each with a count.
- **Search:** whole words or a Threads ID, within the selected account and type.
- **Calendar:** the number of scheduled posts for each day of a month.
- **Details:** each delivery step, with the post and its reply shown separately.
- **Actions:** the server says which actions are possible for each post. It refuses an action on data that changed after the operator loaded it.

Import, bulk actions, and account management are only in the classic screens.

Code: [studio-v2](./apps/frontend/src/studio-v2/), [desk.ts](./apps/backend/src/routes/desk.ts), [DeskQuery.ts](./apps/backend/src/services/DeskQuery.ts), [DeskCommand.ts](./apps/backend/src/services/DeskCommand.ts), [deskActions.ts](./apps/backend/src/services/deskActions.ts)

## Control Center

Shows queue counts, recent jobs, scheduled posts, and a health rating. The rating uses the share of failed jobs and the number of waiting jobs. It also shows how many requests wait for the queue and how many posts need a review.

The health rating describes finished jobs. To check whether the processes can work, use `/ready`. [Health](./ARCHITECTURE.md#health)

Code: [MonitoringService.ts](./apps/backend/src/services/MonitoringService.ts)

## Accounts

The operator enters an account name, the Threads user ID, and an access token. The app has no OAuth flow. The first account becomes the default. Entering the same Threads user ID again replaces the stored token.

Code: [CredentialsSetup.tsx](./apps/frontend/src/components/CredentialsSetup.tsx), [credentials.ts](./apps/backend/src/routes/credentials.ts), [ThreadsService.ts](./apps/backend/src/services/ThreadsService.ts)

Deleting an account deletes its token. Its posts stay. A scheduled post of that account fails when its time comes, and the app never sends it from another account. If the deleted account was the default, choose a new default.

**Known problem**

- `GET /api/credentials` returns the stored tokens to the browser. Keep the app on a trusted network.
