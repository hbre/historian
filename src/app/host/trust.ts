// Trust per repository (DESIGN "Standalone app"): asked and stored by src-tauri/src/trust.rs,
// which also enforces it. This is the copy for the synchronous checks of the shared code.
import { invoke } from '@tauri-apps/api/core';
import type { ToHost } from '../../shared/protocol';

export class RepoTrust {
  /** `undefined`: the user was never asked. */
  private readonly answers = new Map<string, boolean | undefined>();
  private readonly questions = new Map<string, Promise<boolean>>();

  /** @param onChanged the views of this repository have to be read again */
  constructor(private readonly onChanged: (repo: string) => void) {}

  isTrusted(repo: string): boolean {
    return this.answers.get(repo) === true;
  }

  /** Reads the stored answer; call it before a view of the repository is opened. */
  async load(repo: string): Promise<void> {
    if (this.answers.get(repo) === undefined) {
      this.answers.set(repo, (await invoke<boolean | null>('trust_get', { repo })) ?? undefined);
    }
  }

  /** Asks if the user never answered for this repository. */
  async askOnce(repo: string): Promise<void> {
    if (this.answers.get(repo) === undefined) {
      await this.ask(repo);
    }
  }

  /** Asks, also if there is an answer already. While a question is open, there is no second one. */
  ask(repo: string): Promise<boolean> {
    let question = this.questions.get(repo);
    if (question === undefined) {
      question = this.question(repo).finally(() => this.questions.delete(repo));
      this.questions.set(repo, question);
    }
    return question;
  }

  private async question(repo: string): Promise<boolean> {
    const before = this.isTrusted(repo);
    // Without a stored answer (`trust_ask` failed) there is no trust, as in Rust.
    let trusted = false;
    try {
      trusted = await invoke<boolean>('trust_ask', { repo });
      return trusted;
    } finally {
      this.answers.set(repo, trusted);
      if (trusted !== before) {
        this.onChanged(repo);
      }
    }
  }
}

/** Without trust a double-click shows the internal diff, also if the default is the external tool. */
export function withoutTrust(message: ToHost): ToHost {
  return message.type === 'openDiff' && message.mode === 'default'
    ? { ...message, mode: 'internal' }
    : message;
}

/** Whether a message replaces the file list, so that only the last one counts. */
export function isSelection(message: ToHost): boolean {
  return ['selectCommits', 'compareWorkingTree', 'selectWorkingTree'].includes(message.type);
}

/** Whether a message of the log view can run commands that are configured in the repository. */
export function needsTrust(message: ToHost): boolean {
  switch (message.type) {
    case 'compareWorkingTree':
    case 'selectWorkingTree':
    case 'openDirDiff':
    case 'compareCommit':
      return true;
    case 'openDiff':
      return message.mode === 'external';
    default:
      return false;
  }
}
