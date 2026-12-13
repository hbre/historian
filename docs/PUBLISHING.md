# Publishing

Nothing is published automatically. Every publication needs the explicit approval of the repository owner.

## Targets

| Registry            | Used by                                | Tool           | Credential                             |
| ------------------- | -------------------------------------- | -------------- | -------------------------------------- |
| VS Code Marketplace | VS Code                                | `vsce publish` | Publisher `hbre` and its access token  |
| Open VSX            | Kiro, VSCodium and other VS Code forks | `ovsx publish` | Namespace `hbre` and an Open VSX token |

## Open before the first publication

- [ ] Choose a license, add `LICENSE`, set `license` in `package.json`, remove `--skip-license` from the `package` script.
- [ ] Make the GitHub repository public. The README images, `repository`, `bugs` and `homepage` point to it, so they do not work while it is private.
- [ ] Create the Marketplace publisher `hbre`, or confirm that it exists and belongs to us.
- [ ] Create the Open VSX account, sign the publisher agreement and create the namespace `hbre`.
- [ ] Run the manual checklist in `docs/ACCEPTANCE.md`.
- [ ] Try the `.vsix` in Kiro (`engines.vscode` must not be newer than the VS Code base of Kiro).
- [ ] Set the version and update `CHANGELOG.md`.
- [ ] Rewrite the "Install" section of the README.
- [ ] `tgit` is not part of the `.vsix`: decide whether Marketplace users get it without a clone.

## Publish

Build one package and publish the same file to both registries:

```bash
npm run package
npx @vscode/vsce publish --packagePath historian-<version>.vsix
npx ovsx publish historian-<version>.vsix
```

`vsce` reads the token from `VSCE_PAT`, `ovsx` from `OVSX_PAT`. Tokens never go into the repository.

The display name must be unique in the Marketplace. "Historian" is taken, hence "Historian for Git".
