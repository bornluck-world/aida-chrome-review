#!/usr/bin/env bash
#
# One-command AIDA startup for macOS and Linux: the agent, Chrome with a debug
# port, the extension loaded, and no chat sites opened until you choose one.
#
# The bash counterpart of `start-aida.ps1`, doing the same five steps in the
# same order for the same reasons. It is not a translation of that file — a
# third of it is Windows profile discovery and PowerShell quoting rules that
# have no meaning here — but the ordering is copied deliberately:
#
#   0. install npm dependencies on first run
#   1. the agent first, so the extension has something to pair with the moment
#      its worker starts
#   2. Chrome next
#   3. `Extensions.loadUnpacked` *after* launch, because `--load-extension` was
#      removed from Chrome and is now silently ignored — no error, the
#      extension simply never appears
#   4. name the browser, then verify
#
# Three deliberate differences from the Windows launcher, each one a decision
# rather than an omission:
#
#   * **It never kills a browser.** The Windows script kills every Chrome on the
#     machine unless `-NoKill` is passed, which is a footgun its own help text
#     warns about; both entry points pass the switch. There is no case here
#     where killing someone's browser is the helpful thing to do, so the
#     behaviour is simply absent rather than opt-out.
#
#   * **Only the isolated profile.** The Windows script can sync a real Chrome
#     profile by parsing `Local State`. Both entry points ask for `Isolated`
#     anyway, and copying a live profile is what [D62](../SUMMARIZE.md#d62)
#     records as arriving signed out — App-Bound Encryption ties cookies to the
#     profile path. So this creates one persistent directory per slot and
#     leaves it alone afterwards.
#
#   * **The agent logs to a file rather than to a window of its own.** The
#     Windows version opens a visible console because its log is the only place
#     several failures show up at all, and that reasoning holds. The mechanism
#     does not: the macOS equivalent is `osascript` driving Terminal, which
#     needs an Automation permission prompt — a TCC dialog on a first run, which
#     is exactly the kind of failure this script exists to avoid — and Linux has
#     no terminal you can assume. So the log is a named file, the path is
#     printed, and `--foreground` runs the agent here instead when you want to
#     watch it.

set -uo pipefail

PORT=19222
AGENT_PORT=8787
SLOT=""
INSTANCE=""
NO_AGENT=0
ENABLE_RELAY=0
HEADLESS=0
FOREGROUND=0

usage() {
  cat <<'USAGE'
usage: start-aida.sh [options]

  --port N          Chrome remote-debugging port (default 19222)
  --agent-port N    Agent HTTP port (default 8787)
  --slot NAME       Profile directory suffix, so a second browser gets its own
  --instance NAME   Bridge name for this browser (default: the port with a 'c')
  --no-agent        Skip starting the agent; one is already running
  --enable-relay    Enable relay runs for the agent this starts
  --headless        Run Chrome with no window
  --foreground      Run the agent in this terminal instead of in the background
  -h, --help        This
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT=$2; shift 2 ;;
    --agent-port) AGENT_PORT=$2; shift 2 ;;
    --slot) SLOT=$2; shift 2 ;;
    --instance) INSTANCE=$2; shift 2 ;;
    --no-agent) NO_AGENT=1; shift ;;
    --enable-relay) ENABLE_RELAY=1; shift ;;
    --headless) HEADLESS=1; shift ;;
    --foreground) FOREGROUND=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

CDP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$CDP_DIR/.." && pwd)

# Colour only when something is there to read it. A log file full of escape
# sequences is the thing `ansi.js` exists to clean up elsewhere; there is no
# reason to create more of it here.
if [ -t 1 ]; then
  Y=$'\033[33m'; G=$'\033[32m'; C=$'\033[36m'; R=$'\033[31m'; M=$'\033[35m'; D=$'\033[90m'; Z=$'\033[0m'
else
  Y=''; G=''; C=''; R=''; M=''; D=''; Z=''
