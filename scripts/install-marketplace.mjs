// Replaces a locally installed build with the latest Marketplace version.
import { code, extensionId, installedVersion } from './vscode.mjs';

const before = installedVersion();
code(`--install-extension ${extensionId} --force`, { stdio: 'inherit' });

const installed = installedVersion();
if (!installed || installed.includes('-')) {
  console.error(
    `\nFAILED: installed is ${installed ?? 'nothing'} (before: ${before ?? 'nothing'}).`,
  );
  process.exit(1);
}
console.log(
  `\nOK: Marketplace version ${installed} is installed (before: ${before ?? 'nothing'}).`,
);
console.log('Run "Developer: Reload Window" in VS Code.');
