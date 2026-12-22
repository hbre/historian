// The external diff tools that the app can offer without any Git configuration: where they are
// installed and how `git difftool` starts them (DESIGN "Standalone app", Settings).

export interface KnownTool {
  /** Name for `git difftool --tool=`; Git's own name if it knows the tool. */
  name: string;
  label: string;
  /**
   * Where to look, best first: a name in `PATH`, an absolute path, one in the home folder (`~/`) or
   * in the folder of a variable (`%ProgramFiles%/`). The end `.exe` can be left out.
   */
  programs: readonly string[];
  /** Arguments after the program. Missing: Git knows the tool and only needs its path. */
  args?: string;
  /** Cannot compare whole folders (`--dir-diff`). */
  filesOnly?: true;
}

/** The program in an app bundle, installed for all users or for one. */
function inApp(path: string): string[] {
  return [`/Applications/${path}`, `~/Applications/${path}`];
}

/** A program on Windows, installed for all users or for one. */
function inPrograms(...paths: string[]): string[] {
  return ['%ProgramFiles%', '%ProgramFiles(x86)%', '%LOCALAPPDATA%/Programs'].flatMap((folder) =>
    paths.map((path) => `${folder}/${path}`),
  );
}

export const KNOWN_TOOLS: readonly KnownTool[] = [
  {
    name: 'bc',
    label: 'Beyond Compare',
    // `bcomp` waits until the comparison is closed, `bcompare` (Linux) as well.
    programs: [
      'bcomp',
      ...inApp('Beyond Compare.app/Contents/MacOS/bcomp'),
      ...inPrograms('Beyond Compare 5/BComp', 'Beyond Compare 4/BComp'),
      'bcompare',
    ],
  },
  {
    name: 'vscode',
    label: 'Visual Studio Code',
    // On Windows a shell script too, next to `code.cmd`.
    programs: [
      'code',
      ...inApp('Visual Studio Code.app/Contents/Resources/app/bin/code'),
      ...inPrograms('Microsoft VS Code/bin/code'),
    ],
    // Older versions of Git do not know it.
    args: '--wait --diff "$LOCAL" "$REMOTE"',
    filesOnly: true,
  },
  {
    name: 'winmerge',
    label: 'WinMerge',
    programs: ['WinMergeU', ...inPrograms('WinMerge/WinMergeU')],
  },
  {
    name: 'opendiff',
    label: 'FileMerge',
    // Not from PATH: /usr/bin/opendiff is always there, but only works with Xcode.
    programs: ['/Applications/Xcode.app/Contents/Developer/usr/bin/opendiff'],
  },
  {
    name: 'kaleidoscope',
    label: 'Kaleidoscope',
    programs: ['ksdiff'],
    args: '--partial-changeset --path "$MERGED" -- "$LOCAL" "$REMOTE"',
  },
  {
    name: 'p4merge',
    label: 'P4Merge',
    programs: [
      'p4merge',
      ...inApp('p4merge.app/Contents/MacOS/p4merge'),
      ...inPrograms('Perforce/p4merge'),
    ],
    filesOnly: true,
  },
  {
    name: 'kdiff3',
    label: 'KDiff3',
    programs: [
      'kdiff3',
      ...inApp('kdiff3.app/Contents/MacOS/kdiff3'),
      ...inPrograms('KDiff3/bin/kdiff3', 'KDiff3/kdiff3'),
    ],
  },
  {
    name: 'meld',
    label: 'Meld',
    programs: ['meld', ...inApp('Meld.app/Contents/MacOS/Meld'), ...inPrograms('Meld/Meld')],
  },
];

/** One word for the shell with which Git runs `difftool.<name>.cmd`. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * Git hands its options and the repository on to the tool in the environment. An editor that is
 * started this way would keep them: no network (`protocol.allow=never`), always this repository.
 */
const CLEAN_ENVIRONMENT =
  'unset $(git rev-parse --local-env-vars) GIT_LITERAL_PATHSPECS GIT_EXTERNAL_DIFF GIT_PAGER;';

/** Options in front of the Git command that tell `git difftool` how to start the tool. */
export function toolOptions({ name, args }: KnownTool, program: string): string[] {
  return [
    '-c',
    args === undefined
      ? `difftool.${name}.path=${program}`
      : `difftool.${name}.cmd=${CLEAN_ENVIRONMENT} ${shellQuote(program)} ${args}`,
  ];
}
