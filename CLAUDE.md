# Historian

VS Code extension that replicates the log dialog of TortoiseGit (commit graph, file list, diffs internal or via `git difftool`). Also start from the terminal with `tgit log`.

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
- Viewing uses only read-only Git commands (`gitArgs.ts`). Writing commands only for the actions in SPEC F6 to F8 and F14 to F18 (`gitWriteArgs.ts`).
- Documentation, comments and commit messages are in English; code identifiers are in English.

## Commands

```bash
pre-commit install
pre-commit run --all-files
```

Standalone app (prototype, needs Rust): `npm run app:build` (bundle in `src-tauri/target/release/bundle/`; an app on macOS, an installer on Windows, a `.deb` and an AppImage on Linux), `npm run app:test` (Rust tests, then the tests in `test/app/` with a test build). On Linux run `sh scripts/install-linux-deps.sh` once.

UI tests: `node scripts/ui-remote.mjs [name ...]` runs them on a Linux host, without windows on this computer. The hosts `LX_REMOTE_PRIO` and `LX_REMOTE_FALLBACK` are in `.env`, which is not in Git; never write their names into the repository.

npm scripts (from T01 on): `npm run build`, `npm run watch`, `npm test`, `npm run lint`, `npm run package`.
