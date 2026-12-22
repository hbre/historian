#!/bin/sh
# Tests for bin/tgit. Run from anywhere: sh test/shell/tgit_test.sh
# Needs git, node and the project's node_modules (esbuild). `open`, `xdg-open`
# and `uname` are stubbed via PATH, so VS Code is never started.
# TGIT_SHELL selects the shell that runs the script under test (default: sh).
set -eu
unset CDPATH

project=$(cd -P -- "$(dirname -- "$0")/../.." && pwd -P)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
work=$(cd -P -- "$work" && pwd -P)

# Keep the test independent of the user's Git setup.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_CEILING_DIRECTORIES="$work"

# Bundle the real parser, so the round trip is checked against the extension code.
"$project/node_modules/.bin/esbuild" "$project/src/core/launchRequest.ts" \
  --bundle --format=esm --log-level=warning --outfile="$work/launchRequest.mjs"

# Decodes a URI like the extension does: one full decode (VS Code), then parseLaunchUri.
cat >"$work/decode.mjs" <<'JS'
import { readFileSync } from 'node:fs';
import { parseLaunchUri } from './launchRequest.mjs';

const [uri, packageJson] = process.argv.slice(2);
const { publisher, name } = JSON.parse(readFileSync(packageJson, 'utf8'));
const prefix = `vscode://${publisher}.${name}/log?`;
if (!uri.startsWith(prefix)) throw new Error(`unexpected URI: ${uri}`);
const request = parseLaunchUri(decodeURIComponent(uri.slice(prefix.length)));
if (request instanceof Error) throw request;
process.stdout.write(`repo=${request.repo}\npath=${request.path ?? ''}\n`);
JS

mkdir "$work/stubs"
cat >"$work/stubs/open" <<'STUB'
#!/bin/sh
printf '%s %s\n' "${0##*/}" "$*" >>"$TGIT_TEST_LOG"
STUB
cp "$work/stubs/open" "$work/stubs/xdg-open"
cat >"$work/stubs/uname" <<'STUB'
#!/bin/sh
printf '%s\n' "${TGIT_TEST_OS:-Darwin}"
STUB
chmod +x "$work/stubs/open" "$work/stubs/xdg-open" "$work/stubs/uname"
export PATH="$work/stubs:$PATH"
export TGIT_TEST_LOG="$work/opened.log"

# Repository and file names with characters that are special in URIs.
repo="$work/rëpo a&b=c#d%20e+f"
git init -q "$repo"
mkdir -p "$repo/sub dir/deeper" "$work/outside"
file='Ünï cödé & = # % + %20 ?.txt'
: >"$repo/sub dir/$file"
: >"$repo/top.txt"
: >"$repo/-dash.txt"
: >"$work/outside/other.txt"
ln -s "$repo" "$work/repo-link"
ln -s "sub dir" "$repo/dir-link"
ln -s top.txt "$repo/file-link"
git init -q "$repo/nested"
: >"$repo/nested/inner.txt"
git init -q "$work/other-repo"
mkdir "$work/bin"
ln -s "$project/bin/tgit" "$work/bin/tgit"

failures=0
tests=0

fail() {
  failures=$((failures + 1))
  printf 'FAIL: %s\n' "$1" >&2
  sed 's/^/    /' "$work/stderr" >&2
}

# run <directory> <args...>: runs tgit; sets $status, fills stdout, stderr and the log.
run() {
  cwd=$1
  shift
  : >"$TGIT_TEST_LOG"
  status=0
  (cd "$cwd" && "${TGIT_SHELL:-sh}" "$project/bin/tgit" "$@") \
    >"$work/stdout" 2>"$work/stderr" || status=$?
}

# check_request <name> <expected path>: the stub got one URI that decodes to $repo and the path.
check_request() {
  tests=$((tests + 1))
  if [ "$status" != 0 ]; then
    fail "$1: exit status $status"
    return
  fi
  if [ "$(wc -l <"$TGIT_TEST_LOG")" -ne 1 ]; then
    fail "$1: expected exactly one opener call"
    return
  fi
  read -r _ uri <"$TGIT_TEST_LOG"
  expected=$(printf 'repo=%s\npath=%s' "$repo" "$2")
  if ! actual=$(node "$work/decode.mjs" "$uri" "$project/package.json" 2>"$work/stderr"); then
    fail "$1: cannot decode $uri"
  elif [ "$actual" != "$expected" ]; then
    printf 'expected:\n%s\nactual:\n%s\n' "$expected" "$actual" >"$work/stderr"
    fail "$1"
  fi
}

# check_exit <name> <status> <stream> <text>: exit status, message, and nothing opened.
check_exit() {
  tests=$((tests + 1))
  if [ "$status" != "$2" ]; then
    fail "$1: exit status $status, expected $2"
  elif ! grep -qF -- "$4" "$work/$3"; then
    fail "$1: '$4' not found in $3"
  elif [ -s "$TGIT_TEST_LOG" ]; then
    fail "$1: the opener must not be called"
  fi
}

