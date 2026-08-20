#!/usr/bin/env bash
#
# Photographs of the screen, for the panel. The macOS half of capture.ps1.
#
# Same contract as that file, deliberately: one line of JSON on stdout, every
# failure reported rather than thrown, and a cancelled interactive capture
# answered as `ok:true, cancelled:<why>` rather than as an error. `capture.js`
# parses both and cannot tell which one answered.
#
# **This is not a port.** `screencapture` is a system tool that already does
# what the Windows file had to build out of GDI, so almost all of that file has
# no counterpart here — no bitmap, no overlay form, no DPI call, no P/Invoke to
# avoid. What is left is choosing the arguments and reporting honestly.
#
# Three places where macOS genuinely differs from Windows, stated rather than
# papered over, because a capture that quietly photographs something other than
# what was asked for is the failure this whole area is written against:
#
#   1. `screencapture` writes one file per screen and has no flag for "the whole
#      virtual desktop as one image". With several displays, `desktop` therefore
#      captures the **main** display and says so in `scope`. Per-display entries
#      cover the rest, and the panel already offers them.
#   2. There is no non-interactive "the window in front". Windows takes the
#      foreground window, which D134 records as surprising — at the moment you
#      click, the window in front is the browser. Here `window` starts macOS's
#      own window picker, so the user points at the one they mean. Better
#      behaviour, arrived at by not having the other option.
#   3. Screen Recording permission is a thing this script cannot test for.
#      Without it macOS hands back a picture of the wallpaper with every window
#      missing — a capture that succeeds and is wrong. There is no CLI probe for
#      it that survives SIP, so it is not guessed at here; `capture.js` says what
#      the symptom looks like instead.
#
# bash 3.2 compatible on purpose: that is what macOS ships at /bin/bash, and a
# script that needs a newer one is a script that fails on the machine it was
# written for.

set -u

MODE=desktop
OUT=
MONITOR=0
TIMEOUT=45

while [ $# -gt 0 ]; do
  case "$1" in
    --mode) MODE=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --monitor) MONITOR=$2; shift 2 ;;
    --timeout) TIMEOUT=$2; shift 2 ;;
    *) shift ;;
  esac
done

# Failures are printed and exit 0, so the caller parses an answer rather than
# guessing from an exit code. Same shape as capture.ps1's `Fail`.
fail() {
  printf '{"ok":false,"error":"%s","detail":"%s"}' "$1" "$2"
  exit 0
}

cancelled() {
  printf '{"ok":true,"cancelled":"%s"}' "$1"
  exit 0
}

command -v screencapture >/dev/null 2>&1 || \
  fail no_capture_tool "screencapture is not on this machine, so the screen cannot be photographed."

