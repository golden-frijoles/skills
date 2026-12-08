#!/usr/bin/env node
// artifact.mjs — everything an agent makes for a person to look at, in one place (artifacts-in-the-kit; GF rule #7).
//
//   frijoles-kit artifact new <kind> "<title>" [--supersedes <id>] [--epic <slug>] [--summary "<one sentence>"]
//   frijoles-kit artifact check [<id>…] [--all]      this project's artifacts (--all: the whole hub)
//   frijoles-kit artifact publish <id|path> [--no-render] [--no-push]
//   frijoles-kit artifact put <kind> "<title>" --lineage <key> --from <file|dir>   a generator's build, as a new version
//   frijoles-kit artifact rule                        the line to put in this project's agent doc
//   frijoles-kit artifact kinds                       the ten kinds and what each is for
//
// Where artifacts go is `artifacts.hub` (asked once; GF_ARTIFACTS_HUB overrides): the path to a private artifacts
// repo's clone (each project has its own folder there), or `artifacts` for a folder in this repo. `publish` checks the
// artifact, renders it at phone width and takes a thumbnail with a local Chrome if there is one, marks the versions it
// supersedes, then (hub mode) pulls, commits only its own paths and pushes. Zero deps.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { KIND_NOTES, KINDS, artifactId, localDate, newCard, serializeCard } from './lib/artifact-card.mjs';
import { checkArtifact, checkHubDir, checkProject, formatReport } from './lib/artifact-check.mjs';
import {
  assertHubReady,
  ensurePrivateIgnored,
  projectDir,
  resolveHub,
  ruleLine,
} from './lib/artifact-hub.mjs';
import { findChrome, measureOverflow, screenshot } from './lib/chrome.mjs';
import { needSetting } from './lib/config.mjs';
import { isMain } from './lib/is-main.mjs';
import { projectRoot } from './lib/project-root.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const TEMPLATES = join(HERE, 'artifact-templates');
const USAGE = `usage: artifact new <kind> "<title>" [--supersedes <id>] [--epic <slug>] [--summary "<s>"]
       artifact check [<id>…] [--all]
       artifact publish <id|path> [--no-render] [--no-push]
       artifact put <kind> "<title>" --lineage <key> --from <file|dir> [--entry <file>] [--summary "<s>"] [--epic <slug>] [--tag <t,…>]
       artifact rule | kinds`;

/** Pure — split argv into positionals and --flags (a flag takes the next value unless it is a known boolean). */
export function parseArgs(argv, booleans = ['all', 'no-render', 'no-push', 'help']) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      if (v !== undefined) flags[k] = v;
      else if (booleans.includes(k)) flags[k] = true;
      else flags[k] = argv[++i];
    } else pos.push(a);
  }
  return { pos, flags };
}

/** Pure — fill a template's placeholders. */
export function fillTemplate(text, vars) {
  return text.replace(/\{\{(ID|TITLE|DATE|SUMMARY|PROJECT|KIND)\}\}/g, (_, k) =>
    escapeHtml(String(vars[k.toLowerCase()] ?? ''))
  );
}
function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The git remote as owner/name, or null. */
export function gitRepoSlug(root, run = git) {
  const r = run(root, ['remote', 'get-url', 'origin']);
  const m = /github\.com[:/](.+?)(?:\.git)?$/.exec(r.stdout.trim());
  return m ? m[1] : null;
}

// git exports GIT_DIR (and friends) into hooks, and GIT_DIR overrides -C: from a hook, a publish would commit into the
// wrong repository. Seal them out (the same list as lib/stage-facts.mjs).
const GIT_ENV_TO_CLEAR = ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_PREFIX'];
export function sealedEnv(base = process.env) {
  const env = { ...base };
  for (const k of GIT_ENV_TO_CLEAR) delete env[k];
  return env;
}

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: sealedEnv() });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function hubOrAsk({ root, env, out }) {
  let hub;
  try {
    hub = resolveHub({ root, env });
    if (hub) return assertHubReady(hub);
  } catch (e) {
    out.err(`✗ ${e.message}\n`);
    return false;
  }
  needSetting('artifacts.hub', { blocking: true, root, write: out.err });
  return null; // needSetting exits; tests pass an exit that does not
}