run "$repo" log
check_request 'log without path' ''
run "$repo/sub dir/deeper" log
check_request 'log from a subdirectory covers the whole repository' ''
run "$repo" log .
check_request 'root as "."' ''
run "$repo" log "$repo"
check_request 'root as absolute path' ''
run "$repo/sub dir" log ..
check_request 'root as ".."' ''

run "$repo" log "sub dir/$file"
check_request 'special characters' "sub dir/$file"
run "$repo/sub dir" log "$file"
check_request 'path relative to the current directory' "sub dir/$file"
run "$repo/sub dir/deeper" log "../$file"
check_request 'path with ".."' "sub dir/$file"
run "$repo/sub dir" log ../top.txt
check_request 'path leading up' 'top.txt'
run "$repo/sub dir" log "$repo/top.txt"
check_request 'absolute path' 'top.txt'
run "$repo/sub dir" log .
check_request 'directory as "."' 'sub dir'
run "$repo" log 'sub dir/'
check_request 'directory with trailing slash' 'sub dir'
run "$repo" log -- -dash.txt
check_request 'file name starting with a dash' '-dash.txt'
run "$repo" log 'gone/away & more.txt'
check_request 'deleted file in a deleted directory' 'gone/away & more.txt'
run "$repo/sub dir" log gone.txt
check_request 'deleted file' 'sub dir/gone.txt'
run "$repo" log "all!*'();:@,\$[]\"<>\\|^\`{}.txt"
check_request 'remaining punctuation' "all!*'();:@,\$[]\"<>\\|^\`{}.txt"
run "$repo" log "$(printf 'tab\there\nnewline.txt')"
check_request 'control characters' "$(printf 'tab\there\nnewline.txt')"

run "$work/repo-link" log
check_request 'repository entered through a symlink' ''
run "$work/repo-link/sub dir" log "$file"
check_request 'file below a symlinked repository' "sub dir/$file"
run "$repo" log "$work/repo-link"
check_request 'symlink to the root as argument' ''
run "$repo" log "$work/repo-link/top.txt"
check_request 'absolute path through a symlink' 'top.txt'
run "$repo" log "dir-link/$file"
check_request 'symlinked directory is resolved' "sub dir/$file"
run "$repo" log dir-link
check_request 'symlink as last component is kept' 'dir-link'
run "$repo" log file-link
check_request 'symlinked file is kept' 'file-link'
run "$repo" log nested
check_request 'nested repository as an entry' 'nested'

TGIT_TEST_OS=Darwin run "$repo" log
tests=$((tests + 1))
grep -q '^open ' "$TGIT_TEST_LOG" || fail 'macOS uses open'
TGIT_TEST_OS=Linux run "$repo" log
tests=$((tests + 1))
grep -q '^xdg-open ' "$TGIT_TEST_LOG" || fail 'Linux uses xdg-open'

tests=$((tests + 1))
: >"$TGIT_TEST_LOG"
if ! (cd "$repo" && "$work/bin/tgit" log top.txt) 2>"$work/stderr" || [ ! -s "$TGIT_TEST_LOG" ]; then
  fail 'call through a symlink'
fi

run "$work/outside" log
check_exit 'outside a repository' 1 stderr 'not inside a Git working tree'
run "$repo/.git" log
check_exit 'inside the .git directory' 1 stderr 'not inside a Git working tree'
run "$repo" log ../outside/other.txt
check_exit 'path outside the repository' 1 stderr 'not part of the repository'
run "$repo" log "$work/other-repo"
check_exit 'another repository' 1 stderr 'not part of the repository'
run "$repo" log nested/inner.txt
check_exit 'file in a nested repository' 1 stderr 'not part of the repository'
run "$repo" log gone/../../x
check_exit '".." after a missing directory' 1 stderr 'path does not exist'
run "$repo" --help
check_exit '--help' 0 stdout 'Usage: tgit log [path]'
run "$work/outside" log --help
check_exit 'log --help' 0 stdout 'Usage: tgit log [path]'
run "$repo" frobnicate
check_exit 'unknown subcommand' 2 stderr 'Usage: tgit log [path]'
run "$repo"
check_exit 'no subcommand' 2 stderr 'Usage: tgit log [path]'
run "$repo" log --all
check_exit 'unknown option' 2 stderr 'unknown option: --all'
run "$repo" log top.txt other.txt
check_exit 'two paths' 2 stderr 'only one path'
run "$repo" log ''
check_exit 'empty path' 2 stderr 'must not be empty'

if [ "$failures" != 0 ]; then
  printf '%s of %s tests failed\n' "$failures" "$tests" >&2
  exit 1
fi
printf '%s tests passed\n' "$tests"
