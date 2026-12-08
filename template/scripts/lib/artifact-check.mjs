// artifact-check.mjs — every rule an artifact must pass before it is published (artifacts-in-the-kit D5).
//
// A port of the hub's scripts/check.py (verdict-identical on the hub as of 2026-12-08, 99 artifacts): the card, the entry, the phone viewport, the budgets
// (≤ 2 MB of text, ≤ 15 MB of media, warned at 5; images inlined as base64 data: URIs count as media), key-shaped
// strings, env files, node_modules, loose files and the supersede lineage. Two deliberate differences from check.py
// (D5): a project folder's README.md is not a loose file, and `_private/` is checked as a folder of artifacts (check.py
// reads it as one artifact missing its card). The kit is the source of truth; the hub's check.py becomes a pointer.
//
// Zero deps. Reads the filesystem; everything else is pure.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

import { validateCard } from './artifact-card.mjs';

const MB = 1024 * 1024;
export const BUDGETS = Object.freeze({ text: 2 * MB, media: 15 * MB, mediaWarn: 5 * MB, thumb: 60 * 1024 });
export const TEXT_EXT = new Set(['.html', '.htm', '.md', '.js', '.css', '.json', '.svg', '.txt', '.csv']);
const DATA_URI = /data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]+/gi;
const INLINE_SCAN_MIN = 256 * 1024;

export const SECRET_PATTERNS = Object.freeze([
  /sk_(?:live|test)_[0-9A-Za-z]{16,}/g,
  /rk_live_[0-9A-Za-z]{16,}/g,
  /gh[pousr]_[0-9A-Za-z]{30,}/g,
  /github_pat_[0-9A-Za-z_]{40,}/g,
  /xox[abpr]-[0-9A-Za-z-]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /AIza[0-9A-Za-z_-]{35}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /eyJ[0-9A-Za-z_-]{10,}\.eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/g,
  /sb_secret_[0-9A-Za-z_-]{20,}/g,
  /\b\d{8,10}:AA[0-9A-Za-z_-]{30,}\b/g, // Telegram bot token
]);
const PLACEHOLDER = /demo|example|fake|placeholder|xxxx/i;
const SKIP_TOP = new Set(['.git', 'scripts', '_archive']);

/** Pure — key-shaped strings in a text that are not obvious placeholders. */
export function findSecrets(text) {
  const hits = [];
  for (const rx of SECRET_PATTERNS) {
    for (const m of text.matchAll(new RegExp(rx.source, rx.flags)))
      if (!PLACEHOLDER.test(m[0])) hits.push(m[0]);
  }
  return hits;
}

/** Pure — bytes of base64 data: URIs inside a text. */
export function inlineBytes(text) {
  let n = 0;
  for (const m of text.matchAll(DATA_URI)) n += m[0].length;
  return n;
}

function walk(dir, visit, { skipNodeModules = false } = {}) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (skipNodeModules && name === 'node_modules') continue;
      walk(p, visit, { skipNodeModules });
    } else visit(p, st.size, name);
  }
}

/** { text, media } bytes of a folder; base64 images inside large text files count as media. */
export function splitSize(folder) {
  let text = 0;
  let media = 0;
  walk(folder, (p, size) => {
    if (TEXT_EXT.has(extname(p).toLowerCase())) {
      const inline = size > INLINE_SCAN_MIN ? inlineBytes(readFileSync(p, 'latin1')) : 0;
      text += size - inline;
      media += inline;
    } else media += size;
  });
  return { text, media };
}

/** Problems inside one artifact folder (not its lineage), as [{ level, msg }]. Returns { card, problems }. */
export function checkArtifact(folder, { id, project }) {
  const problems = [];
  const err = (msg) => problems.push({ level: 'error', msg });
  const warn = (msg) => problems.push({ level: 'warn', msg });
  const cardPath = join(folder, 'artifact.json');
  if (!existsSync(cardPath))
    return { card: null, problems: [{ level: 'error', msg: 'missing artifact.json' }] };
  let card;
  try {
    card = JSON.parse(readFileSync(cardPath, 'utf8'));
  } catch (e) {
    return {
      card: null,
      problems: [{ level: 'error', msg: `artifact.json is not valid JSON (${e.message})` }],
    };
  }
  problems.push(...validateCard(card, { folder: id, project }));
  const entry = join(folder, String(card.entry ?? ''));
  if (!card.entry || !existsSync(entry) || !statSync(entry).isFile())
    err(`entry '${card.entry}' does not exist`);
  else if (/\.html?$/i.test(entry)) {
    const head = readFileSync(entry, 'utf8').slice(0, 20000).toLowerCase();
    if (!head.includes('name="viewport"') && !head.includes('name=viewport'))
      warn("no viewport meta: it won't read well on the phone");
  }
  const { text, media } = splitSize(folder);
  if (text > BUDGETS.text) err(`${(text / MB).toFixed(1)} MB of text: html, css, js, md, json (budget 2 MB)`);
  if (media > BUDGETS.media)
    err(`${(media / MB).toFixed(1)} MB of media (budget 15 MB; link big media from the bucket)`);
  else if (media > BUDGETS.mediaWarn) warn(`${(media / MB).toFixed(1)} MB of media (warns at 5 MB)`);
  for (const t of ['thumb.png', 'thumb.webp']) {
    const p = join(folder, t);
    if (existsSync(p) && statSync(p).size > BUDGETS.thumb) warn(`${t} over 60 KB`);
  }
  scanFiles(folder, err);
  return { card, problems };
}

