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

# Both through `argv`, never interpolated into the script's text. A folder
# named `" & do shell script "` is a name somebody is allowed to give a folder,
# and building the source around it would make it a command.
out=$(osascript "$HERE/pick.applescript" "$TITLE" "$START_IN" 2>/dev/null)
status=$?

# osascript itself failing — a syntax error, or automation refused outright —
# rather than the dialog being answered. Told apart because the AppleScript
# reports its own errors as JSON and returns 0 doing it.
if [ $status -ne 0 ] || [ -z "$out" ]; then
  fail picker_failed "the file dialog could not be opened (osascript exited $status)."
fi

printf '%s' "$out"
