import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../src/shared/l10n';
import { operationBarModel } from '../../src/webview/operationBar';

const labels = (model: ReturnType<typeof operationBarModel>) =>
  model?.buttons.map((button) => (button.disabled ? `(${button.label})` : button.label));

describe('operationBarModel (SPEC F16.1)', () => {
  afterEach(() => setLanguage('en'));

  it('is hidden without an operation', () => {
    expect(operationBarModel(undefined, true)).toBeUndefined();
  });

  it('offers Open Source Control, Continue, Skip and Abort for a cherry-pick', () => {
    const model = operationBarModel({ kind: 'cherry-pick', unresolved: 2 }, true);
    expect(model?.text).toBe('A cherry-pick is in progress. 2 files have unresolved conflicts.');
    expect(model?.buttons.map((button) => button.action)).toEqual([
      'openScm',
      'continue',
      'skip',
      'abort',
    ]);
    expect(labels(model)).toEqual(['Open Source Control', 'Continue', 'Skip', 'Abort']);
  });

  it('leaves out the conflicts when there are none and uses the singular for one', () => {
    expect(operationBarModel({ kind: 'revert', unresolved: 0 }, true)?.text).toBe(
      'A revert is in progress.',
    );
    expect(operationBarModel({ kind: 'revert', unresolved: 1 }, true)?.text).toBe(
      'A revert is in progress. 1 file has unresolved conflicts.',
    );
  });

  it('keeps Continue enabled with unresolved files: the host refuses with a message', () => {
    const model = operationBarModel({ kind: 'cherry-pick', unresolved: 3 }, true);
    expect(model?.buttons.find((button) => button.action === 'continue')?.disabled).toBe(false);
  });

  it('disables the writing buttons in Restricted Mode, not Open Source Control', () => {
    const model = operationBarModel({ kind: 'revert', unresolved: 1 }, false);
    expect(labels(model)).toEqual(['Open Source Control', '(Continue)', '(Skip)', '(Abort)']);
    expect(model?.buttons[1]?.title).toContain('Restricted Mode');
    expect(model?.text).toBe(
      'A revert is in progress. 1 file has unresolved conflicts. ' +
        'Continue, Skip and Abort are not available in Restricted Mode.',
    );
  });

  it('has German texts', () => {
    setLanguage('de');
    const model = operationBarModel({ kind: 'cherry-pick', unresolved: 1 }, false);
    expect(labels(model)).toEqual([
      'Quellcodeverwaltung öffnen',
      '(Fortsetzen)',
      '(Überspringen)',
      '(Abbrechen)',
    ]);
    expect(model?.text).toBe(
      'Ein Cherry-Pick ist nicht abgeschlossen. 1 Datei hat ungelöste Konflikte. ' +
        '„Fortsetzen“, „Überspringen“ und „Abbrechen“ sind im eingeschränkten Modus nicht verfügbar.',
    );
  });

  it('names another reason in the app', () => {
    const model = operationBarModel({ kind: 'revert', unresolved: 0 }, false, 'app');
    expect(model?.buttons[1]?.title).toContain('(not available in the app yet)');
    expect(model?.text).toContain('are not available in the app yet.');
  });

  it('only opens Source Control during a merge or rebase and says what is refused', () => {
    for (const kind of ['merge', 'rebase'] as const) {
      const model = operationBarModel({ kind, unresolved: 1 }, true);
      expect(model?.buttons.map((button) => button.action)).toEqual(['openScm']);
      expect(model?.text).toContain(`A ${kind} is in progress.`);
      expect(model?.text).toContain('not available');
    }
  });

  it('says in German too until when the actions are refused', () => {
    setLanguage('de');
    expect(operationBarModel({ kind: 'merge', unresolved: 2 }, true)?.text).toBe(
      'Ein Merge ist nicht abgeschlossen. 2 Dateien haben ungelöste Konflikte. ' +
        'Bis er abgeschlossen ist, sind Cherry-Pick, Revert und Reset nicht verfügbar.',
    );
  });
});
