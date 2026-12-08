// artifact-card.mjs — the ONE definition of an artifact card, `gf-artifact/1` (artifacts-in-the-kit D4).
//
// The card is `artifact.json` beside the artifact's entry file. Every command (new, check, publish, adopt), the
// kit's generators and Tally's Library read the same fields, so they are defined here once.
//
// Zero deps, pure.

export const SCHEMA = 'gf-artifact/1';
export const KINDS = Object.freeze([
  'report',
  'prototype',
  'mockup',
  'deck',
  'one-pager',
  'sketch',
  'creative',
  'brand',
  'release',
  'kickoff',
]);
export const STATUSES = Object.freeze(['draft', 'current', 'superseded', 'archived']);
export const REQUIRED = Object.freeze([
  'schema',
  'id',
  'title',
  'kind',
  'status',
  'project',
  'created',
  'entry',
  'summary',
  'supersedes',
]);
export const ID_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** What each kind is for, as the hub's README says it. */
export const KIND_NOTES = Object.freeze({
  report: 'retros, audits, research, reviews',
  prototype: 'a clickable mock with real-shaped data',
  mockup: 'static screens or landing variants for a decision',
  deck: 'pitch, launch, investor',
  'one-pager': 'canvas, persona poster, value-prop sheet',
  sketch: 'grey "what this epic could look like"',
  creative: 'ads, social tiles, OG images',
  brand: 'marks, lockups, specimens, design-system playgrounds',
  release: 'dated QA, release or smoke evidence',
  kickoff: 'a brief that hands work to another agent',
});

/** Pure — a url-safe slug: lowercase, accents folded, ≤ 60 characters, never empty. */
export function slugify(text) {
  const s = String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return s || 'untitled';
}

/** Pure — today's date as YYYY-MM-DD in local time (an artifact is dated by the maker's day, not UTC's). */
export function localDate(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Pure — a free id for `<date>-<slug(title)>`, suffixing -2, -3… past the ones in `taken`. */
export function artifactId(date, title, taken = new Set()) {
  const base = `${date}-${slugify(title)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Pure — a new draft card. */
export function newCard({
  id,
  title,
  kind,
  project,
  repo = null,
  created,
  entry = 'index.html',
  summary,
  supersedes = [],
  epic = null,
  tags = [],
  agent = 'claude-code',
  model = null,
}) {
  return {
    schema: SCHEMA,
    id,
    title,
    kind,
    status: 'draft',
    project,
    repo,
    related: [],
    created,
    updated: created,
    author: { agent, model },
    entry,
    summary: summary ?? `${title}.`,
    supersedes,
    epic,
    tags,
  };
}

/** Pure — the card's own problems (not the folder's), as [{ level: 'error'|'warn', msg }]. */
export function validateCard(card, { folder, project } = {}) {
  const out = [];
  const err = (msg) => out.push({ level: 'error', msg });
  if (!card || typeof card !== 'object' || Array.isArray(card))
    return [{ level: 'error', msg: 'artifact.json is not an object' }];
  for (const k of REQUIRED) if (!(k in card)) err(`card is missing '${k}'`);
  if (card.schema !== SCHEMA) err(`schema must be '${SCHEMA}'`);
  if (folder !== undefined && card.id !== folder) err(`id '${card.id}' must equal the folder name`);
  if (folder !== undefined && !ID_RE.test(folder)) err('folder must be YYYY-MM-DD-lowercase-slug');
  if (project !== undefined && card.project !== project)
    err(`project '${card.project}' must equal its folder '${project}'`);
  if (!KINDS.includes(card.kind)) err(`kind '${card.kind}' is not one of ${[...KINDS].sort().join(', ')}`);
  if (!STATUSES.includes(card.status))
    err(`status '${card.status}' is not one of ${[...STATUSES].sort().join(', ')}`);
  if (!DATE_RE.test(String(card.created ?? ''))) err('created must be YYYY-MM-DD');
  if ('supersedes' in card && !Array.isArray(card.supersedes)) err('supersedes must be a list');
  else if (Array.isArray(card.supersedes))
    for (const o of card.supersedes)
      if (typeof o !== 'string' || !ID_RE.test(o))
        err(`supersedes '${o}' is not an artifact id (YYYY-MM-DD-slug, never a path)`);
  const tags = Array.isArray(card.tags) ? card.tags : [];
  if (folder && /-v\d+$|-final$/.test(folder) && !tags.includes('adopted')) {
    out.push({
      level: 'warn',
      msg: 'version in the name; make a new folder that supersedes the old one instead',
    });
  }
  return out;
}

/** Pure — the card text as written to disk (2-space JSON, trailing newline, like the hub's). */
export function serializeCard(card) {
  return `${JSON.stringify(card, null, 2)}\n`;
}
