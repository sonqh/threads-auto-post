# Threads Auto-Post

Threads Auto-Post schedules and publishes posts to Meta Threads from a web UI. It supports more than one Threads account. You can create posts by hand or import them from an Excel file. Each post can publish once or on a recurring schedule.

The app is for one operator. It has no login and no user accounts.

## Run it locally

You need Node.js 20 or later, npm 10, and Docker for MongoDB and Redis.

1. Install the dependencies from the repository root.

   ```bash
   npm ci
   ```

2. Start MongoDB and Redis in Docker.

   ```bash
   docker-compose up mongodb redis -d
   ```

3. Copy the backend environment template.

   ```bash
   cp apps/backend/.env.default apps/backend/.env
   ```

4. In `apps/backend/.env`, point the backend at the Docker ports. Docker publishes MongoDB on host port 27018 and Redis on host port 6380.

   ```bash
   MONGODB_URI=mongodb://localhost:27018/threads-post-scheduler
   REDIS_PORT=6380
   ```

5. Start each process in its own terminal.

   ```bash
   npm run dev:backend    # API on http://localhost:3001
   npm run dev:worker     # publishes posts
   npm run dev:frontend   # UI on http://localhost:5173
   ```

6. Open http://localhost:5173.

Posts publish only while the worker runs. `npm run dev` starts the API and the UI, but not the worker.

## Add a Threads account

Open the **Settings** tab and add an account. The form asks for an account name, the Threads user ID, and an access token. A refresh token is optional. Get the user ID and the token from your app in [Meta for Developers](https://developers.facebook.com/) with the `threads_basic` and `threads_content_publish` permissions.

The app has no OAuth sign-in flow. The backend stores `THREADS_CLIENT_ID` and `THREADS_CLIENT_SECRET` with each account that you add. No route uses `THREADS_REDIRECT_URI`.

## Create and schedule posts

- Create a post on the **Posts Manager** tab, or import an Excel file there.
- Schedule a post with one of four patterns: `ONCE`, `WEEKLY`, `MONTHLY`, or `DATE_RANGE`.
- Select more than one post to schedule, cancel, change status, assign an account, or delete them together.
- Watch the queue and recent jobs on the **Control Center** tab.

A post moves through these states: `DRAFT`, `SCHEDULED`, `PUBLISHING`, then `PUBLISHED` or `FAILED`. When a post publishes but its comment fails, the comment is retried separately. The post does not publish again.

### Excel format

The importer reads the sheet `Danh Sách Bài Post`. Header matching ignores case and extra spaces.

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

This starts MongoDB, Redis, the backend, and the frontend. The backend container runs the API and the worker together under PM2.

| Service | Host address |
| --- | --- |
| Frontend | http://localhost:3002 |
| Backend | http://localhost:8080 |
| MongoDB | localhost:27018 |
| Redis | localhost:6380 |

The Docker backend sets `USE_EVENT_DRIVEN_SCHEDULER=false`, so it uses the polling scheduler.

## Configuration

The backend reads `apps/backend/.env`. `apps/backend/.env.default` lists every key. The keys you are most likely to change:

| Key | Default in code | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | API port |
| `MONGODB_URI` | `mongodb://localhost:27017/threads-post-scheduler` | MongoDB connection |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | `localhost`, `6379`, none | Redis connection |
| `TZ` | none (template sets `Asia/Ho_Chi_Minh`) | Server timezone for schedules |
| `USE_EVENT_DRIVEN_SCHEDULER` | off | `true` selects the event-driven scheduler. Any other value selects the polling scheduler |
| `SCHEDULER_BATCH_WINDOW_MS` | `60000` (template sets `5000`) | Batch window of the event-driven scheduler |
| `WORKER_CONCURRENCY` | `5` | Jobs the worker runs at the same time |
| `CORS_ORIGIN` | `http://localhost:5173` | Origin the API accepts |

The frontend has no required environment keys. In development, Vite sends `/api` requests to `http://localhost:3001`.

Do not change `TZ` unless you also check the date handling. Schedules depend on it.

## Limits

- There is no authentication. Do not expose the app to a public network.
- Access tokens are stored in MongoDB without encryption.
- Publishing is not guaranteed to happen exactly once. A post can stay in `PUBLISHING` after a crash. Use the recovery action in the UI, or run `npm run cleanup-stuck-posts`. That script changes stored posts.
- In `docker-compose.yml`, the backend health check calls port 8080 inside the container, but the API listens on 3001. Docker may report the backend as unhealthy while it works.

## Development

| Task | Command |
| --- | --- |
| Build the backend | `npm run build --workspace=@thread-auto-post/backend` |
| Build the frontend | `npm run build --workspace=@thread-auto-post/frontend` |
| Lint the frontend | `npm run lint --workspace=@thread-auto-post/frontend` |
| Run the backend tests | `npm run test:run --workspace=@thread-auto-post/backend` |

The backend tests delete MongoDB data and flush Redis. Run them only against a MongoDB database and a Redis instance that you can lose. `.env.test` alone does not isolate them, because the backend can load `.env` first.

## Further reading

- [ARCHITECTURE.md](./ARCHITECTURE.md): scheduling, queues, deployment, and troubleshooting.
- [BUSINESS_FEATURES.md](./BUSINESS_FEATURES.md): each feature traced from the UI to the worker.
- [AGENTS.md](./AGENTS.md): rules for coding agents in this repository.

Some details in these documents are older than the code. When they disagree, the code is correct.