fi
step() { printf '\n%s[%s] %s%s\n' "$Y" "$1" "$2" "$Z"; }
ok()   { printf '      %s%s%s\n' "$G" "$1" "$Z"; }
info() { printf '      %s%s%s\n' "$C" "$1" "$Z"; }
warn() { printf '      %s%s%s\n' "$M" "$1" "$Z"; }

# The agent's heap (D521): at least MIN_HEAP_MB. Node sizes its own limit from
# the machine's memory — about 4 GB with 16 GB of RAM, 2 GB with 8 — so only a
# smaller default is raised, and a machine that gives more keeps it. A limit
# already in NODE_OPTIONS is the person's own and is left as it is. Through
# NODE_OPTIONS rather than a flag on `node`, because the supervisor starts the
# agent as a second Node, which inherits the environment and not the flags.
#
#   agent_node_options <default heap MB> <current NODE_OPTIONS>
#
# prints the NODE_OPTIONS to start the agent with on the first line, and what
# was decided on the second.
MIN_HEAP_MB=4096
agent_node_options() {
  case " $2 " in
    *--max-old-space-size*|*--max_old_space_size*)
      printf '%s\nheap limit: NODE_OPTIONS sets it - kept\n' "$2"
      return ;;
  esac
  heap=${1:-0}
  case "$heap" in ''|*[!0-9]*) heap=0 ;; esac
  if [ "$heap" -lt "$MIN_HEAP_MB" ]; then
    printf '%s\nheap limit raised to %s MB (default was %s MB)\n' "${2:+$2 }--max-old-space-size=$MIN_HEAP_MB" "$MIN_HEAP_MB" "$heap"
  else
    printf '%s\nheap limit %s MB (default kept)\n' "$2" "$heap"
  fi
}
die()  { printf '\n%serror: %s%s\n' "$R" "$1" "$Z" >&2; exit 1; }

# Poll rather than sleep-then-look, for the reason step 4 gives: a fixed pause
# reported an empty answer often enough to look like a real failure.
wait_for() {
  local url=$1 tries=${2:-20} delay=${3:-0.5}
  local i=0
  while [ "$i" -lt "$tries" ]; do
    if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then return 0; fi
    sleep "$delay"
    i=$((i + 1))
  done
  return 1
}

