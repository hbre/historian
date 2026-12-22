#!/bin/sh
# Run by keys.test.mjs inside a virtual display: real keys and clicks for what a page cannot do.
# Usage: keys.sh <app> <repository> <zoom file>
set -eu
app=$1 repo=$2 zoom_file=$3

# "+" has a key of its own there, and "=" needs Shift.
setxkbmap de

"$app" "$repo" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT

fail() {
  echo "$1" >&2
  exit 1
}

# Tries a command for up to 10 seconds.
wait_for() {
  what=$1
  shift
  tries=0
  until "$@"; do
    tries=$((tries + 1))
    [ "$tries" -lt 100 ] || fail "timed out: $what"
    sleep 0.1
  done
}

window() { xdotool search --onlyvisible --name "$1" 2>/dev/null; }
no_window() { ! window "$1" >/dev/null; }
is_zoom() { [ "$(cat "$zoom_file" 2>/dev/null)" = "$1" ]; }
ended() { ! kill -0 "$pid" 2>/dev/null; }

# There is no window manager that would do it.
focus() {
  wait_for "window $1" window "$1" >/dev/null
  xdotool windowfocus --sync "$(window "$1" | tail -n 1)"
  sleep 0.5
}

focus '^Log: '
wait_for 'the recent repository' grep -qF "$(basename "$repo")\"" "$(dirname "$zoom_file")/recent.json"
xdotool key ctrl+plus
wait_for 'Ctrl++' is_zoom 110
# "+" on the number pad
xdotool keydown ctrl key 86 keyup ctrl
wait_for 'Ctrl++ on the number pad' is_zoom 125
xdotool key ctrl+minus
wait_for 'Ctrl+-' is_zoom 110
xdotool key ctrl+0
wait_for 'Ctrl+0' is_zoom 100

# File, Edit, View: the third menu; its second item is "Zoom In".
xdotool mousemove --window "$(window '^Log: ' | tail -n 1)" 20 12 click 1
sleep 0.5
xdotool key Right
xdotool key Right
sleep 0.3
xdotool key Down
xdotool key Down
xdotool key Return
wait_for 'menu item "Zoom In"' is_zoom 110

xdotool key ctrl+comma
focus '^Settings$'
xdotool key ctrl+w
wait_for 'Ctrl+W' no_window '^Settings$'
ended && fail 'Ctrl+W closed more than its window'

focus '^Log: '
xdotool key ctrl+q
wait_for 'Ctrl+Q' ended
trap - EXIT
wait "$pid"
