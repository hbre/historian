# Historian

VS Code extension that replicates the log dialog of TortoiseGit (commit graph, file list, diffs internal or via `git difftool`). Also start from the terminal with `tgit log`, and trigger commit and sync with `tgit commit` and `tgit sync`.

## Documents (read before any work)

- [docs/SPEC.md](docs/SPEC.md): what is built, acceptance criteria
- [docs/DESIGN.md](docs/DESIGN.md): architecture, modules, protocol, Git calls
- [docs/TASKS.md](docs/TASKS.md): tasks in waves, status checkboxes

## Working process

- Each task is implemented by a cheap subagent (Sonnet/Haiku) with the task text + SPEC + DESIGN as context.
- After each wave, a review by a strong model (Opus, `/code-review high`) against SPEC and DESIGN; findings are fixed before the next wave starts.
- One Claude session per wave. The state lives in the repo, not in the chat.
- One commit per task, prefixed with the task ID (`T03: logParser`). Mark completed tasks in TASKS.md.
- Deviations from DESIGN are recorded in DESIGN.md in the same commit.

## Rules

- `src/core/` never imports `vscode`; everything there is testable with Vitest.
- Git only via `execFile`/`spawn` with argument arrays, never via a shell. Paths after `--`.
- Read-only Git commands, plus the write operations listed in DESIGN.md under "Write operations" (commit via the SCM view, `pull --ff-only`, `push` to the upstream). Write operations run only from an explicit user action in the extension, never from `bin/tgit`, and never in an untrusted workspace. Never use `reset`, `rebase`, `merge`, `stash`, `checkout`, `add`, force push or any other history-changing command.
- Documentation, comments and commit messages are in English; code identifiers are in English.

## Commands

```bash
pre-commit install
pre-commit run --all-files
```

npm scripts (from T01 on): `npm run build`, `npm run watch`, `npm test`, `npm run lint`, `npm run package`.
