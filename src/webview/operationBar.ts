// The bar above the list while a cherry-pick or revert is in progress (SPEC F16.1). The model is
// pure and testable with Vitest; `OperationBar` only renders it.
import { t } from '../shared/l10n';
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

/** Why the buttons are not available without `canWrite`: Restricted Mode, or not in the app yet. */
export type Unavailable = 'restricted' | 'app';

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
  unavailable: Unavailable = 'restricted',
): OperationBarModel | undefined {
  if (operation === undefined) {
    return undefined;
  }
  const sentences = [t(`operation.inProgress.${operation.kind}`)];
  if (operation.unresolved > 0) {
    sentences.push(t('operation.unresolved', { count: operation.unresolved }));
  }
  const scm: OperationButton = {
    label: t('operation.openScm'),
    action: 'openScm',
    disabled: false,
    title: t('operation.openScm.hint'),
  };
  if (operation.kind === 'merge' || operation.kind === 'rebase') {
    sentences.push(t('operation.blocks'));
    return { text: sentences.join(' '), buttons: [scm] };
  }
  const button = (action: 'continue' | 'skip' | 'abort', title: string): OperationButton => ({
    label: t(`operation.${action}`),
    action,
    disabled: !canWrite,
    title: canWrite ? title : `${title} ${t(`operation.unavailable.${unavailable}.hint`)}`,
  });
  // A disabled button's tooltip is not reachable by keyboard or screen reader: the text says why.
  if (!canWrite) {
    sentences.push(t(`operation.unavailable.${unavailable}`));
  }
  return {
    text: sentences.join(' '),
    buttons: [
      scm,
      button('continue', t('operation.continue.hint')),
      button('skip', t('operation.skip.hint')),
      button('abort', t(`operation.abort.hint.${operation.kind}`)),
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
    // Set in the page of the app (esbuild.app.mjs).
    const unavailable = this.element.dataset.unavailable === 'app' ? 'app' : 'restricted';
    const model = operationBarModel(operation, canWrite, unavailable);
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