# The pairing code, read back out of the agent's own banner.
#
# It exists nowhere else. The code is generated in memory with a ten-minute
# window and is deliberately never written to a file of its own, so the banner
# is the only place it appears — and this launcher detaches the agent into a log
# rather than giving it a console, which is precisely why the one thing you need
# at that moment was the one thing you could not see. Windows shows it because
# the agent gets a window there; this is the same fact, fetched.
#
# Read from `$1`, the size the log had before this agent started: the file is
# appended across runs and the supervisor restarts on a crash, so the last code
# in the whole file is not necessarily the live one.
#
# Anchored on the line above it, not on its shape. "Eight uppercase characters
# alone on a line" reads `REQUIRED` out of a stack trace and prints it as a
# pairing code — tried, and it did exactly that. So the bare code is only taken
# when the banner has just said `and enter:`, and the alphabet is checked too:
# the generator omits I, L, O and U so nothing is ambiguous read off a terminal,
# which also means a real English word cannot be a code.
#
# The already-paired banner puts the code at the end of its own line and needs
# neither guard.
# The pairing code, read back out of the agent's own banner.
#
# It exists nowhere else. The code is generated in memory with a ten-minute
# window and is deliberately never written to a file of its own, so the banner
# is the only place it appears — and this launcher detaches the agent into a log
# rather than giving it a console, which is precisely why the one thing you need
# at that moment was the one thing you could not see. Windows shows it because
# the agent gets a window there; this is the same fact, fetched.
#
# Two things make the answer the *live* code rather than a plausible dead one:
#
#   * **Only banners for this port count.** The log is appended across runs, and
#     an agent started on another port — a second checkout, a test, a `--agent-port`
#     run — leaves its banner here too. Found live: an agent up on 8787 with an
#     expired window, and the newest banner in its log announcing 8788. The
#     header line is followed by the URL, and that is what decides.
#
#   * **Read from `$1`**, the size the log had before this agent started, so a
#     restart earlier in the day cannot answer for the one just launched. The
#     already-running path passes 0 and relies on the port filter alone, which
#     is why it only asks when `/health` says the window is open — that bounds
#     it to an agent started in the last ten minutes.
#
# The bare code is anchored on the line above it rather than matched by shape.
# "Eight uppercase characters alone on a line" reads `REQUIRED` out of a log and
# prints it as a pairing code — tried, and it did exactly that. The alphabet is
# checked too: the generator omits I, L, O and U so nothing is ambiguous read
# off a terminal, which also means no English word can be a code.
read_pair_code() {
  local from=$1 i=0 code=''
  while [ "$i" -lt 10 ]; do
    code=$(tail -c "+$((from + 1))" "$AGENT_LOG" 2>/dev/null | awk -v port=":$AGENT_PORT" '
      BEGIN { mine = 1; header = 0; want = 0; code = "" }
      / AIDA agent / { header = 1; mine = 0; want = 0; next }
      header { mine = (index($0, port) > 0); header = 0; next }
      /Pairing code \(if you need to re-pair\): / { if (mine) { code = $NF; want = 0 } next }
      /and enter:/ { want = 1; next }
      want && mine && NF == 1 && length($1) == 8 && $1 ~ /^[0-9A-HJKMNP-TV-Z]+$/ { code = $1; want = 0 }
      END { if (code != "") print code }')
    [ -z "$code" ] || break
    sleep 0.2
    i=$((i + 1))
  done
  printf '%s' "$code"
}

printf '%s=== AIDA startup ===%s\n' "$Z" "$Z"
printf '%s    agent :%s  chrome :%s  root %s%s\n' "$D" "$AGENT_PORT" "$PORT" "$ROOT" "$Z"

# ---------------------------------------------------------- 0. dependencies
step 0 "Checking npm dependencies..."
command -v node >/dev/null 2>&1 || die "Node.js 20 or newer is required, but 'node' was not found."
command -v npm  >/dev/null 2>&1 || die "npm is required, but it was not found."
command -v curl >/dev/null 2>&1 || die "curl is required, but it was not found."

# Every runtime dependency, checked at the *root* node_modules: npm workspaces
# hoist the agent's packages there, so this is where they land even though they
# are declared in agent/package.json.
#
# Each one added to agent/package.json must be added here too. The list is a
# proxy for "npm install has run", and a dependency missing from it makes a
# stale checkout look ready: the packages already on disk survive a pull,
# install is skipped, and the first thing to need the new one fails with a
# module-not-found several steps from the cause.
REQUIRED=(
  "$ROOT/node_modules/express/package.json"
  "$ROOT/node_modules/@anthropic-ai/sdk/package.json"
  "$ROOT/node_modules/@modelcontextprotocol/sdk/package.json"
  "$ROOT/node_modules/node-llama-cpp/package.json"
  "$ROOT/node_modules/ws/package.json"
  "$ROOT/node_modules/undici/package.json"
)
missing=0
for f in "${REQUIRED[@]}"; do [ -f "$f" ] || missing=1; done
if [ "$missing" = "0" ]; then
  info "dependencies already installed."
else
  info "first run detected - running npm install..."
  ( cd "$ROOT" && npm install ) || die "npm install failed"
  for f in "${REQUIRED[@]}"; do
    [ -f "$f" ] || die "npm install completed but required agent packages are still missing."
  done
  ok "dependencies installed"
fi

# ---------------------------------------------------------------- 1. agent
step 1 "Starting the agent on port $AGENT_PORT..."
AGENT_LOG="$ROOT/.aida/agent.log"
if [ "$NO_AGENT" = "1" ]; then
  info "--no-agent set; assuming one is already running."
elif curl -fsS --max-time 3 "http://127.0.0.1:$AGENT_PORT/health" >/dev/null 2>&1; then
  # An existing agent is left alone, but not silently: relay is read from
  # config at startup, so an agent started without it cannot be talked into it
  # and the run would fail later for a reason nothing here would explain.
  if [ "$ENABLE_RELAY" = "1" ]; then
    relay=$(curl -fsS "http://127.0.0.1:$AGENT_PORT/health" | node -e \
      'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).relayEnabled))}catch{process.stdout.write("unknown")}})')
    [ "$relay" = "true" ] || die "The agent already on $AGENT_PORT has relay disabled. Stop it (./stop-aida.sh), then run this again."
  fi
  info "Already listening on $AGENT_PORT - leaving it alone."
  # And say where pairing stands, because "leaving it alone" is also the path a
  # second run of this script takes — the one where nothing starts, nothing
  # prints, and the code you came back for is ten minutes old in a file.
  pairing=$(curl -fsS "http://127.0.0.1:$AGENT_PORT/health" | node -e \
    'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const h=JSON.parse(s);process.stdout.write(h.pairing+" "+h.frontends)}catch{process.stdout.write("unknown 0")}})')
  status=${pairing%% *}
  frontends=${pairing##* }
  [ "$frontends" = "0" ] && info "not paired with any front-end yet." || info "paired with $frontends front-end(s)."
  if [ "$status" = "open" ]; then
    # From the start of the log, filtered by port: the newest banner this port
    # printed is this agent's, because the window being open means it started
    # in the last ten minutes.
    PAIR_CODE=$(read_pair_code 0)
    if [ -n "$PAIR_CODE" ]; then
      printf '\n      %sPairing code: %s%s%s\n' "$C" "$G" "$PAIR_CODE" "$Z"
      info "still open - the newest code in the log for port $AGENT_PORT."
      info "if it is refused, that agent was started elsewhere: ./stop-aida.sh, then run this again."
    else
      # An agent started by `npm start` printed its banner to its own terminal
      # and never to this file. Nothing here can recover the code; say so rather
      # than leave a blank where a code should be.
      warn "pairing is open, but no code in $AGENT_LOG - that agent was not started by this script."
      warn "look in the terminal it is running in, or stop it and run this again."
    fi
  else
    warn "the pairing window is '$status' - stop the agent (./stop-aida.sh) and run this again for a new code."
  fi
else
  mkdir -p "$ROOT/.aida"
  # Where this run's output begins. The log is appended across runs and the
  # supervisor restarts on a crash, so "the last code in the file" is not
  # necessarily this agent's — reading from a recorded offset is what makes the
  # code printed below the one that is live.
  heap_default=$(node -e "process.stdout.write(String(Math.round(require('v8').getHeapStatistics().heap_size_limit/1048576)))" 2>/dev/null)
  heap_decided=$(agent_node_options "$heap_default" "${NODE_OPTIONS:-}")
  AGENT_NODE_OPTIONS=$(printf '%s\n' "$heap_decided" | sed -n 1p)
  info "$(printf '%s\n' "$heap_decided" | sed -n 2p)"
  log_from=0
  [ ! -f "$AGENT_LOG" ] || log_from=$(wc -c <"$AGENT_LOG" | tr -d ' ')
  # `supervisor.js`, not `index.js`: llama.cpp can abort the process outright,
  # and this is the launcher a session actually goes through — a supervisor that
  # only `npm start` reached would never run here. That exact mismatch is what
  # [D88](../SUMMARIZE.md#d88) records.
  if [ "$FOREGROUND" = "1" ]; then
    info "running the agent in this terminal; Ctrl-C stops it."
    cd "$ROOT" || die "cannot enter $ROOT"
    relay_flag=false
    [ "$ENABLE_RELAY" = "0" ] || relay_flag=true
    exec env AIDA_PORT="$AGENT_PORT" AIDA_RELAY_ENABLED="$relay_flag" NODE_OPTIONS="$AGENT_NODE_OPTIONS" \
      node agent/src/supervisor.js
  fi
  # `exec` inside the backgrounded subshell, and every one of the three
  # descriptors redirected. Both halves are load-bearing and the first one was
  # wrong first time round.
  #
  # `cmd1 && cmd2 >log &` backgrounds the *whole list*, and the redirection
  # binds to `cmd2` alone — so the subshell running the list keeps the script's
  # own stdout, and it waits for node rather than exiting. The launcher's stdout
  # is then held open for as long as the agent lives. Nothing hangs when you run
  # this in a terminal, because a terminal has no reader waiting for EOF; pipe
  # it into anything at all — `| tail`, `| tee`, a CI step, `$(...)` — and the
  # launcher appears never to finish, long after it has printed "ready".
  #
  # `exec` replaces the subshell with node, so there is no extra process holding
  # anything, and `$!` is then genuinely node's pid rather than a wrapper's.
  # `</dev/null` is the same guarantee the runner gives a shell job: a process
  # nobody is watching must not be able to block on input.
  #
  # `nohup` so closing this terminal does not take the agent with it. The log is
  # appended rather than truncated: a crash loop is worth more than the last run
  # alone, and the supervisor restarts in about a second.
  relay_flag=false
  [ "$ENABLE_RELAY" = "0" ] || relay_flag=true
  (
    cd "$ROOT" || exit 1
    exec env AIDA_PORT="$AGENT_PORT" AIDA_RELAY_ENABLED="$relay_flag" NODE_OPTIONS="$AGENT_NODE_OPTIONS" \
      nohup node agent/src/supervisor.js >>"$AGENT_LOG" 2>&1 </dev/null
  ) &
  echo $! >"$ROOT/.aida/agent.pid"
  if wait_for "http://127.0.0.1:$AGENT_PORT/health"; then
    ok "agent is up (pid $(cat "$ROOT/.aida/agent.pid"))"
    info "log: $AGENT_LOG"
    info "watch it with: tail -f \"$AGENT_LOG\""
    PAIR_CODE=$(read_pair_code "$log_from")
    if [ -n "$PAIR_CODE" ]; then
      printf '\n      %sPairing code: %s%s%s\n' "$C" "$G" "$PAIR_CODE" "$Z"
      info "enter it on the Setup page; it expires in 10 minutes."
    else
      warn "could not read the pairing code from the log - look for it with:"
      warn "  grep -A2 'and enter:' \"$AGENT_LOG\" | tail -3"
    fi
  else
    printf '\n%s--- last 20 lines of %s ---%s\n' "$D" "$AGENT_LOG" "$Z"
    tail -20 "$AGENT_LOG" 2>/dev/null
    die "agent did not answer /health on $AGENT_PORT"
  fi
fi

# --------------------------------------------------------------- 2. chrome
step 2 "Launching Chrome with CDP on port $PORT..."
[ -n "$SLOT" ] || SLOT="$PORT"
PROFILE_DIR="$CDP_DIR/profiles/isolated-$SLOT"

if curl -fsS --max-time 3 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
  info "CDP already live on $PORT - reusing it."
else
  # An explicit override wins and skips the search entirely, so the error below
  # can honestly tell you to set it.
  CHROME="${CHROME_BIN:-}"
  [ -z "$CHROME" ] || [ -x "$CHROME" ] || die "CHROME_BIN is set to '$CHROME', which is not an executable."
  [ -n "$CHROME" ] || for candidate in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    google-chrome google-chrome-stable chromium chromium-browser
  do
    if [ -x "$candidate" ]; then CHROME=$candidate; break; fi
    if command -v "$candidate" >/dev/null 2>&1; then CHROME=$(command -v "$candidate"); break; fi
  done
  [ -n "$CHROME" ] || die "Google Chrome was not found. Install it, or set CHROME_BIN and run again."
  info "chrome: $CHROME"

  if [ -d "$PROFILE_DIR" ]; then
    info "reusing persistent profile $PROFILE_DIR (sessions preserved)"
  else
    # Created empty, never copied from a live profile. A copy arrives signed out
    # anyway — App-Bound Encryption ties cookies to the profile path — and
    # re-copying on every launch is what used to overwrite the login made inside
    # it ([D35](../SUMMARIZE.md#d35)).
    info "creating persistent profile $PROFILE_DIR"
    mkdir -p "$PROFILE_DIR"
  fi

  ARGS=(
    "--remote-debugging-port=$PORT"
    # `--remote-allow-origins=*` is deliberately absent. Chrome added that origin
    # check to stop web pages connecting to a local debug port and driving the
    # browser, and this profile holds real cookies. Node CDP clients send no
    # Origin header, so they do not need it turned off.
    "--remote-debugging-address=127.0.0.1"
    "--disable-infobars"
    "--no-first-run"
    "--no-default-browser-check"
    "--user-data-dir=$PROFILE_DIR"
    "--profile-directory=Default"
  )

  if [ "$HEADLESS" = "1" ]; then
    # The UA override is a requirement of headless mode rather than a tweak.
    # On a fresh profile, headless was served Cloudflare's "Just a moment…" and
    # never got past it, while the identical headed run on an identically empty
    # profile loaded the site fine — the word "Headless" in the UA was the whole
    # difference ([D62](../SUMMARIZE.md#d62)). Derived from the binary so it
    # cannot drift into advertising a Chrome version that is not running.
    major=$("$CHROME" --version 2>/dev/null | grep -oE '[0-9]+' | head -1)
    [ -n "$major" ] || major=131
    case "$(uname -s)" in
      Darwin) ua_os="Macintosh; Intel Mac OS X 10_15_7" ;;
      *)      ua_os="X11; Linux x86_64" ;;
    esac
    ARGS+=(
      # `new`, not the old headless: the old one cannot load extensions at all.
      "--headless=new"
      # Headless picks a small default viewport and every site adapter was
      # written against the desktop composer. Narrow is a different DOM.
      "--window-size=1280,900"
      # A hidden tab was measured at 0 rAF frames in 3s with setTimeout clamped
      # to ~1 tick/second. The chat SPA still has to process its own streamed
      # reply, so it must not be throttled.
      "--disable-background-timer-throttling"
      "--disable-renderer-backgrounding"
      "--disable-backgrounding-occluded-windows"
      "--user-agent=Mozilla/5.0 ($ua_os) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$major.0.0.0 Safari/537.36"
    )
  fi

  # Started on a blank tab, not on the Setup page: the extension id — and so
  # that page's URL — does not exist until the extension is loaded in step 3.
  ARGS+=("about:blank")

  nohup "$CHROME" "${ARGS[@]}" >/dev/null 2>&1 &
  wait_for "http://127.0.0.1:$PORT/json/version" 40 0.5 \
    || die "Chrome did not expose CDP on $PORT"
  ok "CDP online"
