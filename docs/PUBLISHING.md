# Publishing

Nothing is published automatically. Every publication needs the explicit approval of the repository owner.

## Targets

| Registry            | Used by                                | How                                           | Credential                                   |
| ------------------- | -------------------------------------- | --------------------------------------------- | -------------------------------------------- |
| VS Code Marketplace | VS Code                                | Upload on marketplace.visualstudio.com/manage | Microsoft account that owns publisher `hbre` |
| Open VSX            | Kiro, VSCodium and other VS Code forks | `ovsx publish`                                | Namespace `hbre` and an Open VSX token       |

Global Azure DevOps PATs were retired on 2026-12-01, so `vsce publish` with `VSCE_PAT` no longer works. To automate the Marketplace later, use [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) from GitHub Actions (`vsce publish --oidc`).

## Before the first publication

- [x] Choose a license, add `LICENSE`, set `license` in `package.json`, remove `--skip-license` from the `package` script.
- [x] Set the version and update `CHANGELOG.md`.
- [x] Rewrite the "Install" section of the README.
- [x] `tgit` is not part of the `.vsix`: the README explains how to get it from a clone.
- [x] Make the GitHub repository public. The README images, `repository`, `bugs` and `homepage` point to it, so they do not work while it is private.
- [x] Create the Marketplace publisher `hbre`, or confirm that it exists and belongs to us.
- [ ] Create the Open VSX account, sign the publisher agreement and create the namespace `hbre`.
- [ ] Run the manual checklist in `docs/ACCEPTANCE.md`.
- [ ] Try the `.vsix` in Kiro (`engines.vscode` must not be newer than the VS Code base of Kiro).

## Publish

Build one package from `main` and publish the same file to both registries:

```bash
npm ci && npm run package
```

1. Marketplace: on marketplace.visualstudio.com/manage, select publisher `hbre` and upload `historian-for-git-<version>.vsix`.
2. Open VSX: `ovsx` reads the token from `OVSX_PAT`. Create the namespace once, then publish:

```bash
npx ovsx create-namespace hbre
npx ovsx publish historian-for-git-<version>.vsix
```

3. For a verified namespace, claim it with an issue in [EclipseFdn/open-vsx.org](https://github.com/EclipseFdn/open-vsx.org).
4. Tag `v<version>` and create a GitHub release with the `.vsix`.

Tokens never go into the repository.

The Marketplace requires a unique display name and a unique extension name across all publishers. "Historian" is taken, hence "Historian for Git" and `historian-for-git`.
