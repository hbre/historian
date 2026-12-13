#!/usr/bin/env node
// Creates a large synthetic repository for the performance measurements (TASKS T13):
//
//   node test/perf/make-big-repo.mjs <target> [commits]     (default 1200000)
//
// Deterministic (seeded generator, fixed timestamps), bare-bones `git fast-import`, no network.
// The shape follows a large project such as the Linux kernel: one mainline, many short topic
// branches and a few long-lived subsystem branches that are merged again and again (several graph
// lanes), about 7 % merge commits, release tags, remote refs, unmerged branches and 4000 files.
// The commit-graph is NOT written; measure.mjs adds and removes it to compare both cases.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { once } from 'node:events';

const [target, countArg = '1200000'] = process.argv.slice(2);
const count = Number(countArg);
if (target === undefined || !Number.isInteger(count) || count < 100) {
  console.error('usage: make-big-repo.mjs <target> [commits >= 100]');
  process.exit(2);
}
if (existsSync(target) && readdirSync(target).length > 0) {
  console.error(`make-big-repo.mjs: ${target} is not empty`);
  process.exit(1);
}

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
execFileSync('git', ['init', '--quiet', '--initial-branch=master', target], { env });

/** mulberry32: small seeded generator, the same repository on every run. */
let seed = 0x5eed;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const below = (n) => Math.floor(random() * n);

const AUTHORS = Array.from({ length: 400 }, (_, i) => `Developer ${i} <dev${i}@example.com>`);
const AREAS = [
  'arch',
  'block',
  'drivers',
  'fs',
  'include',
  'kernel',
  'mm',
  'net',
  'sound',
  'tools',
];
const VERBS = ['Fix', 'Add', 'Remove', 'Refactor', 'Document', 'Simplify', 'Rework', 'Use'];
const NOUNS = ['locking', 'error path', 'probe', 'refcount', 'timeout', 'memory leak', 'tracing'];

const FILES = 4000;
/** 10 areas x 20 directories x 20 files. */
const filePath = (i) =>
  `${AREAS[i % 10]}/sub${Math.floor(i / 10) % 20}/file${Math.floor(i / 200)}.c`;

const git = spawn(
  'git',
  ['-C', target, 'fast-import', '--quiet', '--date-format=raw', '--active-branches=64'],
  {
    env,
    stdio: ['pipe', 'inherit', 'inherit'],
  },
);
let buffer = '';
async function emit(text) {
  buffer += text;
  if (buffer.length > 1 << 20) {
    const full = !git.stdin.write(buffer);
    buffer = '';
    if (full) await once(git.stdin, 'drain');
  }
}
const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;

let mark = 0;
let time = 1_100_000_000;
let remaining = count;

/** One commit on `ref`; `from` and `merges` are marks. Returns its mark. */
async function commit(ref, subject, from, merges = [], files = 1) {
  mark++;
  remaining--;
  time += 1 + below(600);
  const who = AUTHORS[below(AUTHORS.length)];
  let text = `commit ${ref}\nmark :${mark}\n`;
  text += `author ${who} ${time - below(86400 * 3)} +0000\n`;
  text += `committer ${who} ${time} +0000\n`;
  text += data(`${subject}\n\nSigned-off-by: ${who}`);
  if (from !== undefined) text += `from :${from}\n`;
  for (const m of merges) text += `merge :${m}\n`;
  for (let i = 0; i < files; i++) {
    const file = from === undefined ? i : below(FILES);
    text += `M 100644 inline ${filePath(file)}\n${data(`/* ${mark} */\n`)}`;
  }
  await emit(`${text}\n`);
  return mark;
}

const subject = () =>
  `${AREAS[below(AREAS.length)]}: ${VERBS[below(VERBS.length)]} ${NOUNS[below(NOUNS.length)]}`;

let master = await commit('refs/heads/master', 'Initial commit', undefined, [], FILES);

/** Long-lived subsystem trees: pulled into master now and then, never closed. */
const trees = [];
for (let i = 0; i < 6; i++) {
  trees.push({ ref: `refs/remotes/origin/subsystem-${i}`, tip: master, pending: 0 });
}
/** Short topic branches: closed by their merge. */
let topics = [];
let topicId = 0;
let release = 0;
const tagEvery = Math.max(20, Math.floor(count / 600));
let nextTag = tagEvery;

while (remaining > 40) {
  const roll = random();
  if (roll < 0.07 && topics.length < 16) {
    // Ref names are reused per slot: fast-import keeps every branch it has seen in memory.
    const slot = [...Array(16).keys()].find((i) => topics.every((topic) => topic.slot !== i));
    const left = 1 + below(random() < 0.03 ? 150 : 9);
    const ref = `refs/heads/topic/${slot}`;
    topics.push({ slot, id: topicId++, ref, base: master, tip: master, left });
  } else if (roll < 0.55 && topics.length > 0) {
    const topic = topics[below(topics.length)];
    if (topic.left > 0) {
      topic.tip = await commit(topic.ref, subject(), topic.tip);
      topic.left--;
    } else {
      if (topic.tip !== topic.base) {
        master = await commit('refs/heads/master', `Merge branch 'topic-${topic.id}'`, master, [
          topic.tip,
        ]);
      }
      await emit(`reset ${topic.ref}\nfrom 0000000000000000000000000000000000000000\n\n`);
      topics = topics.filter((other) => other !== topic);
    }
  } else if (roll < 0.75) {
    const tree = trees[below(trees.length)];
    tree.tip = await commit(tree.ref, subject(), tree.tip);
    tree.pending++;
    if (tree.pending > 5 + below(80)) {
      const name = tree.ref.slice('refs/remotes/'.length);
      master = await commit('refs/heads/master', `Merge tag '${name}'`, master, [tree.tip]);
      tree.pending = 0;
      // Back-merge, as subsystem maintainers do before a new cycle.
      if (random() < 0.2) {
        tree.tip = await commit(tree.ref, 'Merge master', tree.tip, [master]);
      }
    }
  } else {
    master = await commit('refs/heads/master', subject(), master);
  }
  if (count - remaining >= nextTag) {
    nextTag += tagEvery;
    await emit(`reset refs/tags/v${Math.floor(release / 10)}.${release % 10}\nfrom :${master}\n\n`);
    release++;
  }
}

// What stays open: the remaining topic branches, a remote master a bit behind, the last release.
for (const topic of topics) {
  if (topic.tip === topic.base) topic.tip = await commit(topic.ref, subject(), topic.tip);
}
await emit(`reset refs/remotes/origin/master\nfrom :${master}\n\n`);
while (remaining > 0) {
  master = await commit('refs/heads/master', subject(), master);
}
git.stdin.end(buffer);
const [code] = await once(git, 'close');
if (code !== 0) process.exit(1);
// HEAD stays on master; the work tree is filled so that the comparison with it works.
execFileSync('git', ['-C', target, 'reset', '--quiet', '--hard', 'master'], { env });
console.log(`${target}: ${count - remaining} commits, ${release} tags`);