fi

# ------------------------------------------------------------ 3. extension
# Unconditional, every launch. `Extensions.loadUnpacked` against an
# already-loaded path is a real reload — verified by marking the live service
# worker and watching both the marker and the targetId change — so a warm
# browser picks up code changes without being restarted, and a cold one needs
# this anyway because loadUnpacked does not survive a browser restart
# ([D42](../SUMMARIZE.md#d42)).
step 3 "Reloading the AIDA extension (--load-extension no longer works)..."
export CHROME_PORT="$PORT"
load_out=$(node "$CDP_DIR/load-extension.mjs" 2>&1); load_code=$?
printf '%s%s%s\n' "$D" "$load_out" "$Z"

# A failed reload is fatal. Warning and continuing leaves the *previous* build
# running: the extension is present, the worker is alive, every surface looks
# healthy, and the code on disk is not what is executing — so every symptom
# after that points somewhere else.
[ "$load_code" -eq 0 ] || die "the extension did not reload - Chrome is running whatever was loaded before, not the code on disk"

ext_id=$(printf '%s' "$load_out" | grep -oE 'chrome-extension://[a-p]{32}' | head -1 | sed 's|chrome-extension://||')
verb=$(printf '%s' "$load_out" | grep -oE 'extension (loaded|reloaded):' | head -1 | awk '{print $2}' | tr -d ':')
ok "extension ${verb:-loaded} (${ext_id:-unknown})"

