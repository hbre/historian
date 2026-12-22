# Changelog

## 0.5.0

- Historian also runs without VS Code: a first beta of the standalone app for macOS, Windows and Linux, released as `v0.5.0-beta` on [GitHub](https://github.com/hbre/historian/releases). It shows the log and diffs, with recent repositories and favorites, but does not change the repository yet.
- Historian in German: the log view, its menus, questions and messages. The setting `historian.language` chooses the language: `auto` (default) follows VS Code, `en` and `de` choose one, also for dates and relative times. A change counts at once, in open logs too. Terms of Git (commit, branch, cherry-pick, …) keep their names.
- The standalone app is in English and German too, with its menu bar and its dialogs. It follows the language of the system; the settings window has a choice.
- The commit list has a header. Drag its borders (or use the arrow keys) to change the width of the columns, double-click a border for the default width. Graph, author, date and hash can be hidden in the "View" menu or with a right-click on the header; "Reset columns" brings everything back. Remembered for all repositories.
- "Relative dates" in the same menus: "3 hours ago" instead of date and time.
- "Gravatar images" in the same menus, off by default: the image of the author in the list and in the details. While it is on, `www.gravatar.com` receives the SHA-256 hash of the email addresses of the authors shown.
- Fixed: the row "Working tree changes" was missing after the page of the log was loaded again.

## 0.4.1

- Security: in Restricted Mode, a repository could still run commands from its own Git configuration: filters when the log of a repository with a merge, rebase, cherry-pick or revert in progress was opened, and `textconv` or `gpg.program` when a submodule entry was shown. Both are now read with Git commands that run neither.
- Security: on Windows, a `git.exe` in the root of a repository was started instead of the installed Git. Git is now taken only from an absolute folder in `PATH`.
- Security: with a Git version that does not know `GIT_NO_LAZY_FETCH` (before 2.44), a prepared partial clone could start its credential helper in Restricted Mode.

## 0.4.0

- Cherry-pick and revert from the commit menu (one or two commits; as a commit, with the origin recorded, or without committing). Confirmations for merge commits and for a revert of a commit that is not on the branch.
- Operation bar above the list while a cherry-pick or revert is in progress (also one started elsewhere): "Open Source Control", "Continue", "Skip", "Abort". "Abort" and "Undo" ask first and list what they discard.
- "Reset <branch> to this…" (mixed, soft, hard): names the commits that become unreachable and the files that lose their contents, offers "Stash, then Reset", and shows the old and new commit with "Copy old hash".
- Tags: "New tag here…" (lightweight or annotated), "Push tag to <remote>…" and "Delete tag…" (local and per remote) in the menu of a tag badge. A tag at another object on the remote is neither overwritten nor deleted.
- None of these actions is available in Restricted Mode.

## 0.3.0

- Fixed: a log that was open when the window lost its trust ("Don't Trust") stopped working, and the shortcut opened a second one. It is replaced by a working log in Restricted Mode.
- Filter bar: branches, remote branches and tags ("Select…"), the ranges `A..B` and `A...B`, a date range, and search by message, author or committer with several words, quoted terms, regular expressions and "Match case". "Show log of <ref>" in the context menu of a ref badge.
- "View" menu: first parent, no merges, labeled commits only, follow renames in the log of a file, and hiding local branches, remote branches or tags. Stored per repository.
- The row "Working tree changes" at the top of the log lists staged, unstaged and untracked files with their diffs.
- File list: show the log of a file, save a version as…, compare with the working file, open the working file, reveal in Explorer.
- Navigation: parent links, back and forward (`Alt+Left`, `Alt+Right`), "Go to…" (hash, branch, tag, `HEAD`; cancellable), paste a hash into the list, "Contained in", "Copy message" and "Copy commit info".

## 0.2.0

- Context menus on ref badges and commits: switch (with stash and restore), detached checkout, new branch, new worktree, delete a branch locally and on the remote.
- "Fetch" button (`git fetch --all --prune`).
- Settings `historian.worktreeLocation` and `historian.openWorktreeAfterCreate`.

## 0.1.1

- The extension ID is now `hbre.historian-for-git`, because the name `historian` is taken in the VS Code Marketplace. If you installed `hbre.historian`, uninstall it.

## 0.1.0

First release.

- Read-only log view in the style of the TortoiseGit log dialog: commit graph with branches, tags and remotes.
- Changed files of a commit or between two commits, comparison with the working tree.
- Diffs in VS Code or in an external tool with `git difftool`, also for whole commits.
- Log of a single file or folder, search by message, author or hash prefix.
- Start with `Cmd+Alt+L` / `Ctrl+Alt+L`, from the activity bar, the Source Control view or the context menu.
- Start from the terminal with `tgit log` (macOS and Linux).
- Restricted Mode: the log works; actions that could run commands from the repository are disabled.
