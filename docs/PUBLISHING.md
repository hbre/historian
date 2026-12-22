# Publishing

Publishing starts only with a pushed tag `v<version>`: `.github/workflows/publish.yml` verifies the tag against `package.json`, publishes to both registries and creates the GitHub release. The same tag releases a beta of the [standalone app](#standalone-app). Pushing the tag is the approval, so only push a tag when the version should go live.

## Targets

| Registry            | Used by                                | How                                           | Credential                                   |
| ------------------- | -------------------------------------- | --------------------------------------------- | -------------------------------------------- |
| VS Code Marketplace | VS Code                                | Upload on marketplace.visualstudio.com/manage | Microsoft account that owns publisher `hbre` |
| Open VSX            | Kiro, VSCodium and other VS Code forks | `ovsx publish`                                | Namespace `hbre` and an Open VSX token       |

Global Azure DevOps PATs were retired on 2026-12-01, so `vsce publish` with `VSCE_PAT` no longer works. The Marketplace is published with [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) (`vsce publish --oidc`) from the release workflow.

### Setup for the release workflow

- Marketplace: in the publisher settings, add a GitHub trusted publisher for `hbre/historian` with the workflow `publish.yml` and the environment `release`.
- Open VSX: create the repository secret `OVSX_PAT` (Settings → Secrets and variables → Actions). Optionally, add required reviewers to the environment `release`.

## Before the first publication

- [x] Choose a license, add `LICENSE`, set `license` in `package.json`, remove `--skip-license` from the `package` script.
- [x] Set the version and update `CHANGELOG.md`.
- [x] Rewrite the "Install" section of the README.
- [x] `tgit` is not part of the `.vsix`: the README explains how to get it from a clone.
- [x] Make the GitHub repository public. The README images, `repository`, `bugs` and `homepage` point to it, so they do not work while it is private.
- [x] Create the Marketplace publisher `hbre`, or confirm that it exists and belongs to us.
- [x] Create the Open VSX account, sign the publisher agreement and create the namespace `hbre`.
- [x] Run the manual checklist in `docs/ACCEPTANCE.md`.
- [x] Try the `.vsix` in Kiro (`engines.vscode` must not be newer than the VS Code base of Kiro).

## Publish

1. Update the version in `package.json`, `src-tauri/Cargo.toml` and `CHANGELOG.md`, run `npm install` and `cargo check --manifest-path src-tauri/Cargo.toml` to update the lock files, merge to `main`.
2. Tag `v<version>` on `main` and push the tag. The release workflows do the rest: `publish.yml` for the extension (checks, `.vsix`, Marketplace, Open VSX, GitHub release), `publish-app.yml` for the app. Approve both deployments if the environment `release` asks for it.

Manual fallback (for example if the workflow fails after the Marketplace step):

- Marketplace: on marketplace.visualstudio.com/manage, select publisher `hbre` and upload `historian-for-git-<version>.vsix`.
- Open VSX: `OVSX_PAT=<token> npx ovsx publish historian-for-git-<version>.vsix`. Namespace creation is a one-time step: `npx ovsx create-namespace hbre`.
- For a verified namespace, claim it with an issue in [EclipseFdn/open-vsx.org](https://github.com/EclipseFdn/open-vsx.org).

A version that already exists in a registry cannot be published again, so bump the version before retrying.

Tokens never go into the repository.

The Marketplace requires a unique display name and a unique extension name across all publishers. "Historian" is taken, hence "Historian for Git" and `historian-for-git`.

## Standalone app

`.github/workflows/publish-app.yml` builds a `.dmg` for Apple silicon and Intel, an installer for Windows (x64), a `.deb` and an AppImage for Linux (x86_64) when a tag `v<version>` is pushed, the same tag as for the extension. It creates the GitHub pre-release `v<version>-beta` with them, and with it that tag. The release is not marked as "Latest"; that stays with the extension. Started by hand (Actions → Publish app), the workflow only builds, and the files are artifacts of the run.

The app has the version of the extension: `tauri.conf.json` reads it from `package.json`, and `Cargo.toml` must have the same one, which the workflow checks. "beta" is only part of the tag and the release, not of the version: Debian would take a final `0.5.0` for older than `0.5.0-beta`.

The two workflows are independent: if one fails, the other one still releases.

`npm run app:dmg` builds the same `.dmg` locally (needs `rustup target add x86_64-apple-darwin`). On Windows, `npm run app:build` builds the installer in `src-tauri/target/release/bundle/nsis/`; it needs Rust and the "Desktop development with C++" of the Visual Studio Build Tools.

On Linux, `npm run app:build` builds the `.deb` and the AppImage (`src-tauri/target/release/bundle/`), and `sh test/app/package.sh <package>` checks each of them without installing it. The first AppImage build downloads its tools from GitHub. The packages need the glibc of the system they were built on or a newer one, so releases are built on Ubuntu 24.04.

### Signature

Without secrets, the app has an ad-hoc signature, and macOS blocks it after a download until the user allows it. With an Apple Developer account, create these repository secrets; the next release is then signed and notarized:

| Secret                       | Content                                                           |
| ---------------------------- | ----------------------------------------------------------------- |
| `APPLE_CERTIFICATE`          | "Developer ID Application" certificate with key as `.p12`, base64 |
| `APPLE_CERTIFICATE_PASSWORD` | Password of the `.p12`                                            |
| `APPLE_ID`                   | Apple account                                                     |
| `APPLE_PASSWORD`             | App-specific password of the account                              |
| `APPLE_TEAM_ID`              | Team ID                                                           |

Then also remove the note about the blocked start from the README.

The Windows installer is not signed, so SmartScreen warns after a download. A certificate would be configured in `bundle.windows` of `src-tauri/tauri.windows.conf.json`.