# Tell the extension its name and whether it has a window.
#
# Every launch, headed included: profiles are reused, so one headless run would
# leave the flag set and the panel would keep calling a visible browser hidden.
#
# The name is derived from the port — 19222 becomes '19222c', where c is chrome
# — because the extension's built-in default is right for exactly one browser
# and wrong for the second, and two browsers answering to one name is the
# collision that presents as intermittent `tab_closed` ([D152](../SUMMARIZE.md#d152)).
#
# It is not only a label: the panel writes its own CDP port beside the name, and
# Page, Tabs, Selector and Screenshot read the browser on that port — so an
# unnamed browser is one whose Chat tab drives someone else's Chrome
# ([D153](../SUMMARIZE.md#d153)). Which is why failing here is fatal.
#
# `--id` is passed because step 3 already knows it. Without it the helper takes
# the first extension service worker in the profile, and a seeded profile has
# several ([D143](../SUMMARIZE.md#d143)).
[ -n "$INSTANCE" ] || INSTANCE="${PORT}c"
name_args=("$INSTANCE")
if [ "$HEADLESS" = "1" ]; then name_args+=(--headless); else name_args+=(--headed); fi
[ -z "$ext_id" ] || name_args+=(--id "$ext_id")

name_out=$(node "$CDP_DIR/set-instance.mjs" "${name_args[@]}" 2>&1); name_code=$?
printf '%s%s%s\n' "$D" "$name_out" "$Z"