/** `artifact new`. Returns { code, folder? }. */
export function cmdNew({ pos, flags }, { root, env, out, now = new Date(), run = git }) {
  const [kind, ...titleParts] = pos;
  const title = titleParts.join(' ').trim();
  if (!kind || !title) {
    out.err(`${USAGE}\n`);
    return { code: 2 };
  }
  if (!KINDS.includes(kind)) {
    out.err(`unknown kind '${kind}'. The ten: ${KINDS.join(', ')}\n`);
    return { code: 2 };
  }
  const hub = hubOrAsk({ root, env, out });
  if (!hub) return { code: hub === false ? 1 : 7 };
  const dir = projectDir(hub);
  const firstTime = !existsSync(dir);
  mkdirSync(dir, { recursive: true });
  if (ensurePrivateIgnored(hub))
    out.log('added artifacts/_private/ to .gitignore (private artifacts go there)\n');
  const taken = new Set(readdirSync(dir));
  const id = artifactId(localDate(now), title, taken);
  const folder = join(dir, id);
  mkdirSync(folder);
  const date = localDate(now);
  const summary = flags.summary ?? `${title}.`;
  const card = newCard({
    id,
    title,
    kind,
    project: hub.project,
    repo: gitRepoSlug(root, run),
    created: date,
    summary,
    supersedes: flags.supersedes ? [flags.supersedes] : [],
    epic: flags.epic ?? null,
    agent: env.GF_AGENT || 'claude-code',
    model: env.GF_MODEL || null,
  });
  const tpl = readFileSync(join(TEMPLATES, `${kind}.html`), 'utf8');
  writeFileSync(
    join(folder, 'index.html'),
    fillTemplate(tpl, { id, title, date, summary, project: hub.project, kind })
  );
  writeFileSync(join(folder, 'artifact.json'), serializeCard(card));
  out.log(`${relative(hub.mode === 'hub' ? hub.dir : root, folder)}/\n`);
  out.log(
    `  ${kind} template in index.html · card artifact.json (draft). Fill it, then: frijoles-kit artifact publish ${id}\n`
  );
  if (firstTime)
    out.log(
      `\nFirst artifact for this project. Add this to its agent doc (AGENTS.md or CLAUDE.md):\n${ruleLine(hub)}\n`
    );
  return { code: 0, folder, id };
}

/** `artifact check`. */
export function cmdCheck({ pos, flags }, { root, env, out }) {
  const hub = hubOrAsk({ root, env, out });
  if (!hub) return { code: hub === false ? 1 : 7 };
  let report;
  if (flags.all && hub.mode === 'hub') report = checkHubDir(hub.dir);
  else {
    const dir = projectDir(hub);
    const archiveDir = hub.mode === 'hub' ? join(hub.dir, '_archive', hub.project) : join(dir, '_archive');
    report = checkProject(dir, hub.project, { archiveDir }); // _private/ included
    if (pos.length)
      report = {
        count: pos.length,
        results: report.results.filter((r) => pos.some((id) => r.rel.endsWith(`/${id}`))),
      };
  }
  const { text, ok } = formatReport(report);
  out.log(`${text}\n`);
  return { code: ok ? 0 : 1 };
}

/** Pure-ish — find the folder for `<id|path>`. */
export function locate(arg, hub) {
  if (isAbsolute(arg) || arg.includes('/')) {
    const p = resolve(arg);
    return existsSync(join(p, 'artifact.json')) ? p : null;
  }
  for (const base of [projectDir(hub), join(projectDir(hub), '_private')]) {
    const p = join(base, arg);
    if (existsSync(join(p, 'artifact.json'))) return p;
  }
  return null;
}

function readCard(folder) {
  return JSON.parse(readFileSync(join(folder, 'artifact.json'), 'utf8'));
}

