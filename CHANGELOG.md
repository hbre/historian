# Changelog

## Unreleased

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
