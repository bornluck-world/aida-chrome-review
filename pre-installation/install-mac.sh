#!/usr/bin/env bash
#
# Install AIDA's prerequisites on macOS: Git, Node.js, Python, Visual Studio
# Code, the Codex extension for VS Code, Google's Antigravity CLI (agy), and
# Cloudflare's tunnel client (cloudflared).
#
# No Homebrew and no Xcode. Everything comes from its vendor's own prebuilt
# download, is checked against the vendor's published SHA-256, and is installed
# where that vendor's installer would put it:
#
#   Git      GitHub's standalone build (desktop/dugite-native) -> /usr/local/git
#   Node.js  nodejs.org, the current LTS .pkg                  -> /usr/local/bin
#   Python   python.org, the latest 3.x .pkg                    -> /Library/Frameworks
#   VS Code  code.visualstudio.com, universal .zip              -> /Applications
#   Codex    code --install-extension openai.chatgpt
#   agy      Google's own installer, as Google publishes it   -> ~/.gemini/bin
#            (curl -fsSL https://antigravity.google/cli/install.sh | bash;
#            Google publishes no checksum for it, so none is checked here)
#   cloudflared  Cloudflare's GitHub release, the darwin .tgz     -> /usr/local/bin
#
# Safe to run again. A tool that is already installed, from anywhere (nvm,
# python.org, MacPorts, a VS Code dragged in by hand), is only reported, never
# installed a second time. Asks for your password (sudo) only for what it
# actually installs.
#
#   ./pre-installation/install-mac.sh            install what is missing
#   ./pre-installation/install-mac.sh --dry-run  say what it would do, change nothing
#
set -euo pipefail

CODEX_EXTENSION="openai.chatgpt"   # "Codex – OpenAI's coding agent" on the VS Code Marketplace
GIT_HOME="/usr/local/git"
BIN="/usr/local/bin"
VSCODE_APP="/Applications/Visual Studio Code.app"
VSCODE_CLI="$VSCODE_APP/Contents/Resources/app/bin/code"

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run|-n) DRY_RUN=1 ;;
    -h|--help) sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
