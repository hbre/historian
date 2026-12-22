#!/bin/sh
# Tests for bin/historian. Run from anywhere: sh test/shell/historian_test.sh
# The app is a stub that writes down how it was started.
set -eu
unset CDPATH

project=$(cd -P -- "$(dirname -- "$0")/../.." && pwd -P)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
work=$(cd -P -- "$work" && pwd -P)

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_CEILING_DIRECTORIES="$work"

mkdir -p "$work/bin" "$work/outside" "$work/My App.app/Contents/MacOS"
export HISTORIAN_APP="$work/My App.app"
export STARTED="$work/started"
cat >"$HISTORIAN_APP/Contents/MacOS/historian" <<'STUB'
#!/bin/sh
{
  printf 'cwd=%s\n' "$PWD"
  for arg in "$@"; do printf 'arg=%s\n' "$arg"; done
} >"$STARTED.new"
mv "$STARTED.new" "$STARTED"
STUB
chmod +x "$HISTORIAN_APP/Contents/MacOS/historian"
ln -s "$project/bin/historian" "$work/bin/hist"
hist=$work/bin/hist

repo="$work/rëpo a&b"
git init -q "$repo"

failures=0
check() {
  if [ "$2" = "$3" ]; then
    printf 'ok   %s\n' "$1"
  else
    printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3"
    failures=$((failures + 1))
  fi
}

# Runs hist in the directory $1 and prints what the app got; it starts in the background.
started() {
  rm -f "$STARTED"
  dir=$1
  shift
  (cd "$dir" && "$hist" "$@") || return
  tries=0
  while [ ! -e "$STARTED" ] && [ "$tries" -lt 50 ]; do
    sleep 0.1
    tries=$((tries + 1))
  done
  cat "$STARTED"
}

# Prints the exit code; fails the check if the app was started.
refused() {
  rm -f "$STARTED"
  dir=$1
  shift
  code=0
  (cd "$dir" && "$hist" "$@") >"$work/out" 2>&1 || code=$?
  [ ! -e "$STARTED" ] || code="$code, but started"
  printf '%s' "$code"
}

check 'repository' "cwd=$repo" "$(started "$repo")"
check 'path' "cwd=$repo
arg=ä b/*.txt" "$(started "$repo" 'ä b/*.txt')"
check 'path like an option' "cwd=$repo
arg=-x" "$(started "$repo" -- -x)"
check 'path from outside a repository' "cwd=$work/outside
arg=$repo" "$(started "$work/outside" "$repo")"
check 'outside a repository' 1 "$(refused "$work/outside")"
check 'unknown option' 2 "$(refused "$repo" --all)"
check 'two paths' 2 "$(refused "$repo" a b)"
check 'empty path' 2 "$(refused "$repo" '')"
check 'help' 0 "$(refused "$work/outside" --help)"
check 'help names the command' 'Usage: hist [path]' "$(head -1 "$work/out")"

# The copy in the app starts the app it belongs to, also through a symlink
bundled="$HISTORIAN_APP/Contents/Resources/historian"
mkdir "$HISTORIAN_APP/Contents/Resources"
cp "$project/bin/historian" "$bundled"
ln -s "$bundled" "$work/bin/bundled"
hist=$work/bin/bundled
saved_app=$HISTORIAN_APP
unset HISTORIAN_APP
check 'script in the app' "cwd=$repo" "$(started "$repo")"
export HISTORIAN_APP="$saved_app"

# Linux: a program or an AppImage; in the package the script is next to the program
stub="$HISTORIAN_APP/Contents/MacOS/historian"
mkdir "$work/usr" "$work/path"
cp "$project/bin/historian" "$work/usr/historian"
cp "$stub" "$work/My App.AppImage"
HISTORIAN_APP="$work/My App.AppImage"
hist=$work/usr/historian
check 'program as HISTORIAN_APP' "cwd=$repo" "$(started "$repo")"
check 'program in the current folder' "cwd=$work
arg=$repo" "$(HISTORIAN_APP='My App.AppImage' started "$work" "$repo")"
if [ "$(uname -s)" != Darwin ]; then
  unset HISTORIAN_APP
  cp "$stub" "$work/path/historian-app"
  check 'program in PATH' "cwd=$repo" "$(PATH="$work/path:$PATH" started "$repo")"
  check 'no program' 1 "$(refused "$repo")"
  cp "$stub" "$work/usr/historian-app"
  check 'program next to the script' "cwd=$repo" "$(started "$repo")"
  export HISTORIAN_APP
fi

HISTORIAN_APP="$work/none.app"
check 'missing app' 1 "$(refused "$repo")"

[ "$failures" = 0 ]
