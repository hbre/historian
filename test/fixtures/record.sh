#!/bin/sh
# Records real Git outputs for the parser tests (T03).
#
# Usage: test/fixtures/record.sh [target-directory]
#   Default target: test/fixtures/git/ next to this script.
#
# Procedure: make-repo.sh creates the fixture repo in a temp directory. Then the Git calls
# are executed and their outputs saved byte-exact as *.txt.
# For cases the fixture repo does not contain (rename with similarity < 100 %, type change,
# multi-line message, detached HEAD), an additional branch `extra` is created in the same temp
# repo; make-repo.sh itself remains unchanged.
#
# IMPORTANT: The arguments here are rebuilt by hand and must match
# src/core/gitArgs.ts (GLOBAL_PREFIX, LOG_FORMAT, DETAILS_FORMAT,
# logBlock, filesOfCommit, filesBetween, commitDetails). If something changes there,
# adapt this script and run it again.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/git}
mkdir -p "$out"
out=$(cd "$out" && pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM
repo=$tmp/repo
"$here/make-repo.sh" "$repo" >/dev/null

# Same isolated environment as make-repo.sh.
GIT_CONFIG_GLOBAL=/dev/null
GIT_CONFIG_NOSYSTEM=1
GIT_AUTHOR_NAME='Ada Lovelace'
GIT_AUTHOR_EMAIL='ada@example.com'
GIT_COMMITTER_NAME='Ada Lovelace'
GIT_COMMITTER_EMAIL='ada@example.com'
LC_ALL=C
TZ=UTC
export GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL \
  GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL LC_ALL TZ
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY 2>/dev/null || true

cd "$repo"

# Corresponds to GLOBAL_PREFIX, LOG_FORMAT and DETAILS_FORMAT in gitArgs.ts.
LOG_FORMAT='%H%n%P%n%an%n%ae%n%at%n%D%n%s'
DETAILS_FORMAT='%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B'

gp() {
  git --literal-pathspecs -c core.quotepath=off -c color.ui=never \
    -c core.fsmonitor=false \
    -c protocol.allow=never -c fetch.bundleURI= "$@"
}

rev() {
  git rev-parse --verify -q "$1^{commit}"
}

# Helper commands for the additional commits (not part of the recorded calls).
now=1800000000
g() {
  git -c commit.gpgsign=false -c core.autocrlf=false "$@"
}
commit() {
  now=$((now + 60))
  GIT_AUTHOR_DATE="$now +0100"
  GIT_COMMITTER_DATE="$now +0100"
  export GIT_AUTHOR_DATE GIT_COMMITTER_DATE
  g add -A
  g commit -q "$@"
}

# --- Log (logBlock) ---------------------------------------------------------
# Second argument: `all` → `--exclude=refs/notes/* --exclude=refs/prefetch/* --all`, `head` → `HEAD`.
log_block() {
  file=$1
  scope=$2
  shift 2
  if [ "$scope" = all ]; then
    gp log --exclude='refs/notes/*' --exclude='refs/prefetch/*' --all --topo-order --parents --no-show-signature \
      --decorate=full -z "--format=$LOG_FORMAT" "$@" >"$out/$file"
  else
    gp log HEAD --topo-order --parents --no-show-signature \
      --decorate=full -z "--format=$LOG_FORMAT" "$@" >"$out/$file"
  fi
}

log_block log-all.txt all --skip=0 --max-count=500 --
log_block log-head.txt head --skip=0 --max-count=500 --
log_block log-head-block.txt head --skip=3 --max-count=4 --
log_block log-path.txt head --skip=0 --max-count=500 -- README.md
log_block log-path-empty.txt head --skip=0 --max-count=500 -- does-not-exist.txt

# --- Files of a commit (filesOfCommit) --------------------------------------
files_of_commit() {
  file=$1
  shift
  gp diff-tree -r -z --name-status -M --root --no-commit-id "$@" -- >"$out/$file"
}

root=$(git rev-list --max-parents=0 main)
special=$(rev v0.1)
merge=$(rev v1.0)
rename=$(rev main~4)
delete=$(rev main~3)
binary=$(rev main~2)
octopus=$(rev main~1)

files_of_commit diff-tree-root.txt "$root"
files_of_commit diff-tree-special.txt "$special"
files_of_commit diff-tree-merge.txt "$merge^1" "$merge"
files_of_commit diff-tree-octopus.txt "$octopus^1" "$octopus"
files_of_commit diff-tree-rename.txt "$rename"
files_of_commit diff-tree-delete.txt "$delete"
files_of_commit diff-tree-binary.txt "$binary"

# --- Two commits (filesBetween) ---------------------------------------------
gp diff -z --name-status -M "$(rev v0.1)" "$(rev main)" -- >"$out/diff-between.txt"

# --- Commit details (commitDetails) -----------------------------------------
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$(rev main)" -- >"$out/show-details.txt"
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$merge" -- >"$out/show-details-merge.txt"
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$root" -- >"$out/show-details-root.txt"

# --- Additional commits on branch `extra` -----------------------------------
g checkout -q -b extra main

i=1
: >lang.txt
while [ "$i" -le 20 ]; do
  printf 'line %s with some content\n' "$i" >>lang.txt
  i=$((i + 1))
done
commit -m 'Extra: long file'

mkdir -p 'New folder'
sed 's/^line 7 .*/line 7 changed/; s/^line 15 .*/line 15 changed/' lang.txt \
  >'New folder/longer file.txt'
rm lang.txt
commit -m 'Extra: rename with change'
similar=$(rev HEAD)

rm logo.bin
ln -s README.md logo.bin
commit -m 'Extra: type change'
typechange=$(rev HEAD)

printf 'more\n' >>README.md
commit -m 'Extra: subject with umlaut' -m 'First paragraph
spans two lines.' -m '- point one
- point „two“ ✓'
multiline=$(rev HEAD)

files_of_commit diff-tree-similar.txt "$similar"
files_of_commit diff-tree-typechange.txt "$typechange"
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$multiline" -- >"$out/show-details-multiline.txt"

# Detached HEAD on an older commit of main.
g checkout -q --detach main~2
log_block log-detached.txt all --skip=0 --max-count=500 --

echo "Recorded to $out:"
ls "$out"
