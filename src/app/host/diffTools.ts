// The external diff tools of the app: which ones can be chosen, and how the chosen one is started.
import { invoke } from '@tauri-apps/api/core';
import { KNOWN_TOOLS, toolOptions, type KnownTool } from '../../core/diffTools';
import { GitService } from '../../core/gitService';
import { t } from '../../shared/l10n';
import { TOOL_NAME_RE } from '../../vscode/toolName';
import type { ToolChoice, ToolChoices } from '../messages';
import { gitRunner } from './gitRunner';

/** The first program of each tool that is installed. */
async function findPrograms(tools: readonly KnownTool[]): Promise<Map<KnownTool, string>> {
  const names = tools.flatMap(({ programs }) => programs);
  const paths = await invoke<(string | null)[]>('fs_programs', { names });
  const found = new Map<KnownTool, string>();
  let at = 0;
  for (const tool of tools) {
    const path = paths.slice(at, (at += tool.programs.length)).find((entry) => entry !== null);
    if (path != null) {
      found.set(tool, path);
    }
  }
  return found;
}

/** Everything that can be chosen: installed tools and those defined in the Git configuration. */
export async function toolChoices(): Promise<ToolChoices> {
  // Outside of any repository: the configuration of the user and the system.
  const git = new GitService('/', gitRunner);
  const [found, defined, configured] = await Promise.all([
    findPrograms(KNOWN_TOOLS),
    git.definedDiffTools(),
    git.configuredDiffTool(),
  ]);
  const tools: ToolChoice[] = [...found.keys()].map(({ name, label, filesOnly }) => ({
    name,
    label,
    filesOnly,
  }));
  for (const name of defined) {
    if (TOOL_NAME_RE.test(name) && !tools.some((tool) => tool.name === name)) {
      tools.push({ name, label: t('settings.externalDiffTool.definedInGit', { tool: name }) });
    }
  }
  return { tools, configured };
}

/**
 * Options for Git in front of `difftool --tool=<name>`: the tool need not be in `PATH` or known to
 * Git. None if the Git configuration defines it; then this counts.
 */
export async function launchOptions(name: string, repo: string): Promise<string[]> {
  const tool = KNOWN_TOOLS.find((known) => known.name === name);
  if (
    tool === undefined ||
    (await new GitService(repo, gitRunner).definedDiffTools()).includes(name)
  ) {
    return [];
  }
  const program = (await findPrograms([tool])).get(tool);
  // Not installed (any more): Git reports it.
  return program === undefined ? [] : toolOptions(tool, program);
}
