#!/usr/bin/env bash
# Runs the storage service tests (`src/**/*.service.test.ts`, the contract suite against Native
# storage) with Vitest.
#
#   test-native-contract.sh [base-url] [vitest args]
#
# With a base URL the tests run against that server. Without one the script builds the storage
# service and starts it on local workerd with fresh state, runs the tests and stops it again.
#
# Environment: NATIVE_CONTRACT_PORT (default 4188) is the port of the local server.
set -euo pipefail

repo_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$repo_dir"
storage_dir=$repo_dir/services/storage

run_tests() {
  "$repo_dir/node_modules/.bin/vitest" run --config vitest.service.config.ts "$@"
}

if [[ ${1:-} =~ ^https?:// ]]; then
  export STORAGE_SERVICE_URL=${1%/}
  shift
  run_tests "$@"
  exit
fi

port=${NATIVE_CONTRACT_PORT:-4188}
url=http://127.0.0.1:$port

if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
  echo "port $port is already in use; set NATIVE_CONTRACT_PORT to a free port" >&2
  exit 1
fi

state_dir=$(mktemp -d)
server_log=$state_dir/server.log
server_pid=

stop_server() {
  if [[ -n $server_pid ]] && kill -0 "$server_pid" 2>/dev/null; then
    kill -TERM -- "-$server_pid" 2>/dev/null || true
    for _ in $(seq 1 50); do
      kill -0 "$server_pid" 2>/dev/null || break
      sleep 0.2
    done
    kill -KILL -- "-$server_pid" 2>/dev/null || true
  fi
}

cleanup() {
  stop_server
  rm -rf -- "$state_dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# The server gets its own process group so that stopping it also stops workerd.
setsid just --justfile "$storage_dir/justfile" dev "$port" \
  --persist-to "$state_dir" \
  --var NOTES_REPO_STORAGE_CAP_BYTES:20000000 \
  >"$server_log" 2>&1 &
server_pid=$!

ready=false
for _ in $(seq 1 300); do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    break
  fi
  status=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
    "$url/v1/notes-repos/aaaaaaaaaaaaaaaaaaaa/public-parameters" || true)
  if [[ $status == 404 ]]; then
    ready=true
    break
  fi
  sleep 1
done
if [[ $ready != true ]]; then
  echo "the local storage service did not become ready; its log follows" >&2
  cat -- "$server_log" >&2
  exit 1
fi

export STORAGE_SERVICE_URL=$url
run_tests "$@"