/** `artifact publish`. Deps injected for tests: chrome (findChrome result), measure, shot, run (git). */
export function cmdPublish(
  { pos, flags },
  {
    root,
    env,
    out,
    now = new Date(),
    chrome = undefined,
    measure = measureOverflow,
    shot = screenshot,
    run = git,
  }
) {
  const [arg] = pos;
  if (!arg) {
    out.err(`${USAGE}\n`);
    return { code: 2 };
  }
  const hub = hubOrAsk({ root, env, out });
  if (!hub) return { code: hub === false ? 1 : 7 };
  const folder = locate(arg, hub);
  if (!folder) {
    out.err(`no artifact '${arg}' in ${projectDir(hub)}\n`);
    return { code: 2 };
  }
  const id = basename(folder);
  const parent = dirname(folder);
  // 1. check
  const { card, problems } = checkArtifact(folder, { id, project: hub.project });
  for (const p of problems) out.log(`${p.level === 'error' ? '✗' : '!'} ${p.msg}\n`);
  if (!card || problems.some((p) => p.level === 'error')) {
    out.err('not published: fix the errors above\n');
    return { code: 1 };
  }
  const olds = (card.supersedes ?? []).filter((o) => existsSync(join(parent, o, 'artifact.json')));
  const archive =
    hub.mode === 'hub' ? join(hub.dir, '_archive', hub.project) : join(projectDir(hub), '_archive');
  const missing = (card.supersedes ?? []).filter((o) => !olds.includes(o) && !existsSync(join(archive, o)));
  if (missing.length) {
    out.err(
      `✗ supersedes ${missing.map((m) => `'${m}'`).join(', ')}, which isn't here or in _archive/. Not published.\n`
    );
    return { code: 1 };
  }
  // 2. render at phone width + thumbnail, when a browser is there
  const steps = ['card ok'];
  if (!flags['no-render'] && /\.html?$/i.test(card.entry)) {
    const bin = chrome === undefined ? findChrome({ env }) : chrome;
    if (!bin) {
      out.log(
        '! no Chrome or Chromium found (set CHROME_PATH): the 390 px check and the thumbnail were skipped\n'
      );
    } else {
      const m = measure(bin, join(folder, card.entry));
      if (m.ok && m.overflow > 0) {
        out.err(
          `✗ at phone width the page is ${m.width}px wide in a ${m.client}px screen: it scrolls sideways. Not published.\n`
        );
        return { code: 1 };
      }
      if (m.ok) steps.push('390 px ok');
      else out.log(`! the 390 px check could not run: ${m.error}\n`);
      const t = shot(bin, join(folder, card.entry), join(folder, 'thumb.png'));
      if (t.ok) {
        steps.push('thumb');
        if (statSync(join(folder, 'thumb.png')).size > 60 * 1024) out.log('! thumb.png is over 60 KB\n');
      } else out.log(`! no thumbnail: ${t.error}\n`);
    }
  }
  // 3. the card goes current; the versions it replaces go superseded
  const today = localDate(now);
  const updated = { ...card, status: card.status === 'archived' ? 'archived' : 'current', updated: today };
  writeFileSync(join(folder, 'artifact.json'), serializeCard(updated));
  const touched = [folder];
  for (const o of olds) {
    const oc = readCard(join(parent, o));
    if (oc.status !== 'superseded' && oc.status !== 'archived') {
      writeFileSync(
        join(parent, o, 'artifact.json'),
        serializeCard({ ...oc, status: 'superseded', updated: today })
      );
      touched.push(join(parent, o, 'artifact.json'));
    }
  }
  if (olds.length) steps.push(`${olds.length} superseded`);
  // 4. git (hub mode only)
  if (hub.mode !== 'hub') {
    out.log(`✓ ${steps.join(' · ')} · in this repo: commit it with your change\n`);
    return { code: 0, steps };
  }
  if (flags['no-push']) {
    out.log(`✓ ${steps.join(' · ')} · not pushed (--no-push)\n`);
    return { code: 0, steps };
  }
  const result = pushHub({ hub, touched, title: card.title, run, out });
  if (result.code !== 0) return result;
  out.log(`✓ ${steps.join(' · ')} · pushed ${result.sha}\n`);
  return { code: 0, steps, sha: result.sha };
}

