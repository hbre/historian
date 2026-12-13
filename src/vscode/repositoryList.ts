// Repositories of the workspace folders, for the view in the activity bar (SPEC F1.5). No
// runtime `vscode` import.
import { NotARepository, type Runner } from '../core/exec';
import { locateTarget } from '../core/repository';

/**
 * Roots of the repositories that contain the folders, without duplicates, in folder order.
 * Folders outside of a repository are left out.
 */
export async function listRepositories(folders: string[], runner: Runner): Promise<string[]> {
  const roots = await Promise.all(
    folders.map(async (folder) => {
      try {
        return (await locateTarget(folder, runner)).repo;
      } catch (error) {
        if (error instanceof NotARepository) {
          return undefined;
        }
        throw error;
      }
    }),
  );
  return [...new Set(roots.filter((root) => root !== undefined))];
}