die()  { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
run()  { if [ "$DRY_RUN" = 1 ]; then printf '  would run: %s\n' "$*"; else "$@"; fi; }

[ "$(uname -s)" = "Darwin" ] || die "This script is for macOS."

WORK="$(mktemp -d -t aida-preinstall)"
trap 'rm -rf "$WORK"' EXIT

# macOS ships /usr/bin/git and /usr/bin/python3 as stubs whose only job is to
# offer to install Xcode's Command Line Tools. They count as installed only
# when those tools are really there — and running one to ask its version would
# pop the very dialog this script exists to avoid, so they are never run.
has_clt() { xcode-select -p >/dev/null 2>&1; }
have() {
  local path
  path="$(command -v "$1" 2>/dev/null)" || return 1
  case "$path" in
    /usr/bin/*) has_clt ;;
    *) return 0 ;;
  esac
}
version_of() { "$@" --version 2>&1 | head -1; }

# JSON without jq or Python: JavaScript for Automation ships with every macOS.
# `json FILE EXPR` evaluates EXPR with the parsed file as `d`.
json() {
  osascript -l JavaScript -e '
    ObjC.import("Foundation");
    function run(a) {
      const text = $.NSString.stringWithContentsOfFileEncodingError(a[0], $.NSUTF8StringEncoding, null).js;
      const d = JSON.parse(text);
      const out = eval(a[1]);
      if (out === undefined || out === null || out === "") throw new Error("nothing found");
      return out;
    }' "$1" "$2"
}

fetch() { curl -fsSL --retry 3 --proto '=https' --tlsv1.2 "$1" -o "$2"; }

verify_sha256() {  # file expected-hash
  local actual
  actual="$(shasum -a 256 "$1" | cut -d' ' -f1)"
  [ "$actual" = "$2" ] || die "Checksum mismatch for $(basename "$1"): expected $2, got $actual"
  ok "checksum verified"
}

need_bin_dir() { [ -d "$BIN" ] || run sudo mkdir -p "$BIN"; }

# --- Git ----------------------------------------------------------------------

install_git() {
  local arch url sha file
  arch="$([ "$(uname -m)" = arm64 ] && echo arm64 || echo x64)"
  fetch "https://api.github.com/repos/desktop/dugite-native/releases/latest" "$WORK/git.json"
  url="$(json "$WORK/git.json" "d.assets.map(a => a.browser_download_url).find(u => u.endsWith('-macOS-$arch.tar.gz'))")"
  ok "$(basename "$url")"
  if [ "$DRY_RUN" = 1 ]; then
    printf '  would install to %s, with a git command in %s\n' "$GIT_HOME" "$BIN"
    return
  fi
  file="$WORK/git.tar.gz"
  fetch "$url" "$file"
  fetch "$url.sha256" "$WORK/git.sha256"
  sha="$(head -c 64 "$WORK/git.sha256")"
  verify_sha256 "$file" "$sha"

  sudo rm -rf "$GIT_HOME"
  sudo mkdir -p "$GIT_HOME"
  sudo tar -xzf "$file" -C "$GIT_HOME"
  need_bin_dir

  # Not a symlink. This build is not relocatable on its own — GitHub Desktop
  # tells it where it lives through the environment every time it runs it, and
  # without that, `git clone https://…` fails with "remote-https is not a git
  # command". The wrapper does what GitHub Desktop does.
  sudo tee "$BIN/git" >/dev/null <<WRAP
#!/bin/sh
# Installed by aida-chrome/pre-installation/install-mac.sh
ROOT="$GIT_HOME"
export GIT_EXEC_PATH="\$ROOT/libexec/git-core"
export GIT_TEMPLATE_DIR="\$ROOT/share/git-core/templates"
export PREFIX="\$ROOT"
exec "\$ROOT/bin/git" "\$@"
WRAP
  sudo chmod 755 "$BIN/git"
  ok "$(version_of "$BIN/git")"
}

say "Git"
if have git; then
  ok "already installed: $(version_of git)  ($(command -v git))"
else
  install_git
fi

# --- Node.js ------------------------------------------------------------------

install_node() {
  local version name sha
  fetch "https://nodejs.org/dist/index.json" "$WORK/node.json"
  version="$(json "$WORK/node.json" 'd.find(r => r.lts && r.files.includes("osx-x64-pkg")).version')"
  name="node-$version.pkg"   # one .pkg for both Apple Silicon and Intel
  ok "$name (LTS)"
  if [ "$DRY_RUN" = 1 ]; then printf '  would run: sudo installer -pkg %s -target /\n' "$name"; return; fi
  fetch "https://nodejs.org/dist/$version/$name" "$WORK/$name"
  fetch "https://nodejs.org/dist/$version/SHASUMS256.txt" "$WORK/node.sums"
  sha="$(awk -v n="$name" '$2 == n { print $1 }' "$WORK/node.sums")"
  [ -n "$sha" ] || die "nodejs.org lists no checksum for $name"
  verify_sha256 "$WORK/$name" "$sha"
  sudo installer -pkg "$WORK/$name" -target /
  ok "$(version_of "$BIN/node")"
}

say "Node.js"
if have node; then
  ok "already installed: $(version_of node)  ($(command -v node))"
else
  install_node
fi

# --- Python -------------------------------------------------------------------

install_python() {
  local release id name url sha short
  fetch "https://www.python.org/api/v2/downloads/release/?is_published=true&pre_release=false&version=3" "$WORK/py.json"
  release="$(json "$WORK/py.json" 'const r = d.find(r => r.is_latest); r.name + "|" + r.resource_uri.match(/(\d+)\/?$/)[1]')"
  name="${release%|*}"; id="${release#*|}"
  fetch "https://www.python.org/api/v2/downloads/release_file/?release=$id" "$WORK/pyfiles.json"
  url="$(json "$WORK/pyfiles.json" 'd.find(f => /-macos\d+\.pkg$/.test(f.url)).url')"
  sha="$(json "$WORK/pyfiles.json" 'd.find(f => /-macos\d+\.pkg$/.test(f.url)).sha256_sum')"
  ok "$name — $(basename "$url")"
  if [ "$DRY_RUN" = 1 ]; then printf '  would run: sudo installer -pkg %s -target /\n' "$(basename "$url")"; return; fi
  fetch "$url" "$WORK/python.pkg"
  verify_sha256 "$WORK/python.pkg" "$sha"
  sudo installer -pkg "$WORK/python.pkg" -target /

  # python.org's Python does not use the macOS keychain for TLS, and until
  # this runs every HTTPS request from Python fails certificate checks. The
  # installer's own last screen tells you to run it; this runs it for you.
  short="$(echo "$name" | sed -E 's/^Python ([0-9]+\.[0-9]+).*/\1/')"
  if [ -x "/Applications/Python $short/Install Certificates.command" ]; then
    "/Applications/Python $short/Install Certificates.command" >/dev/null && ok "certificates installed"
  else
    warn "Run \"/Applications/Python $short/Install Certificates.command\" before using HTTPS from Python."
  fi
  ok "$(version_of "$BIN/python3")"
}

say "Python"
if have python3; then
  ok "already installed: $(version_of python3)  ($(command -v python3))"
else
  install_python
fi

# --- Visual Studio Code ---------------------------------------------------------

install_vscode() {
  local url sha version
  fetch "https://update.code.visualstudio.com/api/update/darwin-universal/stable/latest" "$WORK/code.json"
  url="$(json "$WORK/code.json" 'd.url')"
  sha="$(json "$WORK/code.json" 'd.sha256hash')"
  version="$(json "$WORK/code.json" 'd.productVersion')"
  ok "Visual Studio Code $version (universal)"
  if [ "$DRY_RUN" = 1 ]; then printf '  would install to %s\n' "$VSCODE_APP"; return; fi
  fetch "$url" "$WORK/vscode.zip"
  verify_sha256 "$WORK/vscode.zip" "$sha"
  ditto -x -k "$WORK/vscode.zip" "$WORK/vscode"
  codesign --verify "$WORK/vscode/Visual Studio Code.app" || die "Visual Studio Code.app failed its code-signature check"
  if [ -w /Applications ]; then
    ditto "$WORK/vscode/Visual Studio Code.app" "$VSCODE_APP"
  else
    sudo ditto "$WORK/vscode/Visual Studio Code.app" "$VSCODE_APP"
  fi
  ok "installed to $VSCODE_APP"
}

say "Visual Studio Code"
if [ -d "$VSCODE_APP" ]; then
  ok "already installed: $VSCODE_APP"
else
  install_vscode
fi

# The `code` command — the same symlink VS Code's own "Shell Command: Install
# 'code' command in PATH" makes. Unlike Git, this one resolves its own path.
if ! command -v code >/dev/null 2>&1 && { [ -x "$VSCODE_CLI" ] || [ "$DRY_RUN" = 1 ]; }; then
  say "The code command"
  need_bin_dir
  run sudo ln -sf "$VSCODE_CLI" "$BIN/code"
fi
CODE="$(command -v code 2>/dev/null || true)"
[ -n "$CODE" ] || { [ -x "$VSCODE_CLI" ] && CODE="$VSCODE_CLI"; } || true

# --- the Codex extension --------------------------------------------------------

say "VS Code extension: Codex ($CODEX_EXTENSION)"
if [ -z "$CODE" ]; then
  [ "$DRY_RUN" = 1 ] && printf '  would run: code --install-extension %s\n' "$CODEX_EXTENSION" \
    || die "VS Code's code command was not found."
elif "$CODE" --list-extensions 2>/dev/null | grep -qix "$CODEX_EXTENSION"; then
  ok "already installed"
else
  run "$CODE" --install-extension "$CODEX_EXTENSION" --force
fi

# --- Google Antigravity CLI (agy) ------------------------------------------------
#
# What AIDA runs for the Google Antigravity (agy) subscription (D512, D523).
# Found where it installs itself, or on PATH; then never installed twice.
# Installed by Google's own script, saved first and run with bash — the same
# as the one-line `curl … | bash` Google gives. A failure is said and the rest
# stands: agy is one subscription among several, not what AIDA needs to start.

AGY_INSTALLER="https://antigravity.google/cli/install.sh"
find_agy() {
  local p
  for p in "$HOME/.gemini/bin/agy" "$(command -v agy 2>/dev/null || true)"; do
    if [ -n "$p" ] && [ -x "$p" ]; then printf '%s\n' "$p"; return 0; fi
  done
  return 1
}
agy_version() {  # agy has no --version: its updater writes agy.version.json beside it
  local file
  file="$(dirname "$1")/agy.version.json"
  [ -f "$file" ] && json "$file" 'd.version' 2>/dev/null || echo "version unknown"
}
install_agy() {
  if [ "$DRY_RUN" = 1 ]; then printf '  would run: curl -fsSL %s | bash\n' "$AGY_INSTALLER"; return; fi
  if ! fetch "$AGY_INSTALLER" "$WORK/agy-install.sh" || ! bash "$WORK/agy-install.sh"; then
    warn "Google's agy installer failed. Run it yourself: curl -fsSL $AGY_INSTALLER | bash"
    return
  fi
  if AGY="$(find_agy)"; then ok "agy $(agy_version "$AGY")  ($AGY)"
  else warn "agy was installed but is not found yet; open a new terminal and run agy."
  fi
}

say "Google Antigravity CLI (agy)"
if AGY="$(find_agy)"; then
  ok "already installed: agy $(agy_version "$AGY")  ($AGY)"
else
  install_agy
fi

# --- Cloudflare Tunnel client (cloudflared) ---------------------------------------
#
# What Manage → MCP runs to reach AIDA's MCP server from another machine
# (D613, D616). Found where AIDA looks for it — on PATH, Homebrew's two
# prefixes, /usr/local/bin — and then never installed twice. Cloudflare's own
# GitHub release, its signed binary from the .tgz, checked against the SHA-256
# GitHub lists for that file. A failure is said and the rest stands: AIDA starts
# without it, and only the tunnels need it.

CLOUDFLARED_RELEASE="https://api.github.com/repos/cloudflare/cloudflared/releases/latest"
find_cloudflared() {
  local p
  for p in "$(command -v cloudflared 2>/dev/null || true)" /opt/homebrew/bin/cloudflared /usr/local/bin/cloudflared; do
    if [ -n "$p" ] && [ -x "$p" ]; then printf '%s\n' "$p"; return 0; fi
  done
  return 1
}
install_cloudflared() {
  local arch name found url sha
  arch="$([ "$(uname -m)" = arm64 ] && echo arm64 || echo amd64)"
  name="cloudflared-darwin-$arch.tgz"
  if ! fetch "$CLOUDFLARED_RELEASE" "$WORK/cloudflared.json" \
    || ! found="$(json "$WORK/cloudflared.json" "const a = d.assets.find(a => a.name === '$name'); a.browser_download_url + '|' + a.digest.replace(/^sha256:/, '') + '|' + d.tag_name")"; then
    warn "Cloudflare's release could not be read. Install it yourself: brew install cloudflared"
    return
  fi
  url="${found%%|*}"; sha="${found#*|}"; sha="${sha%%|*}"
  ok "$name (${found##*|})"
  if [ "$DRY_RUN" = 1 ]; then printf '  would install to %s\n' "$BIN/cloudflared"; return; fi
  if ! fetch "$url" "$WORK/$name"; then
    warn "The download failed. Install it yourself: brew install cloudflared"
    return
  fi
  verify_sha256 "$WORK/$name" "$sha"
  mkdir -p "$WORK/cloudflared"
  tar -xzf "$WORK/$name" -C "$WORK/cloudflared"
  [ -f "$WORK/cloudflared/cloudflared" ] || die "$name holds no cloudflared"
  codesign --verify "$WORK/cloudflared/cloudflared" || die "cloudflared failed its code-signature check"
  need_bin_dir
  sudo install -m 755 "$WORK/cloudflared/cloudflared" "$BIN/cloudflared"
  ok "$(version_of "$BIN/cloudflared")"
}

say "Cloudflare Tunnel client (cloudflared)"
if CLOUDFLARED="$(find_cloudflared)"; then
  ok "already installed: $(version_of "$CLOUDFLARED")  ($CLOUDFLARED)"
else
  install_cloudflared
fi

# --- summary --------------------------------------------------------------------

echo
say "Done$([ "$DRY_RUN" = 1 ] && echo ' (dry run: nothing was changed)' || true)"
for c in git node npm python3; do
  if have "$c"; then printf '  %-8s %s\n' "$c" "$(version_of "$c")"; fi
done
[ -n "$CODE" ] && printf '  %-8s %s\n' "code" "$("$CODE" --version 2>/dev/null | head -1)"
if AGY="$(find_agy)"; then printf '  %-8s %s\n' "agy" "$(agy_version "$AGY")"; fi
if CLOUDFLARED="$(find_cloudflared)"; then printf '  %-8s %s\n' "cloudflared" "$(version_of "$CLOUDFLARED")"; fi
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) warn "$BIN is not on your PATH. Add it to ~/.zprofile:  export PATH=\"$BIN:\$PATH\"" ;;
esac
exit 0
