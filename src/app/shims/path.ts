// `node:path` in the app bundles (esbuild.app.mjs): the POSIX functions of path-browserify.
import path from 'path-browserify';

export const { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } = path;
