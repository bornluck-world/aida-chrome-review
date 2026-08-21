#!/usr/bin/env bash
#
# Start or resume AIDA's second browser on CDP port 19223, on macOS or Linux.
#
# The counterpart of `start-aida-19223.ps1`, and the same shape: a thin entry
# point at the repository root, because that is where you run it from, over a
# shared implementation in `cdp/` that sits with the tooling it drives.
#
# Uses the persistent `cdp/profiles/isolated-19223c` directory. Sign-ins,
# extension storage, pairing and the browser name survive Chrome restarts.
#
# Resumable: run it again and it reuses a live agent and a live CDP port,
# reloads the extension, and carries on.
set -euo pipefail
exec "$(cd "$(dirname "$0")" && pwd)/cdp/start-aida.sh" \
  --port 19223 --slot 19223c --instance 19223c --enable-relay "$@"
