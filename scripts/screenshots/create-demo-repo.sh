#!/bin/sh
# Creates the placeholder demo repository "weather-station" that the README
# screenshots (images/*.webp) are taken from; scripts/screenshots/take.mjs takes them.
#
# Usage: scripts/screenshots/create-demo-repo.sh <target-directory>
#
# The history is deterministic (fixed dates, placeholder names and addresses).
# It is created in <target-directory> and must not be inside this repository.
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <target-directory>" >&2
  exit 2
fi

mkdir -p "$1"
cd "$1"
if [ -e .git ]; then
  echo "error: $1 already contains a git repository" >&2
  exit 1
fi

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
n=0
who() { export GIT_AUTHOR_NAME="$1" GIT_AUTHOR_EMAIL="$2@example.com" GIT_COMMITTER_NAME="$1" GIT_COMMITTER_EMAIL="$2@example.com"; }
tick() {
  n=$((n + 1))
  d="$((1790000000 + n * 19700)) +0000"
  export GIT_AUTHOR_DATE="$d" GIT_COMMITTER_DATE="$d"
}
c() {
  tick
  git add -A
  git commit -qm "$1"
}
m() {
  tick
  git merge -q --no-ff -m "$1" "$2"
}
alex() { who 'Alex Example' alex; }
sam() { who 'Sam Sample' sam; }
kim() { who 'Kim Placeholder' kim; }

git init -q -b main .
alex
mkdir -p src docs test
printf '# Weather Station\n' >README.md
printf 'export function read() {\n  return 21.5;\n}\n' >src/sensor.ts
printf 'import { read } from "./sensor";\n\nconsole.log(read());\n' >src/main.ts
c 'Initial commit'
printf 'export const UNIT = "C";\n' >src/units.ts
c 'Add temperature unit'
git checkout -qb feature/humidity
sam
printf 'export function humidity() {\n  return 48;\n}\n' >src/humidity.ts
c 'Add humidity sensor'
kim
git checkout -q main
printf '# Weather Station\n\nReads sensors and prints a report.\n' >README.md
c 'Describe the project'
sam
git checkout -q feature/humidity
printf 'export function humidity(): number {\n  return 48.2;\n}\n' >src/humidity.ts
c 'Return a more precise humidity value'
alex
git checkout -q main
m "Merge branch 'feature/humidity'" feature/humidity
git tag v0.1.0
git checkout -qb release/0.1
kim
printf '0.1.1\n' >VERSION
c 'Prepare release 0.1.1'
git tag v0.1.1
alex
git checkout -q main
printf 'export function read(): number {\n  return 21.5;\n}\n' >src/sensor.ts
c 'Type the sensor reading'
git checkout -qb feature/report
sam
# The backticks and ${} in the file content are meant literally.
# shellcheck disable=SC2016
printf 'import { read } from "./sensor";\n\nexport const report = () => `${read()} degrees`;\n' >src/report.ts
c 'Add report formatter'
kim
git checkout -q main
git checkout -qb fix/rounding
printf 'export function read(): number {\n  return Math.round(21.5 * 10) / 10;\n}\n' >src/sensor.ts
c 'Round readings to one decimal'
alex
git checkout -q main
m "Merge branch 'fix/rounding'" fix/rounding
sam
git checkout -q feature/report
printf 'report\n' >docs/report.md
c 'Document the report format'
alex
git checkout -q main
m "Merge branch 'feature/report'" feature/report
git tag v0.2.0
git mv src/units.ts src/config.ts
printf 'import { read } from "./sensor";\nimport { humidity } from "./humidity";\nimport { report } from "./report";\n\nconsole.log(report(), humidity(), read());\n' >src/main.ts
printf 'export const test = true;\n' >test/sensor.test.ts
git rm -q docs/report.md
printf '# Weather Station\n\nReads temperature and humidity and prints a report.\n' >README.md
c 'Wire up the report and reorganize the configuration'
# Simulate a remote so that the views show origin/main.
git update-ref refs/remotes/origin/main HEAD
kim
git checkout -qb feature/wind
printf 'export const wind = () => 12;\n' >src/wind.ts
c 'Add wind sensor'
git update-ref refs/remotes/origin/feature/wind HEAD
alex
git checkout -q main
printf 'export const test = 1;\n' >test/sensor.test.ts
c 'Tighten the sensor test'

echo "created demo repository at $(pwd)"