# Land on Setup rather than a blank tab, and open it *before* the naming check
# below can abort. That ordering is the fix rather than an accident: naming
# failed once and the launcher exited at the check, so the Setup page — the one
# place the name can be set by hand, which is exactly what the error tells you
# to do — was never opened. One failure presented as two.
#
# Never fatal: the environment is already up, and a convenience tab is not worth
# failing it. Skipped headless, where there is no window to show it in.
if [ "$HEADLESS" != "1" ] && [ -n "$ext_id" ]; then
  node "$CDP_DIR/open-options.mjs" "$ext_id" 2>&1 | sed "s/^/  /" || true
fi

[ "$name_code" -eq 0 ] || die "could not name this browser '$INSTANCE'. It would attach under the extension's default name - colliding with the other browser if one is running - and its Chat tab would read whichever Chrome the agent defaults to rather than this one. Set the Browser name on the Setup page that just opened, then run this again."

# -------------------------------------------------------------- 4. verify
step 4 "Checking the agent and browser connection..."
attached=""
i=0
while [ "$i" -lt 20 ]; do
  attached=$(curl -fsS --max-time 5 "http://127.0.0.1:$AGENT_PORT/health" 2>/dev/null | node -e \
    'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write((JSON.parse(s).browsers||[]).join(", "))}catch{}})') || break
  [ -z "$attached" ] || break
  sleep 0.5
  i=$((i + 1))