/** Pull, commit only `touched` (paths inside the hub), push; retry once on a rejected push. */
export function pushHub({ hub, touched, title, run = git, out }) {
  const rels = touched.map((p) => relative(hub.dir, p));
  const allow = `If your agent's permissions block git here, allow: Bash(git -C ${hub.dir} *)`;
  const fail = (what, r) => {
    out.err(`✗ ${what} failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}\n${allow}\n`);
    return { code: 1 };
  };
  if (run(hub.dir, ['rev-parse', '--git-dir']).status !== 0) {
    out.err(`✗ ${hub.dir} is not a git repository (clone the artifacts repo there, or set artifacts.hub)\n`);
    return { code: 1 };
  }
  const add = run(hub.dir, ['add', '--', ...rels]);
  if (add.status !== 0) return fail('git add', add);
  const commit = run(hub.dir, ['commit', '-m', `${hub.project}: ${title} (artifact publish)`, '--', ...rels]);
  if (commit.status !== 0 && !/nothing to commit|no changes added/i.test(commit.stdout + commit.stderr))
    return fail('git commit', commit);
  for (let attempt = 0; attempt < 2; attempt++) {
    const pull = run(hub.dir, ['pull', '--rebase', '--autostash', '--quiet']);
    if (pull.status !== 0) return fail('git pull --rebase', pull);
    const push = run(hub.dir, ['push', '--quiet']);
    if (push.status === 0) {
      const sha = run(hub.dir, ['rev-parse', '--short', 'HEAD']).stdout.trim();
      return { code: 0, sha };
    }
    if (attempt === 1) return fail('git push', push);
    out.log('! push rejected; pulling and trying once more\n');
  }
  return { code: 1 };
}

/**
 * For generators (D8): publish rendered `files` ({ name: content }) as an artifact of `lineage`. When the current
 * artifact of that lineage has the same content hash, nothing is written (a re-render with no change is a no-op);
 * otherwise a new folder supersedes it and is published. Returns { code, id?, unchanged? }.
 */
export function publishGenerated(
  {
    hub,
    kind,
    title,
    lineage,
    files,
    entry,
    summary = `${title}.`,
    epic = null,
    tags = [],
    private: priv = false,
  },
  { root, env = process.env, out, now = new Date(), run = git, ...deps }
) {
  try {
    assertHubReady(hub);
  } catch (e) {
    out.err(`✗ ${e.message}\n`);
    return { code: 1 };
  }
  // In-repo mode, a private generator (the strategy sheets) writes under the gitignored _private/; a hub is private whole.
  const inPrivate = priv && hub.mode === 'in-repo';
  if (inPrivate) ensurePrivateIgnored(hub);
  const dir = inPrivate ? join(projectDir(hub), '_private') : projectDir(hub);
  mkdirSync(dir, { recursive: true });
  const hash = createHash('sha256');
  // Byte-for-byte the same digest as hashing `${name}\0${content}\0` for strings, so earlier hashes stay valid.
  for (const name of Object.keys(files).sort()) hash.update(`${name}\0`).update(files[name]).update('\0');
  const sha = hash.digest('hex');
  const cards = readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, 'artifact.json')))
    .map((d) => readCard(join(dir, d)))
    .filter((c) => c.lineage === lineage && c.status === 'current');
  const current = cards.sort((a, b) => String(b.id).localeCompare(String(a.id)))[0];
  if (current && current.content_sha256 === sha) return { code: 0, unchanged: true, id: current.id };
  const id = artifactId(localDate(now), title, new Set(readdirSync(dir)));
  const folder = join(dir, id);
  mkdirSync(folder);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  const card = {
    ...newCard({
      id,
      title,
      kind,
      project: hub.project,
      repo: gitRepoSlug(root, run),
      created: localDate(now),
      entry,
      summary,
      supersedes: current ? [current.id] : [],
      epic,
      tags: [...tags, 'generated'],
      agent: env.GF_AGENT || 'frijoles-kit',
      model: null,
    }),
    lineage,
    content_sha256: sha,
  };
  writeFileSync(join(folder, 'artifact.json'), serializeCard(card));
  const r = cmdPublish({ pos: [folder], flags: {} }, { root, env, out, now, run, ...deps });
  // A version that failed its checks never reached git: remove it, so the next run does not stack up -2, -3 folders.
  if (
    r.code !== 0 &&
    !r.sha &&
    run(dir, ['ls-files', '--error-unmatch', '--', join(folder, 'artifact.json')]).status !== 0
  )
    rmSync(folder, { recursive: true, force: true });
  return { ...r, id };
}

const PUT_SKIP = new Set(['node_modules', '.git']); // at any depth
const PUT_SKIP_TOP = new Set(['artifact.json', 'thumb.png', 'thumb.webp']); // the card's own names, top level only

