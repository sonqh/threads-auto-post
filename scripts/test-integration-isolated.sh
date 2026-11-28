#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Reuse the Compose MongoDB server with a fresh database. Redis FLUSHDB
# requires a disposable Redis process, so use a dedicated loopback port.
docker compose up -d --wait mongodb
mongo_address=$(docker compose port mongodb 27017)
mongo_port=${mongo_address##*:}
redis_container=$(docker run --rm -d -p 127.0.0.1::6379 docker.io/library/redis:latest)
trap 'docker stop "$redis_container" >/dev/null' EXIT
redis_address=$(docker port "$redis_container" 6379/tcp)
redis_port=${redis_address##*:}
database="threads_test_${redis_container:0:12}"

for attempt in {1..15}; do
  if docker exec "$redis_container" redis-cli ping | grep -qx PONG; then
    break
  fi
  if [[ $attempt == 15 ]]; then
    echo "Test Redis did not become ready" >&2
    exit 1
  fi
  sleep 1
done

env REDIS_PASSWORD= NODE_ENV=test \
  MONGODB_URI="mongodb://127.0.0.1:${mongo_port}/${database}" \
  REDIS_HOST=127.0.0.1 REDIS_PORT="$redis_port" \
  USE_EVENT_DRIVEN_SCHEDULER=true \
  npm run test:run -w apps/backend -- --no-file-parallelism
