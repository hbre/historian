#!/bin/sh
# Creates a deterministic test repo for Historian (see docs/DESIGN.md, test strategy).
#
# Usage: test/fixtures/make-repo.sh <target>
#
# The target must not exist or must be empty. All commit hashes are identical on every
# run: fixed data, fixed identities, no global or system configuration.
#
# Content:
#   main     linear history, merge of feature (--no-ff), rename, deletion,
#            binary file, octopus merge (octo-a, octo-b), subject with Unicode/special characters
#   feature  feature branch (second author)
#   octo-a, octo-b  branches of the octopus merge
#   docs     second root (orphan branch)
#   Tags     v0.1 (lightweight), v1.0 (annotated)
#   Remote   refs/remotes/origin/main points to main~1
#   Files    "file with spaces.txt", "tab<TAB>name.txt", "Grüße.txt", logo.bin
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: $0 <target>" >&2
  exit 2
fi
target=$1

if [ -e "$target" ] && [ -n "$(ls -A "$target")" ]; then
  echo "Target is not empty: $target" >&2
  exit 1
fi
mkdir -p "$target"
cd "$target"

# Independent of user and system configuration.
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

# Consecutive timestamps, one minute per commit or tag.
now=1700000000

tick() {
  now=$((now + 60))
  GIT_AUTHOR_DATE="$now +0100"
  GIT_COMMITTER_DATE="$now +0100"
  export GIT_AUTHOR_DATE GIT_COMMITTER_DATE
}

g() {
  git -c commit.gpgsign=false -c tag.gpgsign=false -c core.autocrlf=false \
    -c merge.log=false "$@"
}

commit() {
  tick
  g add -A
  g commit -q -m "$1"
}

git -c init.defaultBranch=main init -q .

# Linear history
printf '# Fixture\n' >README.md
mkdir src
printf 'one\ntwo\nthree\n' >src/app.txt
printf 'to be deleted\n' >obsolete.txt
commit 'Initial commit'

printf 'one\ntwo\nthree\nfour\n' >src/app.txt
commit 'Extend app.txt'

printf 'spaces\n' >'file with spaces.txt'
printf 'tab\n' >"$(printf 'tab\tname.txt')"
printf 'umlauts\n' >'Grüße.txt'
commit 'Files with spaces, tab and umlaut'
g tag v0.1

# Feature branch with second author, merge with --no-ff
g checkout -q -b feature
GIT_AUTHOR_NAME='Grace Hopper'
GIT_AUTHOR_EMAIL='grace@example.com'
printf 'Feature\n' >feature.txt
commit 'Feature: new file'
printf 'Feature\nmore\n' >feature.txt
commit 'Feature: extended'
GIT_AUTHOR_NAME='Ada Lovelace'
GIT_AUTHOR_EMAIL='ada@example.com'

g checkout -q main
printf '# Fixture\n\nDescription\n' >README.md
commit 'README extended'

tick
g merge -q --no-ff -m "Merge branch 'feature'" feature
tick
g tag -a v1.0 -m 'Version 1.0'

# Rename (pure rename, R100)
tick
g mv src/app.txt src/main.txt
g commit -q -m 'Rename app.txt to main.txt'

# Deletion
tick
g rm -q obsolete.txt
g commit -q -m 'Delete obsolete.txt'

# Binary file
printf '\211PNG\015\012\032\012\000\001\002\003\377\376' >logo.bin
commit 'Add binary file'

# Octopus merge with three parents
g checkout -q -b octo-a
printf 'A\n' >octo-a.txt
commit 'Octopus branch A'
g checkout -q main
g checkout -q -b octo-b
printf 'B\n' >octo-b.txt
commit 'Octopus branch B'
g checkout -q main
tick
g merge -q --no-ff -m 'Octopus merge of octo-a and octo-b' octo-a octo-b >/dev/null

# Subject with Unicode and special characters
printf 'Unicode\n' >>README.md
commit 'Umlauts „quote“ <tag> & 100% | ✓ 🎉 ; [x] \ end'

# Second root: orphan branch
g checkout -q --orphan docs
g rm -rq --cached .
git clean -fdq
printf 'Documentation\n' >index.md
commit 'Docs: own root'
printf 'Documentation\nmore\n' >index.md
commit 'Docs: extended'

# Back to main, remote ref one version back
g checkout -q main
g update-ref refs/remotes/origin/main main~1
