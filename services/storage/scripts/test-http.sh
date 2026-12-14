#!/usr/bin/env bash
# Runs the HTTP-level tests of the storage service.
#
#   test-http.sh [base-url] [-- libtest args]
#
# Test targets:
#   http          API behaviour that is safe against any deployment.
#   rows_written  tests that read the Commitnote-Rows-Written header; they need REPORT_ROWS_WRITTEN=true.
#   storage_cap   tests that fill a notes repo up to the storage cap; they need a small cap.
#
# Without a base URL the script starts the service on local workerd with fresh state, a cap of
# STORAGE_TEST_CAP_BYTES and rows-written reporting, runs all three targets and stops it again.
#
# With a base URL the tests run against that server and always include `http`. `rows_written` is
# added when STORAGE_SERVICE_REPORTS_ROWS_WRITTEN=true, that is, when the server was started with
# REPORT_ROWS_WRITTEN=true. `storage_cap` is added when STORAGE_SERVICE_CAP_BYTES is set to the
# server's cap and that cap is at most 10000000. Each target left out is reported.
#
# Environment: STORAGE_TEST_TARGET selects exactly one target in either mode (the `measurements`
# timing probe uploads 5 MB blobs and is meant for local runs only), STORAGE_TEST_PORT (default
# 4186) and STORAGE_TEST_CAP_BYTES (default 2000000) configure the local server.
set -euo pipefail

storage_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$storage_dir"

max_cap_for_storage_cap_tests=10000000
base_url=
if [[ ${1:-} =~ ^https?:// ]]; then
  base_url=$1
  shift
fi
if [[ ${1:-} == -- ]]; then
  shift
fi
test_args=("$@")

run_tests() {
  local command=(cargo test --locked -p storage-tests --features http)
  local target
  for target in "$@"; do
    command+=(--test "$target")
  done
  if ((${#test_args[@]} > 0)); then
    command+=(-- "${test_args[@]}")
  fi
  "${command[@]}"
}

if [[ -n $base_url ]]; then
  export STORAGE_SERVICE_URL=${base_url%/}
  if [[ -n ${STORAGE_TEST_TARGET:-} ]]; then
    targets=("$STORAGE_TEST_TARGET")
  else
    targets=(http)
    if [[ ${STORAGE_SERVICE_REPORTS_ROWS_WRITTEN:-} == true ]]; then
      targets+=(rows_written)
    else
      echo "skipping rows_written: set STORAGE_SERVICE_REPORTS_ROWS_WRITTEN=true for a server that reports rows written"
    fi
    if [[ -z ${STORAGE_SERVICE_CAP_BYTES:-} ]]; then
      echo "skipping storage_cap: set STORAGE_SERVICE_CAP_BYTES to the server's storage cap"
    elif ! [[ $STORAGE_SERVICE_CAP_BYTES =~ ^[0-9]+$ ]]; then
      echo "STORAGE_SERVICE_CAP_BYTES must be a number of bytes" >&2
      exit 1
    elif ((STORAGE_SERVICE_CAP_BYTES > max_cap_for_storage_cap_tests)); then
      echo "skipping storage_cap: the cap of $STORAGE_SERVICE_CAP_BYTES bytes is above $max_cap_for_storage_cap_tests, and filling it would waste storage"
    else
      targets+=(storage_cap)
    fi
  fi
  run_tests "${targets[@]}"
  exit
fi

port=${STORAGE_TEST_PORT:-4186}
cap=${STORAGE_TEST_CAP_BYTES:-2000000}
url=http://127.0.0.1:$port

if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
  echo "port $port is already in use; set STORAGE_TEST_PORT to a free port" >&2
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
  --var "NOTES_REPO_STORAGE_CAP_BYTES:$cap" \
  --var REPORT_ROWS_WRITTEN:true \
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
  echo "the local server did not become ready; its log follows" >&2
  cat -- "$server_log" >&2
  exit 1
fi

export STORAGE_SERVICE_URL=$url
export STORAGE_SERVICE_CAP_BYTES=$cap
if [[ -n ${STORAGE_TEST_TARGET:-} ]]; then
  run_tests "$STORAGE_TEST_TARGET"
else
  run_tests http rows_written storage_cap
fi