# ---------------------------------------------------------------------------
# What there is to choose from.
#
# `system_profiler` is the always-present answer and the slow one, which is why
# the panel asks once when its menu first opens rather than on a timer. Parsed
# as text rather than as its JSON, because bash 3.2 has no JSON parser and
# pulling one in for two fields would be the larger dependency.
#
# It reads no pixels, so it still answers when the screen is locked - the same
# property the Windows one has, and for the same reason: the panel has to be
# able to draw its menu whatever the screen is doing.
# ---------------------------------------------------------------------------
if [ "$MODE" = "monitors" ]; then
  list=$(system_profiler SPDisplaysDataType 2>/dev/null | awk '
    # `n = 0` is load-bearing. An uninitialised awk variable used as a subscript
    # is the empty string, not zero — so `widths[n]` wrote to `widths[""]` while
    # the loop below read `widths[0]`, and every display came back with no size
    # at all. Nothing errors; the JSON is simply `"width":` with a hole in it.
    BEGIN { n = 0 }
    /Resolution:/ {
      w = ""; h = ""
      for (i = 1; i <= NF; i++) if ($i == "x") { w = $(i-1); h = $(i+1) }
      gsub(/[^0-9]/, "", w); gsub(/[^0-9]/, "", h)
      if (w != "" && h != "") { widths[n] = w; heights[n] = h; primary[n] = 0; n++ }
    }
    /Main Display: Yes/ { if (n > 0) primary[n-1] = 1 }
    END {
      out = ""
      for (i = 0; i < n; i++) {
        if (i > 0) out = out ","
        out = out "{\"index\":" i ",\"width\":" widths[i] ",\"height\":" heights[i] \
              ",\"x\":0,\"y\":0,\"primary\":" (primary[i] ? "true" : "false") "}"
      }
      printf "%s", out
    }')
  # An empty list is not an error: a headless Mac has no displays and the panel
  # showing no per-display entries is the correct drawing of that.
  printf '{"ok":true,"monitors":[%s]}' "$list"
  exit 0
fi

[ -n "$OUT" ] || fail no_output "No output path was given."

# ---------------------------------------------------------------------------
# The arguments for this mode.
#
# `-x` silences the shutter, which is not decoration: a capture the panel took
# on somebody's behalf should not announce itself across the room. `-o` drops
# the window shadow, so a window capture is the window rather than the window
# plus a soft grey rim of whatever was behind it.
# ---------------------------------------------------------------------------
INTERACTIVE=0
case "$MODE" in
  desktop)
    # `-m` only when it would mean something. On a single-display machine the
    # flag is a no-op and leaving it off keeps the common case exactly as
    # `screencapture` would do it by hand.
    count=$(system_profiler SPDisplaysDataType 2>/dev/null | grep -c 'Resolution:')
    if [ "${count:-1}" -gt 1 ]; then
      ARGS="-x -m"
      SCOPE="main display"
    else
      ARGS="-x"
      SCOPE="desktop"
    fi
    ;;
  monitor)
    # `-D` is 1-based and the rest of AIDA counts displays from zero, which is
    # the sort of difference that produces an off-by-one photograph of the wrong
    # screen. Converted here, once, next to the flag it belongs to.
    ARGS="-x -D $((MONITOR + 1))"
    SCOPE="display $((MONITOR + 1))"
    ;;
  window)
    ARGS="-x -o -i -W"
    SCOPE="window"
    INTERACTIVE=1
    ;;
  region)
    # `-s` is mouse selection *only*. Without it space toggles into window mode,
    # so a drag that was meant to be a region comes back as somebody's whole
    # window - which is a different picture, taken successfully.
    ARGS="-x -i -s"
    SCOPE="region"
    INTERACTIVE=1
    ;;
  *)
    fail bad_mode "Unknown mode $MODE."
    ;;
esac

rm -f "$OUT" 2>/dev/null

if [ "$INTERACTIVE" = "1" ]; then
  # Waited on rather than blocked on, so an overlay nobody answers has an end.
  # The alternative is a crosshair left on a stranger's screen until the
  # transport gives up, with nothing reading the answer when it finally comes.
  screencapture $ARGS "$OUT" >/dev/null 2>&1 &
  pid=$!
  waited=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$waited" -ge "$TIMEOUT" ]; then
      kill "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
      rm -f "$OUT" 2>/dev/null
      cancelled timeout
    fi
    sleep 1
    waited=$((waited + 1))
  done
  wait "$pid" 2>/dev/null
  status=$?
else
  screencapture $ARGS "$OUT" >/dev/null 2>&1
  status=$?
fi

# Escape during an interactive capture leaves no file behind, and so does a
# click that selected nothing. The two are indistinguishable from here and both
# mean the same thing to the caller - the user did not choose a picture - so
# they are reported as one answer rather than as a guess between two.
if [ ! -s "$OUT" ]; then
  if [ "$INTERACTIVE" = "1" ]; then
    cancelled escape
  fi
  fail capture_failed "screencapture wrote no image (exit $status)."
fi

# ---------------------------------------------------------------------------
# How big it came out.
#
# Measured from the file rather than from what was asked for, because those are
# not the same number: a Retina display captures at its backing scale, so a
# 1440-point display hands back 2880 pixels. Reporting the request would put the
# wrong dimensions on an attachment that is about to be described by a model.
#
# `sips` ships with macOS. `file` is the fallback for the case where it does
# not answer, and a capture with unknown dimensions is still a capture - the
# image is what matters and `capture.js` only passes the numbers through.
# ---------------------------------------------------------------------------
W=$(sips -g pixelWidth "$OUT" 2>/dev/null | awk '/pixelWidth/ { print $2 }')
H=$(sips -g pixelHeight "$OUT" 2>/dev/null | awk '/pixelHeight/ { print $2 }')
[ -n "${W:-}" ] || W=0
[ -n "${H:-}" ] || H=0

printf '{"ok":true,"width":%s,"height":%s,"path":"%s","scope":"%s"}' "$W" "$H" "$OUT" "$SCOPE"