done
if [ -n "$attached" ]; then
  info "browsers attached: $attached"
else
  warn "no browser attached yet - the worker may be blocked by Chrome's Keep/Remove review prompt"
fi

# What this machine can run commands with. The reason this launcher exists at
# all: before shells were probed rather than assumed, every shell surface was
# simply absent here and `/health` said `powershell: null`
# ([D160](../SUMMARIZE.md#d160)).
shells=$(curl -fsS --max-time 5 "http://127.0.0.1:$AGENT_PORT/health" 2>/dev/null | node -e \
  'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const h=JSON.parse(s);process.stdout.write((h.shells||[]).map(x=>x.label).join(", ")+(h.defaultShell?" (default "+h.defaultShell+")":""))}catch{}})')
[ -z "$shells" ] || info "shells: $shells"

printf '\n%s=== ready ===%s\n' "$G" "$Z"
printf '%s  agent    http://127.0.0.1:%s/health%s\n' "$D" "$AGENT_PORT" "$Z"
[ "$NO_AGENT" = "1" ] || [ "$FOREGROUND" = "1" ] || printf '%s  log      %s%s\n' "$D" "$AGENT_LOG" "$Z"
printf '%s  chrome   http://127.0.0.1:%s/json/version%s\n' "$D" "$PORT" "$Z"
[ -z "$ext_id" ] || printf '%s  options  chrome-extension://%s/options/index.html%s\n' "$D" "$ext_id" "$Z"
printf '%s  Sites stay closed until Models -> click a model name.%s\n' "$D" "$Z"