function scanFiles(folder, err) {
  const visit = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) {
        if (name === 'node_modules') {
          err('contains node_modules (no build steps in artifacts)');
          continue;
        }
        visit(p);
        continue;
      }
      const rel = relative(folder, p);
      if (name.startsWith('.env') || name.endsWith('.env')) {
        err(`env file ${rel}`);
        continue;
      }
      if (!TEXT_EXT.has(extname(name).toLowerCase()) || st.size > 5 * MB) continue;
      for (const hit of findSecrets(readFileSync(p, 'utf8'))) {
        err(`key-shaped string in ${rel}: ${hit.slice(0, 10)}… (use a fake placeholder)`);
      }
    }
  };
  visit(folder);
}

/**
 * Check one project's artifacts folder. `archiveDir` is where superseded lineages may point (hub: `_archive/<project>`).
 * Returns { count, results: [{ rel, level, msg }] } in the order check.py prints (per artifact, then lineage).
 */
export function checkProject(dir, project, { archiveDir = null, label = project } = {}) {
  const results = [];
  const add = (rel, { level, msg }) => results.push({ rel, level, msg });
  const cards = {};
  let count = 0;
  if (!existsSync(dir)) return { count, results };
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    const rel = `${label}/${name}`;
    if (!statSync(p).isDirectory()) {
      // README.md, and project.json: the project's card (project-card epic), published by `frijoles-kit card publish`.
      if (name !== 'README.md' && name !== 'project.json')
        add(rel, { level: 'error', msg: 'loose file; every artifact is a folder' });
      continue;
    }
    if (name === '_private') {
      // Private artifacts get every check too, secret scan included (hub or in-repo); lineage stays per folder.
      const priv = checkProject(p, project, { archiveDir, label: `${label}/_private` });
      count += priv.count;
      results.push(...priv.results);
      continue;
    }
    if (name.startsWith('_')) continue; // _archive
    const { card, problems } = checkArtifact(p, { id: name, project });
    count++;
    for (const pr of problems) add(rel, pr);
    if (card) cards[name] = card;
  }
  for (const [id, card] of Object.entries(cards)) {
    for (const old of Array.isArray(card.supersedes) ? card.supersedes : []) {
      if (!(old in cards) && !(archiveDir && existsSync(join(archiveDir, old)))) {
        add(`${label}/${id}`, {
          level: 'error',
          msg: `supersedes '${old}', which isn't in ${label}/ or _archive/`,
        });
      } else if (cards[old]?.status === 'current') {
        add(`${label}/${old}`, {
          level: 'error',
          msg: `still 'current' but ${id} supersedes it; set it to 'superseded'`,
        });
      }
    }
  }
  return { count, results };
}

/** Every project folder of a hub (what `check.py` with no arguments checks), or only `only`. */
export function checkHubDir(hubDir, { only = [] } = {}) {
  const projects = readdirSync(hubDir)
    .filter((d) => !d.startsWith('.') && !SKIP_TOP.has(d) && statSync(join(hubDir, d)).isDirectory())
    .sort();
  let count = 0;
  const results = [];
  for (const project of projects) {
    if (only.length && !only.includes(project)) continue;
    const r = checkProject(join(hubDir, project), project, { archiveDir: join(hubDir, '_archive', project) });
    count += r.count;
    results.push(...r.results);
  }
  return { count, results };
}

/** Pure — the report check.py prints: warnings, then errors, then the verdict line. Returns { text, ok }. */
export function formatReport({ count, results }) {
  const warns = results.filter((r) => r.level === 'warn');
  const errs = results.filter((r) => r.level === 'error');
  const lines = [...warns.map((r) => `! ${r.rel}: ${r.msg}`), ...errs.map((r) => `✗ ${r.rel}: ${r.msg}`)];
  if (errs.length) lines.push('', `${errs.length} error(s) in ${count} artifact(s)`);
  else lines.push(`ok · ${count} artifact(s)${warns.length ? ` · ${warns.length} warning(s)` : ''}`);
  return { text: lines.join('\n'), ok: errs.length === 0 };
}