/** Read `from` (a file, or a folder walked recursively) into { relPath: Buffer }. Dotfiles, node_modules and symlinks are skipped. */
export function readFrom(from) {
  const files = {};
  const st = lstatSync(from);
  if (st.isSymbolicLink())
    throw new Error(`--from ${from} is a symlink; point it at the real file or folder`);
  if (st.isFile()) {
    files[basename(from)] = readFileSync(from);
    return files;
  }
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.') || PUT_SKIP.has(name) || (prefix === '' && PUT_SKIP_TOP.has(name))) continue;
      const p = join(dir, name);
      const st = lstatSync(p); // never follow a symlink: it could pull a file from anywhere on disk into the hub
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p, `${prefix}${name}/`);
      else if (st.isFile()) files[`${prefix}${name}`] = readFileSync(p);
    }
  };
  walk(from, '');
  return files;
}

/**
 * `artifact put`: for a project's own generators (a build script, a pipeline). Publishes the built file or folder as
 * the newest version of `--lineage`: a new folder that supersedes the current one, or nothing at all when the content
 * is unchanged. The generator keeps writing where its own readers expect; the hub gets the copy people look at.
 */
export function cmdPut({ pos, flags }, deps) {
  const { root, env, out } = deps;
  const [kind, ...titleParts] = pos;
  const title = titleParts.join(' ').trim();
  const lineage = typeof flags.lineage === 'string' ? flags.lineage.trim() : '';
  if (!kind || !title || !lineage || typeof flags.from !== 'string') {
    out.err(`${USAGE}\n`);
    return { code: 2 };
  }
  if (!KINDS.includes(kind)) {
    out.err(`unknown kind '${kind}'. The ten: ${KINDS.join(', ')}\n`);
    return { code: 2 };
  }
  const from = resolve(root, flags.from);
  if (!existsSync(from)) {
    out.err(`✗ --from ${flags.from}: no such file or folder\n`);
    return { code: 2 };
  }
  let files;
  try {
    files = readFrom(from);
  } catch (e) {
    out.err(`✗ ${e.message}\n`);
    return { code: 2 };
  }
  const entry = flags.entry ?? (statSync(from).isFile() ? basename(from) : 'index.html');
  if (!(entry in files)) {
    out.err(`✗ the entry '${entry}' is not among the files from ${flags.from} (pass --entry)\n`);
    return { code: 2 };
  }
  const hub = hubOrAsk({ root, env, out });
  if (!hub) return { code: hub === false ? 1 : 7 };
  const tags =
    typeof flags.tag === 'string'
      ? flags.tag
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
  const r = publishGenerated(
    {
      hub,
      kind,
      title,
      lineage,
      files,
      entry,
      summary: flags.summary ?? `${title}.`,
      epic: flags.epic ?? null,
      tags,
    },
    deps
  );
  if (r.unchanged) out.log(`unchanged: ${r.id}\n`);
  return r;
}

export function main(argv, deps = {}) {
  const out = deps.out ?? { log: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
  const env = deps.env ?? process.env;
  const root = deps.root ?? projectRoot();
  const [sub, ...rest] = argv;
  const args = parseArgs(rest);
  if (!sub || sub === '--help' || sub === '-h' || args.flags.help) {
    out.log(`${USAGE}\n`);
    return { code: sub ? 0 : 2 };
  }
  if (sub === 'new') return cmdNew(args, { ...deps, root, env, out });
  if (sub === 'check') return cmdCheck(args, { ...deps, root, env, out });
  if (sub === 'publish') return cmdPublish(args, { ...deps, root, env, out });
  if (sub === 'put') return cmdPut(args, { ...deps, root, env, out });
  if (sub === 'kinds') {
    for (const k of KINDS) out.log(`${k.padEnd(10)} ${KIND_NOTES[k]}\n`);
    return { code: 0 };
  }
  if (sub === 'rule') {
    const hub = hubOrAsk({ root, env, out });
    if (!hub) return { code: hub === false ? 1 : 7 };
    out.log(`${ruleLine(hub)}\n`);
    return { code: 0 };
  }
  out.err(`unknown subcommand '${sub}'\n${USAGE}\n`);
  return { code: 2 };
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)).code);
}
