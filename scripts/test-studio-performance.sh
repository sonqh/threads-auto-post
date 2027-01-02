#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# REQ-PUSH-004. The load and the idle check own separate containers, so they run at the same time.
# Build both workspaces first. The run takes about 17 minutes and may never exceed 45.
[[ -f apps/backend/dist/worker.js && -f apps/frontend/dist/index.html ]] || { echo "Run npm run build --workspaces first" >&2; exit 1; }
# A computer that sleeps breaks the measured window. This request ends with the script.
if command -v caffeinate >/dev/null; then caffeinate -i -w $$ & fi
logs=$(mktemp -d)
pids=()
for check in load idle; do
  bash scripts/test-studio-isolated.sh "tests/performance/$check.studio.ts" > "$logs/$check.log" 2>&1 &
  pids+=("$!")
done
(sleep 2700; echo "The performance run exceeded 45 minutes" >&2; kill -TERM "${pids[@]}") &
watchdog=$!
stop() {
  pkill -P "$watchdog" 2>/dev/null || true
  kill "$watchdog" 2>/dev/null || true
  rm -rf "$logs"
}
trap stop EXIT
trap 'kill -TERM "${pids[@]}" 2>/dev/null; exit 130' INT TERM
status=0
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
cat "$logs"/*.log
exit "$status"
