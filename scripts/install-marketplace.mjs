// Replaces a locally installed build with the latest published version
// (VS Code: Marketplace, Kiro and VSCodium: Open VSX).
import { cli, extensionId, ide, installedVersion } from './vscode.mjs';

const before = installedVersion();
ide(`--install-extension ${extensionId} --force`, { stdio: 'inherit' });

const installed = installedVersion();
if (!installed || installed.includes('-')) {
  console.error(
    `\nFAILED: installed is ${installed ?? 'nothing'} (before: ${before ?? 'nothing'}).`,
  );
  process.exit(1);
}
console.log(
  `\nOK: published version ${installed} is installed (${cli}, before: ${before ?? 'nothing'}).`,
);
console.log('Run "Developer: Reload Window".');
