# Threads Auto-Post

Threads Auto-Post is a web app for one operator who manages one or more Meta Threads accounts. Create posts in the editor or import them from Excel. Schedule each post once or on a recurring schedule.

Run the app on a trusted network. Anyone who can reach it can use it without signing in.

## Run it locally

Use Node.js 22.12 or later, npm 10, and Docker with Compose. The frontend also builds on Node.js 20.19 or later in the 20.x line. The `spec-ctx` CLI requires Node.js 22 or later.

1. Install the dependencies from the repository root.

   ```bash
   npm ci
   ```

2. Start MongoDB and Redis in Docker.

   ```bash
   docker-compose up mongodb redis -d
   ```

3. Copy the environment template if `apps/backend/.env` does not exist.

   ```bash
   cp apps/backend/.env.default apps/backend/.env
   ```

4. Set the MongoDB and Redis host ports in `apps/backend/.env`.

   ```bash
   MONGODB_URI=mongodb://localhost:27018/threads-post-scheduler
   REDIS_PORT=6380
   ```

5. Run each command in a separate terminal from the repository root.

   ```bash
   npm run dev:backend    # API on http://localhost:3001
   npm run dev:worker     # publishes posts
   npm run dev:frontend   # UI on http://localhost:5173
   ```

6. Open http://localhost:5173.

Scheduled posts need the worker. If you use `npm run dev` for the API and UI, start the worker separately with `npm run dev:worker`.

## Add a Threads account

1. Get the Threads user ID and access token from your Meta app. Grant `threads_basic` and `threads_content_publish` for publishing. [Meta for Developers](https://developers.facebook.com/) and [Threads token permissions](https://www.postman.com/meta/threads/documentation/dht3nzz/threads-api?entity=folder-34203612-995a4593-61de-4558-9b26-6c8becae85e4)
2. Open **Settings** and select the option to add an account.
3. Enter an account name, the Threads user ID, and the access token. You can also enter a refresh token.

The app uses manual account setup and has no OAuth callback. When you set `THREADS_CLIENT_ID` and `THREADS_CLIENT_SECRET`, the backend copies them into each account it adds. [Account setup route](./apps/backend/src/routes/credentials.ts)

## Create and schedule posts

- In **Posts Manager**, select a Threads account before you create a post. Enter the post text. Select **Save Changes** to create the draft.
- Use the scheduler to set a time for a draft. Choose `ONCE`, `WEEKLY`, `MONTHLY`, or `DATE_RANGE`.
- Select multiple posts to schedule them, cancel their schedules, change their status, assign an account, or delete them.
- Open **Control Center** to view the queue and recent jobs.

A scheduled post normally moves from `DRAFT` to `SCHEDULED`, then `PUBLISHING`. A publish attempt can end in `PUBLISHED` or `FAILED`. The worker tracks comment failures separately and can retry an eligible comment on the published post. [Publishing worker](./apps/backend/src/worker.ts)

The retry API accepts failed posts without a Threads post ID. It restores a failed schedule or returns a manual post to draft. [Retry endpoint](./apps/backend/src/routes/posts.ts#L658)

### Excel format

Use `Danh Sách Bài Post` as the worksheet name so both the duplicate check and the import can read it. The importer ignores case and extra spaces in headers. [Excel parsing rules](./apps/backend/src/services/ExcelService.ts)

| Column | Required | Content |
| --- | --- | --- |
| `Nội dung bài post` | Yes | Post text |
| `Loại bài viết` | Yes | Post type |
| `Link ảnh 1` to `Link ảnh 10` | No | Image URLs |
| `Link video` | No | Video URL |
| `Comment` | No | Comment to post after the post publishes |
| `ID`, `Chủ đề`, `Trạng thái`, `Skip AI`, `Gộp link` | No | Excel ID, topic, status, and flags |

## Run it with Docker

```bash
docker-compose up --build
```

Compose starts MongoDB, Redis, the API, the worker, and the UI. PM2 runs the API and worker inside the backend container. [Compose services](./docker-compose.yml)

| Service | Host address |
| --- | --- |
| Frontend | http://localhost:3002 |
| Backend | http://localhost:8080 |
| MongoDB | localhost:27018 |
| Redis | localhost:6380 |

Compose sets `USE_EVENT_DRIVEN_SCHEDULER=false` to select the polling scheduler.

## Configuration

The backend reads `apps/backend/.env`. The template lists the available keys. [Backend environment template](./apps/backend/.env.default)

| Key | Default in code | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | API port |
| `MONGODB_URI` | `mongodb://localhost:27017/threads-post-scheduler` | MongoDB connection |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | `localhost`, `6379`, none | Redis connection |
| `TZ` | none (template sets `Asia/Ho_Chi_Minh`) | Server timezone for schedules |
| `USE_EVENT_DRIVEN_SCHEDULER` | off (template sets `true`) | `true` selects the event-driven scheduler. All other values select polling. |
| `SCHEDULER_BATCH_WINDOW_MS` | `60000` (template sets `5000`) | The event-driven scheduler uses a fixed 5000 ms window. |
| `WORKER_CONCURRENCY` | `5` | The publishing worker uses a fixed concurrency of five jobs. |
| `CORS_ORIGIN` | `http://localhost:5173` | Origin the API accepts |

The frontend needs no environment file. In development, Vite sends `/api` requests to `http://localhost:3001`. [Vite proxy settings](./apps/frontend/vite.config.ts)

Before you change `TZ`, check how the browser and server interpret schedule dates.

## Limits

- MongoDB holds access tokens without encryption.
- A retry can publish a duplicate. A crash can leave a post in `PUBLISHING`. Use the recovery action in the UI or run `npm run cleanup-stuck-posts`. The command changes stored posts.
- Docker can report the backend as unhealthy while it serves requests. The health check uses port 8080 inside the container. The API listens there on port 3001.

## Development

| Task | Command |
| --- | --- |
| Build the backend | `npm run build --workspace=@thread-auto-post/backend` |
| Build the frontend | `npm run build --workspace=@thread-auto-post/frontend` |
| Lint the frontend | `npm run lint --workspace=@thread-auto-post/frontend` |
| Run backend integration tests with Docker isolation | `npm run test:integration:isolated` |
| Run the backend test runner with manually isolated services | `npm run test:run --workspace=@thread-auto-post/backend` |

The integration tests delete MongoDB records, delete queues, and flush Redis. The isolation script uses a fresh database name and a dedicated Redis container. If you run the test runner directly, set the MongoDB and Redis targets explicitly. The backend can load `.env` before `.env.test`. [Test cleanup](./apps/backend/tests/integration/setup.ts) and [isolation script](./scripts/test-integration-isolated.sh)

Run `npm exec -- specctx status` to see the active OpenSpec change. Run `npm exec -- specctx gate --strict` to check the spec and its evidence before review. [Repository workflow](./AGENTS.md#spec-driven-development)

## Further reading

- [Architecture and troubleshooting](./ARCHITECTURE.md)
- [Feature flows from the UI to the worker](./BUSINESS_FEATURES.md)
- [Instructions for coding agents](./AGENTS.md)

Some setup and behavior details in the architecture and feature guides predate the current code. Check the implementation when they differ.
