// Content of `historian-git:` documents (DESIGN "Diffs"): the raw blob via `git show`, so no
// filter, textconv or other command from the repository configuration runs (Workspace Trust).
// No runtime `vscode` import: the class matches `vscode.TextDocumentContentProvider` by shape.
import { EMPTY_REF, parseContentUri } from '../core/contentUri';
import type { GitService } from '../core/gitService';
import { describeError } from '../core/repository';

export class GitContentProvider {
  /**
   * @param isAllowed the repository has an open view or lies in a workspace folder; anything
   *   else (a link from elsewhere) is not read
   */
  constructor(
    private readonly createService: (repo: string) => GitService,
    private readonly isAllowed: (repo: string) => boolean,
  ) {}

  async provideTextDocumentContent(uri: { path: string; query: string }): Promise<string> {
    const target = parseContentUri(uri.path, uri.query);
    if (target === undefined) {
      throw new Error('Historian: invalid document address.');
    }
    if (target.ref === EMPTY_REF) {
      return '';
    }
    if (!this.isAllowed(target.repo)) {
      throw new Error(`Historian: open the log of "${target.repo}" to show this document.`);
    }
    try {
      const content = await this.createService(target.repo).showFile(target.ref, target.path);
      return new TextDecoder().decode(content);
    } catch (error) {
      throw new Error(describeError(error, target.repo), { cause: error });
    }
  }
}
