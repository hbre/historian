// The remote that pushing a tag proposes (SPEC F18.2). One rule for the menu label of the webview,
// the push of the host and the plan of core, so the label never names a remote the push does not
// use. Pure, no imports.

/** `origin`, else the only remote; `undefined` if the user has to choose (or there is none). */
export function defaultRemote(remotes: readonly string[]): string | undefined {
  if (remotes.includes('origin')) {
    return 'origin';
  }
  return remotes.length === 1 ? remotes[0] : undefined;
}
