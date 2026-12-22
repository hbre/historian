# Historian for Git

A Git log for VS Code in the style of the TortoiseGit log dialog: commit graph with branches, tags and remotes, the changed files of a commit, and diffs on double-click, internal in VS Code or in an external tool such as Beyond Compare (`git difftool`). From the graph you can switch branches, create worktrees, delete branches, cherry-pick, revert, reset to a commit and manage tags; viewing alone never changes the repository. It starts from VS Code or from the terminal with `tgit log`.

![Commit graph, commit details and file list](images/log.webp)

![Double-click on a file opens the diff beside the log](images/diff.webp)

![Two selected commits and the commit context menu](images/compare.webp)

## Install

Requirements: VS Code 1.95 or newer (or a compatible editor) and Git.

Search for "Historian for Git" in the Extensions view. The extension is published as `hbre.historian-for-git` on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=hbre.historian-for-git) (VS Code) and on [Open VSX](https://open-vsx.org/extension/hbre/historian-for-git) (Kiro, VSCodium and other editors).

### `tgit`

`bin/tgit` opens the log of the current repository in VS Code (the extension must be installed). It is not part of the extension package. It needs Git and `open` (macOS) or `xdg-open` (Linux). Clone the repository and symlink the script into a directory on your `PATH`, for example `~/.local/bin`:

```bash
git clone https://github.com/hbre/historian.git
mkdir -p ~/.local/bin
ln -s "$PWD/historian/bin/tgit" ~/.local/bin/tgit
```

| Command           | Opens                                                         |
| ----------------- | ------------------------------------------------------------- |
| `tgit log`        | Log of the repository that contains the current directory     |
| `tgit log <path>` | Log of a file or directory, relative to the current directory |
| `tgit --help`     | Usage                                                         |

If the repository is open in the VS Code window that was used last, the log opens there, otherwise in a window with the repository (a new one if needed). VS Code may ask whether the extension may open the link.

### Standalone app (prototype)

Historian also runs without VS Code, in windows of its own. The prototype shows the log and diffs but does not change the repository yet. It needs Git and macOS 14.5 or newer, Windows 10 or 11 (x64), or Linux with WebKitGTK 2.44 or newer (x86_64; Ubuntu 24.04, Linux Mint 22 and later).

#### macOS

Download the `.dmg` from the [releases](https://github.com/hbre/historian/releases) whose tag starts with `app-v` and drag Historian to Applications. The app is not notarized by Apple yet, so macOS blocks it at the first start. To allow it, choose "Open Anyway" in System Settings > Privacy & Security, or remove the download mark. The links add the commands `historian` and, shorter, `hist`:

```bash
xattr -dr com.apple.quarantine /Applications/Historian.app
ln -s /Applications/Historian.app/Contents/Resources/historian ~/.local/bin/historian
ln -s /Applications/Historian.app/Contents/Resources/historian ~/.local/bin/hist
```

Or build it from source (needs [Rust](https://rustup.rs)):

```bash
npm ci && npm run app:build
ln -s "$PWD/bin/historian" ~/.local/bin/historian
ln -s "$PWD/bin/historian" ~/.local/bin/hist
```

#### Windows

Download the `-setup.exe` from the same releases and run it; it needs no administrator rights. The installer is not signed yet, so SmartScreen warns: choose "More info", then "Run anyway". To use the command `hist` in cmd, PowerShell and Git Bash, add the folder of the app to your `PATH`:

```powershell
$app = "$env:LOCALAPPDATA\Historian"
[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ";$app", 'User')
```

To build the installer from source, run `npm ci && npm run app:build` (needs [Rust](https://rustup.rs) and the C++ build tools of Visual Studio).

#### Linux

Download the `.deb` or the AppImage from the same releases. The `.deb` adds Historian to the application menu and the command `historian`:

```bash
sudo apt install ./Historian_*_amd64.deb
ln -s /usr/bin/historian ~/.local/bin/hist
```

The AppImage runs without installation. For the commands, save it as `~/.local/bin/historian-app`, make it executable (`chmod +x`), and link `bin/historian` of this repository as for macOS.

To build both from source, run `npm ci && npm run app:build` (needs [Rust](https://rustup.rs) 1.94 or newer; on Ubuntu, Linux Mint and Debian, `sh scripts/install-linux-deps.sh` installs the other packages). `sh scripts/install-app-deb.sh` builds only the `.deb` and installs it with `dpkg`.

#### Use

`hist` opens the log of the current repository, `hist <path>` that of a file or directory. The first time, the app asks whether you trust the repository; "Repository > Change Trust…" changes the answer. "File > Open Repository…" opens another one; the last repositories and your favorites are under "File > Open Recent".

"Historian > Settings…" (`Cmd+,`; on Windows and Linux "Repository > Settings…", `Ctrl+,`) sets the language, the color theme, the fonts, the diff that a double-click opens and the external diff tool. It offers the tools that are installed, for example Beyond Compare or VS Code, and does not change your Git configuration.

The app speaks English and German. It follows the language of your system, and English if there is no translation, until you choose a language in the settings. A change counts at once in all windows and in the menu bar.

`Cmd++` and `Cmd+-` zoom the windows of the app, `Cmd+0` goes back to the actual size (menu "View"; `Ctrl` on Windows and Linux). The app remembers the zoom.

## Usage

Open the log with `Cmd+Alt+L` (macOS) or `Ctrl+Alt+L`, with the command "Historian: Show Log", with the Historian icon in the activity bar, with the "Show Log" button of a repository in the Source Control view, or with `tgit log`. "Show Log" in the context menu of the Explorer and of editor tabs shows the history of one file or folder.

| Action                               | Result                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| Click a commit                       | Message, author, date and changed files below                                      |
| `Cmd`/`Ctrl`-click a second commit   | Files changed from the older to the newer of the two                               |
| Double-click a file (or `Enter`)     | Diff with the default tool                                                         |
| Right-click a commit                 | Compare with working tree, copy hash, compare as directories in the external tool  |
| Right-click a file                   | Internal or external diff, open the file in this version, copy path                |
| Arrow keys, `Home`, `End`, page keys | Move in the commit list or the file list                                           |
| Drag the splitter                    | Resize the detail area                                                             |
| Search field                         | Text in the message, `author:<name>` or a hash prefix (4+ characters); hides graph |
| "Refresh"                            | Reload (the view does not update by itself)                                        |

Merge commits are compared with their first parent, root commits with the empty tree.

## Filter and view options

Nothing in this section changes the repository. Filters are not saved when the view closes; the view options are remembered per repository, the columns (below) for all repositories.

| Control                   | Result                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Branch selector           | All branches, the current branch, or "Select…" for any local branches, remote branches and tags                    |
| Two refs selected         | Both histories, `A..B` (in B, not in A) or `A...B` (in one, not in both); a button swaps A and B                   |
| "From" / "To"             | Commit date, whole days, both inclusive; each is optional                                                          |
| Search field and selector | Message (default), author or committer; words must all occur, `"quoted words"` are one term; "Regex", "Aa"         |
| "Clear"                   | Removes all filters                                                                                                |
| "View" menu               | First parent, no merges, labeled commits only, follow renames (log of one file), hide branch, remote or tag badges |
| Right-click a ref badge   | "Show log of <ref>"                                                                                                |

The graph is hidden while a search, a date range, "No merges", "Follow renames" or a range is active.

The header of the list and the lower part of the "View" menu (also a right-click on the header) set how the list looks:

| Control                                   | Result                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Drag a border in the header               | Width of the column; the left and right arrow keys do the same while the border has the focus             |
| Double-click a border                     | Default width of that column                                                                              |
| "Show graph" / "author" / "date" / "hash" | Hide or show the column                                                                                   |
| "Relative dates"                          | Time since the commit ("3 hours ago") instead of date and time, which is then in the tooltip; default off |
| "Gravatar images"                         | Image of the author next to the name; default off                                                         |
| "Reset columns"                           | Default widths, all columns                                                                               |

While "Gravatar images" is on, `www.gravatar.com` receives the SHA-256 hash of the email address of each author shown (never the address itself); while it is off, nothing is requested.

## Working tree, files and navigation

- **Working tree changes:** if the working tree or the index differs from HEAD, or there are untracked files, the list starts with this row. It shows staged, unstaged and untracked files (conflicts as `U`); double-click diffs HEAD against the working file. It is not shown with a search or date range, without the current branch in the list, or in Restricted Mode, and it is updated by "Refresh".
- **File list (right-click):** show the log of the file, save this version as…, compare with the working file, open the working file, reveal in Explorer. "Save this version as…" writes only the file you choose.
- **Navigation:** the parents in the detail area are links. `Alt+Left` / `Alt+Right` (or the arrow buttons) go back and forward through the selected commits. "Go to…" takes a hash, branch, tag or `HEAD` (pasting a hash into the list does the same), loads the list up to the commit and can be cancelled. "Contained in" lists the branches and tags that contain a commit.
- **Copy:** "Copy message" and "Copy commit info" (hash, author, date, message, changed files) in the commit menu; with two selected commits, both.

## Branches and worktrees

These actions need Git 2.23 or newer.

| Action                        | Result                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| Right-click a branch badge    | Switch to it (a remote branch gets a tracking branch), new worktree, delete branch |
| Right-click a commit or a tag | Check out detached, new branch here; on a commit also new worktree                 |
| "Fetch" button                | `git fetch --all --prune`                                                          |

- If local changes are in the way of a switch, "Stash, Switch and Restore" is offered. Nothing is ever switched with `--force`; if the changes cannot be restored, they stay in the stash.
- "Delete branch…" offers the local and the remote branch. A branch that is not fully merged is only deleted after a warning that names the number of commits that would be lost. The default branch of a remote needs an extra confirmation.

## Cherry-pick, revert, reset and tags

These actions change the repository. They are in the context menu of a commit (and, for tags, of a tag badge); each one names what it does and asks before it loses anything.

| Action                               | Result                                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Commit: "Cherry-pick onto <branch>…" | Applies the commit, or both of two selected commits (older first), as a commit, as a commit with `-x`, or without committing     |
| Commit: "Revert…"                    | Reverts the commit, or both of two selected commits (newer first), as a commit or without committing                             |
| Commit: "Reset <branch> to this…"    | Mixed (default), soft or hard reset of the current branch; "Reset HEAD" if detached                                              |
| Commit: "New tag here…"              | Name and optional message (with a message the tag is annotated); never moves an existing tag                                     |
| Tag badge: "Push tag to <remote>…"   | Pushes this tag only (`origin`, else the only remote); a tag of the same name at another object on the remote is not overwritten |
| Tag badge: "Delete tag…"             | Deletes it locally and, if you select it, on a remote; fails if the tag on the remote changed since the dialog asked             |

- **Stopped operations:** while a cherry-pick or revert is in progress, also one started in a terminal, a bar above the list says so, with "Open Source Control", "Continue", "Skip" and "Abort". It updates with "Refresh" and after every action. Resolve conflicts in Source Control, then "Continue". "Apply without committing" never leaves an operation behind; after a conflict there the message offers "Undo".
- **Merge, rebase, cherry-pick, revert in progress:** cherry-pick, revert and reset are refused with a message.

### Safety

- Nothing runs with `--force`; every action reads the state again right before it writes and stops if HEAD or the branch changed since you confirmed.
- **Reset** asks if commits would no longer be reachable from any branch or tag (it names their number) or if files would lose their contents (it names the files): changes to tracked files, and untracked or ignored files that the target commit tracks, which Git would overwrite without a word. "Stash, then Reset" keeps those changes in a stash first; ignored files and nested repositories are not stashed and stay listed.
- **Abort** and **Undo** ask first and list what they discard, including conflict resolutions you already made. "Abort" also names the commits that the operation has made so far.
- Cherry-picking or reverting a **merge commit** asks, because the changes relative to the first parent are used (a revert also says that merging the branch again will not bring them back). Reverting a commit that is not on the current branch asks. A commit that is already on the branch is not cherry-picked again.
- **Tags:** deleting offers the local tag (preselected) and the tag on each remote (not preselected), then asks once. A remote that cannot be asked is named, and the local side is still offered.
- These actions are not available in Restricted Mode (see below).

## Settings

| Setting                             | Default    | Meaning                                                                      |
| ----------------------------------- | ---------- | ---------------------------------------------------------------------------- |
| `historian.defaultDiff`             | `internal` | Diff tool for double-click: `internal` or `external`                         |
| `historian.externalDiffTool`        | empty      | Tool for `git difftool --tool=<name>`; empty = `diff.tool` of the Git config |
| `historian.openInNewWindow`         | `false`    | Move the log into its own window                                             |
| `historian.pageSize`                | `500`      | Commits loaded per block                                                     |
| `historian.worktreeLocation`        | `inside`   | New worktree: `inside` (`.worktrees/<branch>`) or `sibling` folder           |
| `historian.openWorktreeAfterCreate` | `ask`      | After creating a worktree: `ask`, `newWindow` or `never`                     |
| `historian.language`                | `auto`     | Language of Historian: `auto` (that of VS Code), `en` or `de`                |

For Beyond Compare set `historian.externalDiffTool` to `bc`, or configure Git with `git config --global diff.tool bc`.

Historian speaks English and German. With `auto` it follows the display language of VS Code, and English if there is no translation; dates and relative times then stay in the language of your system (on Windows VS Code hands on its own display language, so they follow that). If you choose a language, it counts for both. The names of the commands and the texts of the settings always follow VS Code. The [standalone app](#standalone-app-prototype) has its own choice. Output of Git is shown as it is, in English.

## Restricted Mode

The external diff tool, the comparison with the working tree, the working tree row, "Compare with working file", fetch and all branch, worktree, cherry-pick, revert, reset and tag actions can run commands configured in a repository (hooks, filters). They therefore need a trusted window with a workspace folder that is the repository, contains it or lies inside it. Otherwise only the log and the internal diff between commits work; the buttons "Continue", "Skip" and "Abort" of the operation bar are disabled, "Open Source Control" is not.

## Development

Prerequisites: Node.js (LTS), Git, [pre-commit](https://pre-commit.com).

```bash
npm ci
pre-commit install
```

To try the current state in your installed IDE:

```bash
npm run install:prerelease
```

This builds a `<next version>-dev.<time stamp>` package, installs it over the installed version and checks the result. `package.json` is not changed. To go back to the released version (Marketplace, or Open VSX in Kiro and VSCodium):

```bash
npm run install:marketplace
```

The scripts use `code`, `kiro` or `codium`, depending on the integrated terminal they run in, and `code` elsewhere. Set `HISTORIAN_IDE` to choose another CLI (`code`, `code-insiders`, `codium`, `codium-insiders`, `kiro`, `cursor` or `windsurf`), for example `HISTORIAN_IDE=kiro npm run install:prerelease`. The CLI must be on your `PATH` (command palette: "Shell Command: Install ... command in PATH"). Reload the window afterwards.

In VS Code, `F5` starts an Extension Development Host (`npm run watch` runs automatically beforehand).

| Script                            | Purpose                                 |
| --------------------------------- | --------------------------------------- |
| `npm run build`                   | Build both bundles into `dist/`         |
| `npm run watch`                   | Build in watch mode                     |
| `npm run lint`                    | ESLint and typecheck (`tsc --noEmit`)   |
| `npm run typecheck`               | Typecheck only                          |
| `npm run format`                  | Apply Prettier to all files             |
| `npm test`                        | Unit tests (Vitest)                     |
| `npm run test:coverage`           | Unit tests with coverage                |
| `npm run test:integration`        | Integration tests in the Extension Host |
| `sh test/shell/tgit_test.sh`      | Tests for `bin/tgit`                    |
| `sh test/shell/historian_test.sh` | Tests for `bin/historian`               |
| `npm run package`                 | Create a `.vsix` with `vsce`            |
| `pre-commit run -a`               | Run all formatting and lint hooks       |

With `VSCODE_PATH=<executable>` the integration tests use an installed VS Code instead of downloading one. They open a VS Code window. In the test host, dialogs of the writing actions are answered by the test (`src/vscode/testApi.ts`); the real menus and dialogs are in the manual checklist.

Requirements and architecture: `docs/SPEC.md`, `docs/DESIGN.md`, `docs/TASKS.md`. Performance: `docs/PERFORMANCE.md`. Manual acceptance checklist: `docs/ACCEPTANCE.md`.

## License

Copyright (C) 2026 Henning Bredenkötter. Licensed under the GNU General Public License, version 3 only (`GPL-3.0-only`), see [LICENSE](LICENSE).

Historian is an independent project. It is not affiliated with or endorsed by the TortoiseGit project.
