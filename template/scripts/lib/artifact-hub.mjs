// artifact-hub.mjs — where artifacts go (artifacts-in-the-kit D3, rule #7).
//
// One answer to "which folder does this artifact belong in": `GF_ARTIFACTS_HUB` (tests, CI), else the project's
// `artifacts.hub` setting. An absolute path (or `~/…`) is a HUB: a clone of a private artifacts repo shared by every
// project, where each project has its own folder. A relative path (the usual one is `artifacts`) is IN-REPO mode:
// artifacts live inside this project, private ones under `artifacts/_private/`, which is gitignored.
//
// Zero deps.

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';

import { getKey } from './config.mjs';
import { projectRoot } from './project-root.mjs';

export const PRIVATE_IGNORE = 'artifacts/_private/';

/** Pure — expand a leading `~`. */
export function expandHome(p, home = homedir()) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return join(home, p.slice(2));
  return p;
}

/**
 * Pure — interpret a raw `hub` value. Returns null when unset, else { mode: 'hub' | 'in-repo', dir }.
 * `dir` is absolute. In-repo mode resolves against the project root.
 */
export function interpretHub(raw, { root, home = homedir() } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const value = expandHome(String(raw).trim(), home);
  if (isAbsolute(value)) return { mode: 'hub', dir: resolve(value) };
  const dir = resolve(root, value);
  // In-repo mode stays inside the repo: `../outside` would write artifacts somewhere nobody looks.
  if (dir === resolve(root) || !dir.startsWith(resolve(root) + sep))
    throw new Error(`artifacts.hub '${raw}' must be a folder inside this repo, or an absolute path to a hub`);
  return { mode: 'in-repo', dir };
}

/**
 * The hub for this project: { mode, dir, project, root } or null when nothing says where artifacts go.
 * `project` is the folder name inside the hub: `artifacts.project`, else the project root's folder name.
 */
export function resolveHub({ root = projectRoot(), env = process.env, get = getKey, home = homedir() } = {}) {
  const raw = env.GF_ARTIFACTS_HUB || get('artifacts.hub', { root });
  const hub = interpretHub(raw, { root, home });
  if (!hub) return null;
  const project = String(
    env.GF_ARTIFACTS_PROJECT || get('artifacts.project', { root }) || basename(resolve(root))
  );
  return { ...hub, project: assertProjectName(project), root };
}

/** Pure — a project is ONE folder name inside the hub, never a path out of it. Returns the name or throws. */
export function assertProjectName(project) {
  const name = String(project ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.includes('..'))
    throw new Error(`artifacts.project '${name}' must be a plain folder name`);
  return name;
}

/**
 * A hub must already be a git clone before anything is written into it: a checkout whose config names a hub that
 * is not on this machine fails here, before any folder is created, instead of half-writing one. In-repo mode has
 * nothing to check. Throws with the fix.
 */
export function assertHubReady(hub, { exists = existsSync } = {}) {
  if (hub.mode === 'hub' && !exists(join(hub.dir, '.git')))
    throw new Error(
      `the artifacts hub ${hub.dir} is not a git clone on this machine. Clone the hub there, or point artifacts.hub elsewhere (frijoles-kit config set artifacts.hub <path>)`
    );
  return hub;
}

/** The folder that holds this project's artifacts. In-repo mode has no per-project level: the folder IS the project's. */
export function projectDir(hub) {
  return hub.mode === 'hub' ? join(hub.dir, hub.project) : hub.dir;
}

/**
 * In-repo mode: make sure `artifacts/_private/` is gitignored, once. Returns true when it added the line.
 * Hub mode: nothing to do (the hub is private as a whole).
 */
export function ensurePrivateIgnored(
  hub,
  { read = readFileSync, exists = existsSync, append = appendFileSync } = {}
) {
  if (hub.mode !== 'in-repo') return false;
  const rel = `${basename(hub.dir)}/_private/`;
  const file = join(hub.root, '.gitignore');
  const text = exists(file) ? read(file, 'utf8') : '';
  if (text.split('\n').some((l) => l.trim() === rel || l.trim() === `/${rel}`)) return false;
  append(
    file,
    `${text && !text.endsWith('\n') ? '\n' : ''}# private artifacts (rule: artifacts in one place)\n${rel}\n`
  );
  return true;
}

/** The one line an agent adds to its project's agent doc (D9): the rule, in this project's words. */
export function ruleLine(hub) {
  const where = hub.mode === 'hub' ? `${hub.dir}/${hub.project}/` : `${basename(hub.dir)}/ in this repo`;
  return (
    `- **Artifacts:** anything you make for a person to look at (a report, prototype, mockup, deck, one-pager, sketch, ` +
    `creative, brand piece, release evidence or kickoff) goes to ${where} as \`<YYYY-MM-DD-slug>/\` with an ` +
    '`artifact.json` card: `frijoles-kit artifact new <kind> "title"`, then `frijoles-kit artifact publish <id>`. ' +
    'Never loose in the repo.'
  );
}
