// The bar above the list while a cherry-pick or revert is in progress (SPEC F16.1). The model is
// pure and testable with Vitest; `OperationBar` only renders it.
import type { OperationAction, OperationInfo } from '../shared/protocol';

export interface OperationButton {
  label: string;
  action: OperationAction;
  disabled: boolean;
  title: string;
}

export interface OperationBarModel {
  text: string;
  buttons: OperationButton[];
}

const NAMES: Record<OperationInfo['kind'], string> = {
  'cherry-pick': 'cherry-pick',
  revert: 'revert',
  merge: 'merge',
  rebase: 'rebase',
};

function files(count: number): string {
  return count === 1 ? '1 file has' : `${count} files have`;
}

/**
 * What the bar shows, or `undefined` if no operation is in progress. "Continue", "Skip" and
 * "Abort" exist for a cherry-pick and a revert only (they are the ones Historian can finish); a
 * merge or rebase is finished elsewhere, and the bar explains why the actions are refused
 * (SPEC F16.4). The three buttons follow Workspace Trust (`canWrite`); "Open Source Control"
 * changes nothing.
 */
export function operationBarModel(
  operation: OperationInfo | undefined,
  canWrite: boolean,
  /** Where or why the buttons are not available without `canWrite`. */
  unavailable = 'in Restricted Mode',
): OperationBarModel | undefined {
  if (operation === undefined) {
    return undefined;
  }
  const name = NAMES[operation.kind];
  const conflicts =
    operation.unresolved > 0 ? ` ${files(operation.unresolved)} unresolved conflicts.` : '';
  const scm: OperationButton = {
    label: 'Open Source Control',
    action: 'openScm',
    disabled: false,
    title: 'Resolve the conflicts in the Source Control view',
  };
  if (operation.kind === 'merge' || operation.kind === 'rebase') {
    return {
      text:
        `A ${name} is in progress.${conflicts} ` +
        'Cherry-pick, revert and reset are not available until it is finished.',
      buttons: [scm],
    };
  }
  const reason = canWrite ? '' : ` (not available ${unavailable})`;
  const button = (label: string, action: OperationAction, title: string): OperationButton => ({
    label,
    action,
    disabled: !canWrite,
    title: `${title}${reason}`,
  });
  // A disabled button's tooltip is not reachable by keyboard or screen reader: the text says why.
  const restricted = canWrite ? '' : ` Continue, Skip and Abort are not available ${unavailable}.`;
  return {
    text: `A ${name} is in progress.${conflicts}${restricted}`,
    buttons: [
      scm,
      button(
        'Continue',
        'continue',
        'Commit the resolved changes (refused while files are unresolved)',
      ),
      button('Skip', 'skip', 'Leave out the current commit'),
      button('Abort', 'abort', `Return to the state before the ${name}`),
    ],
  };
}

/** Renders the model into `element` (hidden without one); `onAction` runs on a click. */
export class OperationBar {
  private current: OperationBarModel | undefined;

  constructor(
    private readonly element: HTMLElement,
    private readonly onAction: (action: OperationAction) => void,
  ) {}

  render(operation: OperationInfo | undefined, canWrite: boolean): void {
    const model = operationBarModel(operation, canWrite, this.element.dataset.unavailable);
    if (JSON.stringify(model) === JSON.stringify(this.current)) {
      return;
    }
    this.current = model;
    const doc = this.element.ownerDocument;
    this.element.replaceChildren();
    this.element.hidden = model === undefined;
    if (model === undefined) {
      return;
    }
    const text = doc.createElement('span');
    text.className = 'operation-text';
    text.textContent = model.text;
    this.element.appendChild(text);
    for (const entry of model.buttons) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = entry.label;
      button.title = entry.title;
      button.disabled = entry.disabled;
      button.addEventListener('click', () => this.onAction(entry.action));
      this.element.appendChild(button);
    }
  }
}
