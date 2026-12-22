// `node:fs` and `node:child_process` in the app bundles. A web page has no synchronous file access
// and starts no processes; the shared modules that need them are the writing actions, which the
// prototype does not offer. A call is a bug, so it fails loudly.
function unavailable(name: string) {
  return (): never => {
    throw new Error(`${name} is not available in the app.`);
  };
}

export const appendFileSync = unavailable('appendFileSync');
export const existsSync = unavailable('existsSync');
export const lstatSync = unavailable('lstatSync');
export const mkdirSync = unavailable('mkdirSync');
export const readdirSync = unavailable('readdirSync');
export const readFileSync = unavailable('readFileSync');
export const realpathSync = Object.assign(unavailable('realpathSync'), {
  native: unavailable('realpathSync.native'),
});
export const statSync = unavailable('statSync');
export const execFile = unavailable('execFile');
export const spawn = unavailable('spawn');
