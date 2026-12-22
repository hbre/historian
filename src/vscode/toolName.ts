/**
 * Tool names that are safe for `--tool=`: Git's mergetool scripts read a file named after the
 * tool, so a name must not contain a path.
 */
export const TOOL_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;
