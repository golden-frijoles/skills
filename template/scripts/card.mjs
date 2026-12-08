#!/usr/bin/env node
// card.mjs — the project card (project-card epic): one project.json per repo, read by Tally from the artifacts hub.
//
//   frijoles-kit card init [--force]   write project.json from the git remote, Tally's sites.json and TENANTS.md
//   frijoles-kit card check            validate project.json (+ project.private.json); public repos keep admin URLs
//                                      and contacts in the gitignored private file
//   frijoles-kit card publish [--no-push]   merge both and write <id>/project.json in the artifacts hub, push that path
//
// Zero deps.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { pushHub, sealedEnv } from './artifact.mjs';
import { assertHubReady, resolveHub } from './lib/artifact-hub.mjs';
import { getKey } from './lib/config.mjs';
import { isMain } from './lib/is-main.mjs';
import { CARD_FILE, PRIVATE_FILE, gather, merge, serialize, split, validate } from './lib/project-card.mjs';
import { projectRoot } from './lib/project-root.mjs';

const USAGE = `usage: card init [--force] | card check | card publish [--no-push]`;

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: sealedEnv() });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** Is the GitHub repo public? true | false | null (could not tell: no gh, no network, no remote). */
export function repoIsPublic(repo, { spawn = spawnSync } = {}) {
  if (!repo) return null;
  const r = spawn('gh', ['repo', 'view', repo, '--json', 'visibility', '-q', '.visibility'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  if (r.status !== 0) return null;
  const v = String(r.stdout ?? '')
    .trim()
    .toUpperCase();
  return v === 'PUBLIC' ? true : v ? false : null;
}

function readJson(p) {
  return JSON.parse(readFileSync(p, 'utf8'));
}

function ensureIgnored(root) {
  const gi = join(root, '.gitignore');
  const text = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  if (text.split('\n').some((l) => l.trim() === PRIVATE_FILE || l.trim() === `/${PRIVATE_FILE}`))
    return false;
  appendFileSync(
    gi,
    `${text && !text.endsWith('\n') ? '\n' : ''}# the project card's private half (admin URLs, contacts)\n${PRIVATE_FILE}\n`
  );
  return true;
}

function load(root) {
  const p = join(root, CARD_FILE);
  if (!existsSync(p)) return { error: `no ${CARD_FILE} here: run \`frijoles-kit card init\`` };
  let card;
  let priv = null;
  try {
    card = readJson(p);
  } catch (e) {
    return { error: `${CARD_FILE} is not valid JSON (${e.message})` };
  }
  const pp = join(root, PRIVATE_FILE);
  if (existsSync(pp)) {
    try {
      priv = readJson(pp);
    } catch (e) {
      return { error: `${PRIVATE_FILE} is not valid JSON (${e.message})` };
    }
  }
  return { card, priv };
}

export function cmdInit({ flags }, { root, env, out, run = git, isPublic = repoIsPublic }) {
  const p = join(root, CARD_FILE);
  if (existsSync(p) && !flags.force) {
    out.err(`${CARD_FILE} exists; edit it, or run with --force to start again\n`);
    return { code: 1 };
  }
  const { card, sources } = gather({ root, env, run, configId: getKey('artifacts.project', { root }) || '' });
  const pub = isPublic(card.repos[0]?.repo);
  const { pub: committed, priv } = split(card);
  writeFileSync(p, serialize(committed));
  const lines = [`wrote ${CARD_FILE} (${card.id}) from ${sources.join(', ') || 'the folder name only'}`];
  if (!existsSync(join(root, PRIVATE_FILE))) {
    writeFileSync(join(root, PRIVATE_FILE), serialize({ urls: priv.urls, contacts: priv.contacts }));
    if (ensureIgnored(root)) lines.push(`added ${PRIVATE_FILE} to .gitignore`);
    lines.push(
      `wrote ${PRIVATE_FILE}: put admin URLs and contacts there (it stays on this machine; publish sends it to the private hub)`
    );
  }
  if (pub === null)
    lines.push(
      '! could not tell whether the GitHub repo is public (gh); keep admin URLs and contacts in the private file'
    );
  lines.push(
    'Fill in summary, admin URLs and contacts, then: frijoles-kit card check && frijoles-kit card publish'
  );
  out.log(`${lines.join('\n')}\n`);
  return { code: 0, card };
}

export function cmdCheck(_args, { root, out, isPublic = repoIsPublic }) {
  const l = load(root);
  if (l.error) {
    out.err(`✗ ${l.error}\n`);
    return { code: 1 };
  }
  const pub = isPublic(l.card.repos?.[0]?.repo);
  // The committed file on its own (public repos: no admin URLs or contacts), then the merged card as the hub gets it.
  const problems = [
    ...new Set([
      // Unknown visibility (no gh, offline) counts as public: admin URLs and contacts stay out of the committed file.
      ...validate(l.card, { publicRepo: pub !== false, committed: true }),
      ...(l.priv ? validate(merge(l.card, l.priv), { committed: false }) : []),
    ]),
  ];
  for (const p of problems) out.log(`✗ ${p}\n`);
  if (pub === null)
    out.log(
      '! could not tell whether the GitHub repo is public (gh): admin URLs and contacts belong in the private file either way\n'
    );
  if (problems.length) return { code: 1 };
  out.log(`ok · ${l.card.id}\n`);
  return { code: 0 };
}

export function cmdPublish({ flags }, deps) {
  const { root, env, out, run = git } = deps;
  if (cmdCheck({}, { ...deps, out: { log: () => {}, err: () => {} } }).code !== 0) return cmdCheck({}, deps);
  const { card, priv } = load(root);
  const full = merge(card, priv);
  let hub;
  try {
    hub = resolveHub({ root, env });
    if (!hub) {
      out.err('✗ no artifacts hub: frijoles-kit config set artifacts.hub <path to the hub clone>\n');
      return { code: 1 };
    }
    assertHubReady(hub);
  } catch (e) {
    out.err(`✗ ${e.message}\n`);
    return { code: 1 };
  }
  if (hub.mode !== 'hub') {
    out.err(
      '✗ cards are published to a shared hub (an absolute artifacts.hub), not to an in-repo artifacts folder\n'
    );
    return { code: 1 };
  }
  // The card's id is the hub folder: the same Tally id the project's artifacts use.
  const dir = join(hub.dir, full.id);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, CARD_FILE);
  const text = serialize(full);
  // Unchanged means the hub's REMOTE already has this card, not just the working tree: a card written with --no-push,
  // or committed by a push that failed, is pushed by the next run.
  const upstream = run(hub.dir, ['show', `@{upstream}:${full.id}/${CARD_FILE}`]);
  if (
    upstream.status === 0 &&
    upstream.stdout === text &&
    existsSync(path) &&
    readFileSync(path, 'utf8') === text
  ) {
    out.log(`unchanged: ${full.id}/${CARD_FILE}\n`);
    return { code: 0, unchanged: true };
  }
  writeFileSync(path, text);
  if (flags['no-push']) {
    out.log(`✓ ${full.id}/${CARD_FILE} written · not pushed (--no-push)\n`);
    return { code: 0 };
  }
  const r = pushHub({ hub, touched: [path], title: 'project card', run, out });
  if (r.code !== 0) return r;
  out.log(`✓ ${full.id}/${CARD_FILE} · pushed ${r.sha}\n`);
  return { code: 0, sha: r.sha };
}

export function main(argv, deps = {}) {
  const out = deps.out ?? { log: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
  const env = deps.env ?? process.env;
  const root = deps.root ?? projectRoot();
  const [sub, ...rest] = argv;
  const flags = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => [a.slice(2), true]));
  const args = { flags };
  if (sub === 'init') return cmdInit(args, { ...deps, root, env, out });
  if (sub === 'check') return cmdCheck(args, { ...deps, root, env, out });
  if (sub === 'publish') return cmdPublish(args, { ...deps, root, env, out });
  out[sub ? 'err' : 'log'](`${USAGE}\n`);
  return { code: sub && sub !== '--help' ? 2 : 0 };
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)).code);
