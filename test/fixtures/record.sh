#!/bin/sh
# Zeichnet echte Git-Ausgaben für die Parser-Tests auf (T03).
#
# Aufruf: test/fixtures/record.sh [zielverzeichnis]
#   Standardziel: test/fixtures/git/ neben diesem Skript.
#
# Ablauf: make-repo.sh erzeugt das Fixture-Repo in einem Temp-Verzeichnis. Danach
# werden die Git-Aufrufe ausgeführt und ihre Ausgaben byte-genau als *.txt gespeichert.
# Für Fälle, die das Fixture-Repo nicht enthält (Umbenennung mit Ähnlichkeit < 100 %,
# Typänderung, mehrzeilige Message, detached HEAD), wird in demselben Temp-Repo ein
# zusätzlicher Branch `extra` angelegt; make-repo.sh selbst bleibt unverändert.
#
# WICHTIG: Die Argumente sind hier von Hand nachgebaut und müssen mit
# src/core/gitArgs.ts übereinstimmen (GLOBAL_PREFIX, LOG_FORMAT, DETAILS_FORMAT,
# logBlock, filesOfCommit, filesBetween, commitDetails). Ändert sich dort etwas,
# dieses Skript anpassen und neu ausführen.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/git}
mkdir -p "$out"
out=$(cd "$out" && pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM
repo=$tmp/repo
"$here/make-repo.sh" "$repo" >/dev/null

# Dieselbe isolierte Umgebung wie make-repo.sh.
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

# Entspricht GLOBAL_PREFIX, LOG_FORMAT und DETAILS_FORMAT in gitArgs.ts.
LOG_FORMAT='%H%n%P%n%an%n%ae%n%at%n%D%n%s'
DETAILS_FORMAT='%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B'

gp() {
  git --literal-pathspecs -c core.quotepath=off -c color.ui=never \
    -c core.fsmonitor=false "$@"
}

rev() {
  git rev-parse --verify -q "$1^{commit}"
}

# Hilfsbefehle für die Zusatz-Commits (nicht Teil der aufgezeichneten Aufrufe).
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
# Zweites Argument: `all` → `--exclude=refs/notes/* --exclude=refs/prefetch/* --all`, `head` → `HEAD`.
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
log_block log-path-empty.txt head --skip=0 --max-count=500 -- gibt-es-nicht.txt

# --- Dateien eines Commits (filesOfCommit) ----------------------------------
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

# --- Zwei Commits (filesBetween) --------------------------------------------
gp diff -z --name-status -M "$(rev v0.1)" "$(rev main)" -- >"$out/diff-between.txt"

# --- Commit-Details (commitDetails) -----------------------------------------
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$(rev main)" -- >"$out/show-details.txt"
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$merge" -- >"$out/show-details-merge.txt"
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$root" -- >"$out/show-details-root.txt"

# --- Zusatz-Commits auf Branch `extra` --------------------------------------
g checkout -q -b extra main

i=1
: >lang.txt
while [ "$i" -le 20 ]; do
  printf 'Zeile %s mit etwas Inhalt\n' "$i" >>lang.txt
  i=$((i + 1))
done
commit -m 'Extra: lange Datei'

mkdir -p 'Neuer Ordner'
sed 's/^Zeile 7 .*/Zeile 7 geändert/; s/^Zeile 15 .*/Zeile 15 geändert/' lang.txt \
  >'Neuer Ordner/längere Datei.txt'
rm lang.txt
commit -m 'Extra: Umbenennung mit Änderung'
similar=$(rev HEAD)

rm logo.bin
ln -s README.md logo.bin
commit -m 'Extra: Typänderung'
typechange=$(rev HEAD)

printf 'mehr\n' >>README.md
commit -m 'Extra: Betreff mit Ümlaut' -m 'Erster Absatz
über zwei Zeilen.' -m '- Punkt eins
- Punkt „zwei“ ✓'
multiline=$(rev HEAD)

files_of_commit diff-tree-similar.txt "$similar"
files_of_commit diff-tree-typechange.txt "$typechange"
gp show -s --no-show-signature -z "--format=$DETAILS_FORMAT" "$multiline" -- >"$out/show-details-multiline.txt"

# Detached HEAD auf einem älteren Commit von main.
g checkout -q --detach main~2
log_block log-detached.txt all --skip=0 --max-count=500 --

echo "Aufgezeichnet nach $out:"
ls "$out"
