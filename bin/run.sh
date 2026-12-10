#!/usr/bin/env bash
# Start the relay under nohup, with a pidfile and one-generation log rotation.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DATA_DIR="${ERIC_DATA_DIR:-$ROOT/data}"
PIDFILE="$DATA_DIR/relay.pid"
LOGDIR="$DATA_DIR/logs"
LOGFILE="$LOGDIR/relay.log"
MAX_BYTES="${LOG_MAX_BYTES:-1048576}"

mkdir -p "$LOGDIR" "$DATA_DIR/secrets" "$DATA_DIR/jobs"
chmod 700 "$DATA_DIR" "$DATA_DIR/secrets" "$DATA_DIR/jobs" "$LOGDIR" 2>/dev/null || true

rotate() {
  if [[ -f "$LOGFILE" ]]; then
    local size
    size="$(wc -c < "$LOGFILE" | tr -d ' ')"
    if (( size > MAX_BYTES )); then
      rm -f "$LOGFILE.1"
      mv "$LOGFILE" "$LOGFILE.1"
      chmod 600 "$LOGFILE.1" 2>/dev/null || true
    fi
  fi
}

running() {
  [[ -f "$PIDFILE" ]] || return 1
  local pid
  pid="$(cat "$PIDFILE" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

cmd="${1:-start}"
case "$cmd" in
  start)
    if running; then
      echo "already running pid=$(cat "$PIDFILE")"
      exit 0
    fi
    rotate
    ERIC_DATA_DIR="$DATA_DIR" ERIC_LOG_FILE="$LOGFILE" \
      nohup node src/cli.mjs serve >>"$LOGFILE" 2>&1 &
    echo $! > "$PIDFILE"
    chmod 600 "$PIDFILE" 2>/dev/null || true
    echo "started pid=$(cat "$PIDFILE") log=$LOGFILE"
    ;;
  stop)
    if running; then
      pid="$(cat "$PIDFILE")"
      kill "$pid" 2>/dev/null || true
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.3
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -9 "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$PIDFILE"
    echo "stopped"
    ;;
  status)
    if running; then
      echo "running pid=$(cat "$PIDFILE")"
      exit 0
    fi
    echo "stopped"
    exit 1
    ;;
  *)
    echo "用法: bin/run.sh {start|stop|status}"
    exit 2
    ;;
esac
