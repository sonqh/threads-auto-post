#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Each file owns a standalone MongoDB and a Redis process. The cleanup in these
# tests runs FLUSHDB, so they must never share a server with real data.
if (( $# == 0 )); then
  logs=$(mktemp -d)
  trap 'rm -rf "$logs"' EXIT
  status=0
  (cd apps/backend && ls tests/*/*.test.ts) | LOGS="$logs" xargs -P 4 -I {} bash -c \
    'bash scripts/test-integration-isolated.sh "$1" > "$LOGS/$(basename "$1").log" 2>&1' _ {} || status=1
  cat "$logs"/*.log
  exit "$status"
fi

mongo=
redis=
cleanup() {
  local status=$?
  trap - EXIT
  for id in "$redis" "$mongo"; do
    if [[ -n "$id" ]]; then docker rm -fv "$id" >/dev/null || status=1; fi
  done
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
mongo=$(docker run -d -p 127.0.0.1::27017 docker.io/library/mongo:latest)
redis=$(docker run -d -p 127.0.0.1::6379 docker.io/library/redis:latest --save "" --appendonly no)
mongo_port=$(docker port "$mongo" 27017/tcp)
redis_port=$(docker port "$redis" 6379/tcp)
[[ $mongo_port == 127.0.0.1:* && $redis_port == 127.0.0.1:* ]]

for attempt in {1..60}; do
  if docker exec "$redis" redis-cli ping 2>/dev/null | grep -qx PONG &&
    docker exec "$mongo" mongosh --quiet --eval 'quit(db.hello().isWritablePrimary ? 0 : 1)' >/dev/null 2>&1; then
    break
  fi
  if [[ $attempt == 60 ]]; then
    echo "Test services did not become ready" >&2
    exit 1
  fi
  sleep 0.5
done

env REDIS_PASSWORD= NODE_ENV=test \
  MONGODB_URI="mongodb://$mongo_port/threads_test_${mongo:0:12}" \
  REDIS_HOST=127.0.0.1 REDIS_PORT="${redis_port##*:}" \
  USE_EVENT_DRIVEN_SCHEDULER=true \
  npm run test:run -w apps/backend -- --no-file-parallelism "$@"
