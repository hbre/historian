// Resolves a POSIX `sh` for the fixture scripts. On Windows, `sh` is often missing from PATH
// (for example in PowerShell) although Git for Windows ships one next to git.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

function resolveSh(): string {
  if (spawnSync('sh', ['-c', 'exit 0']).status === 0) {
    return 'sh';
  }
  if (process.platform === 'win32') {
    // `git --exec-path` is <root>/mingw64/libexec/git-core; sh.exe is in <root>/usr/bin or <root>/bin.
    const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    let root = execPath;
    for (let i = 0; i < 20 && dirname(root) !== root; i++) {
      for (const sub of [join('usr', 'bin', 'sh.exe'), join('bin', 'sh.exe')]) {
        if (existsSync(join(root, sub))) {
          return join(root, sub);
        }
      }
      root = dirname(root);
    }
  }
  throw new Error('No POSIX sh found: put sh on PATH (on Windows: <Git>\\usr\\bin).');
}

export const SH = resolveSh();
