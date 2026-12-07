#!/bin/sh
# Erzeugt ein deterministisches Test-Repo für Historian (siehe docs/DESIGN.md, Teststrategie).
#
# Aufruf: test/fixtures/make-repo.sh <ziel>
#
# Das Ziel darf nicht existieren oder muss leer sein. Alle Commit-Hashes sind bei jedem
# Lauf identisch: feste Daten, feste Identitäten, keine globale oder System-Konfiguration.
#
# Inhalt:
#   main     lineare Historie, Merge von feature (--no-ff), Umbenennung, Löschung,
#            Binärdatei, Octopus-Merge (octo-a, octo-b), Subject mit Unicode/Sonderzeichen
#   feature  Feature-Branch (zweiter Autor)
#   octo-a, octo-b  Zweige des Octopus-Merges
#   docs     zweiter Root (orphan-Branch)
#   Tags     v0.1 (leichtgewichtig), v1.0 (annotiert)
#   Remote   refs/remotes/origin/main zeigt auf main~1
#   Dateien  "file with spaces.txt", "tab<TAB>name.txt", "Grüße.txt", logo.bin
set -eu

if [ "$#" -ne 1 ]; then
  echo "Aufruf: $0 <ziel>" >&2
  exit 2
fi
target=$1

if [ -e "$target" ] && [ -n "$(ls -A "$target")" ]; then
  echo "Ziel ist nicht leer: $target" >&2
  exit 1
fi
mkdir -p "$target"
cd "$target"

# Unabhängig von Benutzer- und Systemkonfiguration.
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

# Fortlaufende Zeitstempel, eine Minute pro Commit bzw. Tag.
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

# Lineare Historie
printf '# Fixture\n' >README.md
mkdir src
printf 'eins\nzwei\ndrei\n' >src/app.txt
printf 'wird gelöscht\n' >obsolete.txt
commit 'Initial commit'

printf 'eins\nzwei\ndrei\nvier\n' >src/app.txt
commit 'Erweitere app.txt'

printf 'Leerzeichen\n' >'file with spaces.txt'
printf 'Tabulator\n' >"$(printf 'tab\tname.txt')"
printf 'Umlaute\n' >'Grüße.txt'
commit 'Dateien mit Leerzeichen, Tab und Umlaut'
g tag v0.1

# Feature-Branch mit zweitem Autor, Merge mit --no-ff
g checkout -q -b feature
GIT_AUTHOR_NAME='Grace Hopper'
GIT_AUTHOR_EMAIL='grace@example.com'
printf 'Feature\n' >feature.txt
commit 'Feature: neue Datei'
printf 'Feature\nmehr\n' >feature.txt
commit 'Feature: erweitert'
GIT_AUTHOR_NAME='Ada Lovelace'
GIT_AUTHOR_EMAIL='ada@example.com'

g checkout -q main
printf '# Fixture\n\nBeschreibung\n' >README.md
commit 'README ergänzt'

tick
g merge -q --no-ff -m "Merge branch 'feature'" feature
tick
g tag -a v1.0 -m 'Version 1.0'

# Umbenennung (reiner Rename, R100)
tick
g mv src/app.txt src/main.txt
g commit -q -m 'Benenne app.txt in main.txt um'

# Löschung
tick
g rm -q obsolete.txt
g commit -q -m 'Lösche obsolete.txt'

# Binärdatei
printf '\211PNG\015\012\032\012\000\001\002\003\377\376' >logo.bin
commit 'Binärdatei hinzugefügt'

# Octopus-Merge mit drei Parents
g checkout -q -b octo-a
printf 'A\n' >octo-a.txt
commit 'Octopus-Zweig A'
g checkout -q main
g checkout -q -b octo-b
printf 'B\n' >octo-b.txt
commit 'Octopus-Zweig B'
g checkout -q main
tick
g merge -q --no-ff -m 'Octopus-Merge von octo-a und octo-b' octo-a octo-b >/dev/null

# Subject mit Unicode und Sonderzeichen
printf 'Unicode\n' >>README.md
commit 'Ümläute „Zitat“ <tag> & 100% | ✓ 🎉 ; [x] \ ende'

# Zweiter Root: orphan-Branch
g checkout -q --orphan docs
g rm -rq --cached .
git clean -fdq
printf 'Dokumentation\n' >index.md
commit 'Docs: eigener Root'
printf 'Dokumentation\nmehr\n' >index.md
commit 'Docs: erweitert'

# Zurück auf main, Remote-Ref eine Version zurück
g checkout -q main
g update-ref refs/remotes/origin/main main~1
