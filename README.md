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
   MONGODB_URI=mongodb://localhost:27018/threads-post-scheduler?directConnection=true
   REDIS_PORT=6380
   ```

   MongoDB runs as a replica set with one member, because the app reads change streams. Compose creates the replica set. Keep `directConnection=true` when you connect from the host.

5. Run each command in a separate terminal from the repository root.

   ```bash
   npm run dev:backend    # API on http://localhost:3001
   npm run dev:worker     # publishes posts
   npm run dev:frontend   # UI on http://localhost:5173
   ```

6. Open http://localhost:5173.

Posts publish only while the worker runs. If you use `npm run dev` for the API and UI, start the worker separately with `npm run dev:worker`.

To see the UI without a backend, run `npm run dev:mock`. It uses sample data and publishes nothing.

### Update an older installation

1. Stop the old worker. The new worker does not start while an older one runs.
2. Add `directConnection=true` to `MONGODB_URI`, as in step 4 above.
3. Delete `USE_EVENT_DRIVEN_SCHEDULER` and `SCHEDULER_BATCH_WINDOW_MS` from `apps/backend/.env`. The worker does not start when `USE_EVENT_DRIVEN_SCHEDULER` is `false`.
4. Run `docker-compose up mongodb redis -d` again. Compose recreates MongoDB as a replica set and keeps the data volume. Back up the database first.

## Add a Threads account

1. Get the Threads user ID and access token from your Meta app. Grant `threads_basic` and `threads_content_publish` for publishing. [Meta for Developers](https://developers.facebook.com/) and [Threads token permissions](https://www.postman.com/meta/threads/documentation/dht3nzz/threads-api?entity=folder-34203612-995a4593-61de-4558-9b26-6c8becae85e4)
2. Open **Accounts** and select the option to add an account.
3. Enter an account name, the Threads user ID, and the access token. You can also enter a refresh token.

The app uses manual account setup and has no OAuth callback. When you set `THREADS_CLIENT_ID` and `THREADS_CLIENT_SECRET`, the backend copies them into each account it adds. [Account setup route](./apps/backend/src/routes/credentials.ts)

## Create and schedule posts

- In **Posts**, select a Threads account before you create a post. Enter the post text. Select **Save Draft** to create the draft.
- Use the scheduler to set a time for a draft. Choose `ONCE`, `WEEKLY`, `MONTHLY`, or `DATE_RANGE`.
- Select multiple posts to schedule them, cancel their schedules, or delete them.
- Open **Control Center** to view the queue and recent jobs.

Open pages update when stored data changes. They do not poll. A page shows **Live** while it receives changes.

A scheduled post normally moves from `DRAFT` to `SCHEDULED`, then `PUBLISHING`. A publish attempt can end in `PUBLISHED` or `FAILED`. The worker tracks comment failures separately and can retry an eligible comment on the published post. [Publishing worker](./apps/backend/src/worker.ts)

You can retry a failed post when Threads did not publish it. When the app cannot tell whether Threads published a post, it marks the post for review and does not send it again. Check the account on Threads before you do anything else with that post. [Publishing service](./apps/backend/src/services/PublishingService.ts)

### Studio

Studio is a second workspace at `/studio-v2`. It shows posts by state, a calendar, and the delivery history of each post. Set `STUDIO_TRUSTED_OPERATOR=true` in `apps/backend/.env` and restart the API to turn it on. It has no login, so turn it on only on a trusted network.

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

The backend container is healthy when both the API and the worker are ready. Compose makes every port available on all network interfaces of the computer. Use a firewall when the network is not trusted.

To turn on Studio, set `STUDIO_TRUSTED_OPERATOR=true` in the environment of the `docker-compose` command.

## Configuration

The backend reads `apps/backend/.env`. The template lists the available keys. [Backend environment template](./apps/backend/.env.default)

| Key | Default in code | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | API port |
| `MONGODB_URI` | `mongodb://localhost:27017/threads-post-scheduler` | MongoDB connection. The server must be a replica set. |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | `localhost`, `6379`, none | Redis connection |
| `TZ` | none (template sets `Asia/Ho_Chi_Minh`) | Server timezone for schedules |
| `STUDIO_TRUSTED_OPERATOR` | off | `true` turns on Studio and its API |
| `COMMENT_MAX_RETRIES` | `3` | Retries of a failed comment |
| `WORKER_HEALTH_PORT` | `3003` | Port of the worker health check. It answers only on the same machine. |
| `CORS_ORIGIN` | `http://localhost:5173` | Origin the API accepts |

`WORKER_CONCURRENCY` and `JOB_TIMEOUT` are in the template but have no effect. The worker always runs five jobs at a time and starts at most ten per minute.

The frontend needs no environment file. In development, Vite sends `/api` requests to `http://localhost:3001`. [Vite proxy settings](./apps/frontend/vite.config.ts)

Before you change `TZ`, check how the browser and server interpret schedule dates.

## Limits

- MongoDB holds access tokens without encryption, and the account API returns them to the browser.
- The API has no login. Anyone who can reach it can read and publish posts.
- MongoDB has one member and no failover. While it is away, nothing publishes. The worker continues when it returns.
- The worker recovers its own posts after a crash. Posts from older releases can stay in `PUBLISHING`. Use the recovery action in the UI or run `npm run cleanup-stuck-posts`. The command changes stored posts.

## Development

| Task | Command |
| --- | --- |
| Build the backend | `npm run build --workspace=@thread-auto-post/backend` |
| Build the frontend | `npm run build --workspace=@thread-auto-post/frontend` |
| Lint the frontend | `npm run lint --workspace=@thread-auto-post/frontend` |
| Run backend integration tests with Docker isolation | `npm run test:integration:isolated` |
| Run the Studio, scheduling and recovery tests | `npm run test:studio:isolated` |
| Run the browser tests | `npm run test:browser --workspace=@thread-auto-post/frontend` |
| Measure load and idle behavior | `npm run build && npm run test:studio:performance` |
| Run the backend test runner with manually isolated services | `npm run test:run --workspace=@thread-auto-post/backend` |

The integration tests delete MongoDB records, delete queues, and flush Redis. The isolated scripts need Docker. They start their own MongoDB and Redis containers and remove them at the end. If you run the test runner directly, set the MongoDB and Redis targets explicitly. The backend can load `.env` before `.env.test`. [Test cleanup](./apps/backend/tests/integration/setup.ts) and [isolation script](./scripts/test-integration-isolated.sh)

The browser and performance tests need Chromium. To use an installed Google Chrome, set `PLAYWRIGHT_CHANNEL=chrome`. The performance run takes about 17 minutes.

Run `npm exec -- specctx status` to see the active OpenSpec change. Run `npm exec -- specctx gate --strict` to check the spec and its evidence before review. [Repository workflow](./AGENTS.md#spec-driven-development)

## Further reading

- [Architecture and troubleshooting](./ARCHITECTURE.md)
- [Feature flows from the UI to the worker](./BUSINESS_FEATURES.md)
- [Instructions for coding agents](./AGENTS.md)

The code decides when a guide and the code differ.
