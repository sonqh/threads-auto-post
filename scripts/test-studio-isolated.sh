#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Each file owns its containers, so a full run can take several files at the same time.
if (( $# == 0 )); then
  logs=$(mktemp -d)
  trap 'rm -rf "$logs"' EXIT
  status=0
  (cd apps/backend && ls tests/studio/*.studio.ts) | LOGS="$logs" xargs -P 6 -I {} bash -c \
    'bash scripts/test-studio-isolated.sh "$1" > "$LOGS/$(basename "$1").log" 2>&1' _ {} || status=1
  cat "$logs"/*.log
  exit "$status"
fi

# REQ-WAKE-004: all data is owned by containers created in this invocation.
mongo=
redis=
cleanup() {
  local status=$?
  trap - EXIT
  # The proxy test starts nginx itself and labels it with the owner of this run.
  local proxy
  proxy=$([[ -n "$mongo" ]] && docker ps -aq --filter "label=studio.owner=${mongo:0:12}") || true
  for id in $proxy "$redis" "$mongo"; do
    if [[ -n "$id" ]]; then
      docker rm -fv "$id" >/dev/null || status=1
    fi
  done
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
mongo=$(docker run -d -p 127.0.0.1::27017 mongo:latest --replSet studio --bind_ip_all)
redis=$(docker run -d -p 127.0.0.1::6379 redis:latest --save "" --appendonly no)
run_id=${mongo:0:12}
database="studio_test_$run_id"
mongo_port=$(docker port "$mongo" 27017/tcp)
redis_port=$(docker port "$redis" 6379/tcp)
[[ $mongo_port == 127.0.0.1:* && $redis_port == 127.0.0.1:* ]]
docker exec "$mongo" mongosh --quiet 'mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=20000' --eval '
  if (!rs.initiate({_id:"studio",members:[{_id:0,host:"localhost:27017"}]}).ok) quit(1)
  const deadline = Date.now() + 20000
  while (!db.hello().isWritablePrimary) { if (Date.now() > deadline) quit(1); sleep(100) }
  db.getSiblingDB("'"$database"'").isolation.insertOne({_id:"'"$run_id"'"})
'
docker exec "$redis" redis-cli SET studio:owner "$run_id" | grep -qx OK
export STUDIO_TEST_ID="$run_id" NODE_ENV=test REDIS_PASSWORD='' REDIS_HOST=127.0.0.1 REDIS_PORT="${redis_port##*:}"
export MONGODB_URI="mongodb://$mongo_port/$database?replicaSet=studio&directConnection=true"
export THREADS_ACCESS_TOKEN='' THREADS_USER_ID='' THREADS_REFRESH_TOKEN='' USE_EVENT_DRIVEN_SCHEDULER=true
npm run test:run -w apps/backend -- --config vitest.studio.ts --no-file-parallelism "$@"
