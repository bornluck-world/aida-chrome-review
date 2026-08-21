#!/usr/bin/env bash
#
# Stop the AIDA agent. macOS and Linux.
#
# **It stops the agent and nothing else**, which is the `.ps1`'s position and
# worth restating rather than quietly widening: the AIDA browsers hold your tabs
# and your signed-in sessions, and "stop the agent" is not consent to close them
# ([D151](SUMMARIZE.md#d151)). Close them yourself, or leave them — the next
# launcher run reuses a live CDP port.
#
# The port is checked before anything is signalled. Something else on 8787 is
# somebody else's process, and the only evidence that it is not is that
# `/health` answers with AIDA's own name. `--force` skips that check for the
# case where the agent is wedged badly enough not to answer it.

set -uo pipefail

AGENT_PORT=8787
FORCE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --agent-port) AGENT_PORT=$2; shift 2 ;;
    --force) FORCE=1; shift ;;
    -h|--help)
      echo "usage: stop-aida.sh [--agent-port N] [--force]"
      exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

if [ -t 1 ]; then
  G=$'\033[32m'; C=$'\033[36m'; R=$'\033[31m'; M=$'\033[35m'; D=$'\033[90m'; Z=$'\033[0m'
else
  G=''; C=''; R=''; M=''; D=''; Z=''
fi
ok()   { printf '      %s%s%s\n' "$G" "$1" "$Z"; }
info() { printf '      %s%s%s\n' "$C" "$1" "$Z"; }
warn() { printf '      %s%s%s\n' "$M" "$1" "$Z"; }
die()  { printf '\n%serror: %s%s\n' "$R" "$1" "$Z" >&2; exit 1; }

printf '%s=== AIDA stop ===%s\n' "$Z" "$Z"
printf '%s    agent :%s%s\n' "$D" "$AGENT_PORT" "$Z"

# Whose process is it? The banner is the only evidence, so a port serving
# something else is refused rather than signalled.
name=""
if command -v curl >/dev/null 2>&1; then
  name=$(curl -fsS --max-time 3 "http://127.0.0.1:$AGENT_PORT/health" 2>/dev/null | node -e \
    'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).name||"")}catch{}})' 2>/dev/null)
fi
if [ -n "$name" ] && [ "$name" != "aida-agent" ]; then
  die "Port $AGENT_PORT is serving '$name', not aida-agent. Refusing to stop it."
fi
[ -n "$name" ] || [ "$FORCE" = "1" ] || info "nothing answered /health on $AGENT_PORT"

# `lsof` is the portable-enough answer on both platforms; `ss`/`netstat` differ
# too much between them to be worth branching on when the pid file usually has
# the answer anyway.
pids=""
if command -v lsof >/dev/null 2>&1; then
  pids=$(lsof -nP -iTCP:"$AGENT_PORT" -sTCP:LISTEN -t 2>/dev/null | sort -u | tr '\n' ' ')
fi
# The supervisor's own pid, written by the launcher. Kept as a fallback rather
# than the primary: a pid file outlives the process it names, and the port is
# the thing actually being contended.
pidfile="$(cd "$(dirname "$0")" && pwd)/.aida/agent.pid"
if [ -z "${pids// }" ] && [ -f "$pidfile" ]; then
  candidate=$(cat "$pidfile" 2>/dev/null)
  if [ -n "$candidate" ] && kill -0 "$candidate" 2>/dev/null; then pids=$candidate; fi
fi

if [ -z "${pids// }" ]; then
  ok "nothing is listening on $AGENT_PORT - already stopped"
  exit 0
fi

if [ -z "$name" ] && [ "$FORCE" != "1" ]; then
  warn "PID ${pids% } holds $AGENT_PORT but does not answer /health."
  die "Re-run with --force if you are sure it is AIDA."
fi

# TERM first, and only then KILL. The supervisor treats SIGTERM as the user
# stopping it and does not restart — which is the whole reason it distinguishes
# a clean exit from a crash ([D88](SUMMARIZE.md#d88)). Going straight to KILL
# would work and would skip the one signal the process is written to understand.
for pid in $pids; do
  kill -TERM "$pid" 2>/dev/null || true
done

i=0
while [ "$i" -lt 20 ]; do
  alive=0
  for pid in $pids; do kill -0 "$pid" 2>/dev/null && alive=1; done
  [ "$alive" = "1" ] || break
  sleep 0.25
  i=$((i + 1))
done

for pid in $pids; do
  if kill -0 "$pid" 2>/dev/null; then
    warn "PID $pid did not stop on TERM - sending KILL"
    kill -KILL "$pid" 2>/dev/null || true
  fi
done

rm -f "$pidfile"

if command -v lsof >/dev/null 2>&1; then
  still=$(lsof -nP -iTCP:"$AGENT_PORT" -sTCP:LISTEN -t 2>/dev/null | sort -u | tr '\n' ' ')
  [ -z "${still// }" ] || die "port $AGENT_PORT is still held by PID ${still% }"
fi

ok "agent stopped"
printf '%s  The AIDA browsers are left running - they hold your tabs and sessions.%s\n' "$D" "$Z"
