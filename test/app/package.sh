#!/bin/sh
# Checks a finished Linux package (.deb or AppImage) without installing it: starts bin/historian in
# a repository, on a display, a D-Bus and with configuration folders of its own.
# Usage: sh test/app/package.sh <package>
set -eu
unset CDPATH

if [ "${2-}" != inside ]; then
  exec xvfb-run --auto-servernum --server-args='-screen 0 1600x1000x24' \
    dbus-run-session -- sh "$0" "$1" inside
fi

package=$(realpath -- "$1")
project=$(cd -P -- "$(dirname -- "$0")/../.." && pwd -P)
work=$(mktemp -d)
pid=''
cleanup() {
  # The result of the checks counts, not that of the cleaning.
  code=$?
  set +e
  [ -z "$pid" ] || kill "$pid" 2>/dev/null
  # The app and its WebKit processes still write to the folder until they have ended.
  tries=0
  until rm -rf "$work" 2>/dev/null || [ "$tries" -ge 50 ]; do
    tries=$((tries + 1))
    sleep 0.1
  done
  exit "$code"
}
trap cleanup EXIT

fail() {
  echo "FAIL $1" >&2
  exit 1
}

wait_for() {
  what=$1
  shift
  tries=0
  until "$@"; do
    tries=$((tries + 1))
    [ "$tries" -lt 200 ] || fail "timed out: $what"
    sleep 0.1
  done
  echo "ok   $what"
}

window() { xdotool search --onlyvisible --name "$1" >/dev/null 2>&1; }

case $package in
*.deb)
  dpkg-deb -x "$package" "$work/root"
  start=$work/root/usr/bin/historian
  desktop=$(echo "$work"/root/usr/share/applications/*.desktop)
  grep -qx 'Exec=historian-app' "$desktop" || fail 'desktop file'
  ;;
*.AppImage)
  export HISTORIAN_APP="$package"
  start=$project/bin/historian
  ;;
*) fail "unknown package: $package" ;;
esac

# The titles of the windows are compared in English.
export LC_ALL=C.UTF-8 LANGUAGE=
export GDK_BACKEND=x11 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export XDG_CONFIG_HOME="$work/config" XDG_DATA_HOME="$work/data" XDG_CACHE_HOME="$work/cache"
unset WAYLAND_DISPLAY GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

git=$(command -v git)
mkdir "$work/bin" "$work/repo"
git init -q "$work/repo"
echo one >"$work/repo/a.txt"
git -C "$work/repo" add a.txt
git -C "$work/repo" -c user.name=Test -c user.email=test@example.com commit -q -m one

# Writes down what the app hands on to Git, and who started it.
cat >"$work/bin/git" <<STUB
#!/bin/sh
if [ -n "\${GIT_OPTIONAL_LOCKS-}" ]; then
  env >"$work/env"
  echo "\$PPID" >"$work/parent"
fi
exec "$git" "\$@"
STUB
chmod +x "$work/bin/git"
PATH="$work/bin:$PATH"

cd "$work/repo"
"$start"
wait_for 'the log of the current folder' window '^Log: repo$'
pid=$(cat "$work/parent")
wait_for 'the question about trust' window '^Do you trust this repository'
if grep -E '\.mount_|^(APPDIR|APPIMAGE|PYTHONHOME)=' "$work/env"; then
  fail 'Git gets the environment of the AppImage'
fi
echo 'ok   the environment of Git'

"$start" a.txt
wait_for 'a second start opens its log in the same app' window '^Log: a.txt'
