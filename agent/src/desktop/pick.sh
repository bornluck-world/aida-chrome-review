#!/usr/bin/env bash
#
# The macOS file dialog, for Attach in the panel. The other half of pick.ps1.
#
# Same contract as that file, deliberately: one line of JSON on stdout, every
# failure reported rather than thrown, and a dismissed dialog answered as
# `ok:true, cancelled:<why>` rather than as an error. `pick.js` parses both and
# cannot tell which one answered.
#
# It exists for the reason pick.ps1 gives at length: `<input type="file">` hands
# back a name with no directory, and what Attach sends is a *path*. So the
# dialog is opened by the half of AIDA that is already on the machine.
#
# **`choose file`, not a framework.** macOS ships the dialog as an AppleScript
# verb, so there is no counterpart here to the WinForms setup, the STA
# apartment or the invisible owner window — the three things that make the
# Windows file long. This one passes two arguments in and hands the answer on.
#
# **Asked by an app of its own, so it is in front.** Run by `osascript`, the
# dialog belongs to a process macOS never puts in front, and it opened behind
# the browser; asking the Finder to host it fixed that only once an Automation
# permission was granted, and opened behind again whenever it was not. So
# pick.applescript is compiled into a small app, "AIDA Files", kept in the
# user's Caches and rebuilt when the script changes, and launched with `open`.
# LaunchServices brings an app it launches to the front, the dialog is that
# app's own, and nothing has to be allowed. `osascript` is what is left when
# the app cannot be built or launched.
#
# **A symlink stays a symlink.** pick.ps1 turns on `DereferenceLinks` because a
# `.lnk` is a few hundred bytes of link data the model would read instead of
# the file. There is nothing to turn on here: a Finder alias is resolved by
# `choose file` itself, and a POSIX symlink is followed by every read that
# happens later.
#
# bash 3.2 compatible on purpose: that is what macOS ships at /bin/bash, and a
# script that needs a newer one is a script that fails on the machine it was
# written for. It is also why the AppleScript is a file of its own — 3.2
# cannot parse a here-document inside `$( )`.

set -u

HERE=$(cd "$(dirname "$0")" && pwd)
START_IN=
TITLE='Attach files'

while [ $# -gt 0 ]; do
  case "$1" in
    --start-in) START_IN=$2; shift 2 ;;
    --title) TITLE=$2; shift 2 ;;
    *) shift ;;
  esac
done

# Failures are printed and exit 0, so the caller parses an answer rather than
# guessing from an exit code. Same shape as capture.sh's `fail`.
fail() {
  printf '{"ok":false,"error":"%s","detail":"%s"}' "$1" "$2"
  exit 0
}

command -v osascript >/dev/null 2>&1 || \
  fail picker_no_osascript "osascript is not on this machine, so the file dialog cannot be opened."

[ -f "$HERE/pick.applescript" ] || \
  fail picker_script_missing "pick.applescript is not beside pick.sh, so there is no dialog to open."

# Gone if it was deleted, or on a volume that is no longer mounted — in which
# case macOS picks its own starting point rather than the dialog failing to
# open at all. The same check pick.ps1 makes, and for the same reason.
if [ -n "$START_IN" ] && [ ! -d "$START_IN" ]; then
  START_IN=
fi

# Arguments go in through `--env` and `argv`, never interpolated into the
# script's text. A folder named `" & do shell script "` is a name somebody is
# allowed to give a folder, and building the source around it would make it a
# command.

# The app, built from pick.applescript and named by a hash of it, so an edited
# script is a new app rather than a stale one. Built beside its final place
# and moved in, so a build cut short never leaves half an app to launch.
CACHE=${AIDA_PICK_CACHE:-$HOME/Library/Caches/AIDA}
APP=
if command -v osacompile >/dev/null 2>&1 && command -v shasum >/dev/null 2>&1; then
  hash=$(shasum "$HERE/pick.applescript" | cut -c1-16)
  APP="$CACHE/pick-$hash/AIDA Files.app"
  if [ ! -d "$APP" ]; then
    build=
    if mkdir -p "$CACHE" && build=$(mktemp -d "$CACHE/build.XXXXXX") \
      && osacompile -o "$build/AIDA Files.app" "$HERE/pick.applescript" >/dev/null 2>&1; then
      rm -rf "$CACHE"/pick-*
      mv "$build" "$CACHE/pick-$hash" 2>/dev/null
    fi
    [ -n "$build" ] && rm -rf "$build"
    [ -d "$APP" ] || APP=
  fi
fi

if [ -n "$APP" ]; then
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/aida-pick.XXXXXX") || WORK=
fi

if [ -n "$APP" ] && [ -n "$WORK" ]; then
  ANSWER="$WORK/answer.json"
  # `open` starts the app, so it is not this script's child and the agent's
  # tree kill does not reach it. A dialog left open too long is closed here:
  # the agent sends TERM before it kills, and the app said its pid on the way
  # up. Its own pid only, so another agent's dialog is left alone.
  close_app() {
    if [ -s "$ANSWER.pid" ]; then
      kill "$(cat "$ANSWER.pid")" 2>/dev/null
    fi
    rm -rf "$WORK"
  }
  trap 'close_app; exit 0' TERM INT HUP

  # In the background and waited on, because bash runs a trap only between
  # commands: a foreground `open -W` would hold it off until the dialog closed.
  # `AIDA_PICK_OPEN_FLAGS` is for the tests, which launch without taking the
  # front from whoever is running them.
  # shellcheck disable=SC2086
  open -n -W ${AIDA_PICK_OPEN_FLAGS:-} \
    --env "AIDA_PICK_TITLE=$TITLE" --env "AIDA_PICK_START=$START_IN" --env "AIDA_PICK_OUT=$ANSWER" \
    -a "$APP" >/dev/null 2>&1 &
  wait $!
  status=$?
  trap - TERM INT HUP

  if [ -s "$ANSWER" ]; then
    cat "$ANSWER"
    rm -rf "$WORK"
    exit 0
  fi
  rm -rf "$WORK"
  # Launched and gone without a word: quit from the Dock, or it crashed. The
  # person has seen a dialog and closed it, so a second one is not opened.
  if [ $status -eq 0 ]; then
    printf '{"ok":true,"cancelled":"dismissed"}'
    exit 0
  fi
  # Not launched at all, so on to osascript.
fi

out=$(osascript "$HERE/pick.applescript" "$TITLE" "$START_IN" 2>/dev/null)
status=$?

# osascript itself failing — a syntax error, or automation refused outright —
# rather than the dialog being answered. Told apart because the AppleScript
# reports its own errors as JSON and returns 0 doing it.
if [ $status -ne 0 ] || [ -z "$out" ]; then
  fail picker_failed "the file dialog could not be opened (osascript exited $status)."
fi

printf '%s' "$out"
