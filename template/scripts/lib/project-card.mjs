// project-card.mjs — one card per project: its names, URLs, repos, contacts and where its env lives (project-card epic).
//
// `project.json` is committed in the repo. Admin URLs and contacts may sit in a gitignored `project.private.json`
// (public repos must put them there); `card publish` merges both into the private artifacts hub as <id>/project.json,
// which Tally already syncs. Env VALUES never appear: only where each env file lives.
//
// Zero deps. Pure, except `gather` (reads the filesystem and git through injected helpers).

import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { findSecrets } from './artifact-check.mjs';

export const SCHEMA = 'gf-project/1';
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const URL_RE = /^https?:\/\/[^\s]+$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const PRIVATE_FILE = 'project.private.json';
export const CARD_FILE = 'project.json';
const PRIVATE_KEYS = ['admin', 'contacts'];

/** Pure — a blank card in the schema's order. */
export function blankCard(id, name) {
  return {
    schema: SCHEMA,
    id,
    name,
    summary: '',
    folder: '',
    tenant: null,
    recipe: null,
    urls: { public: [], admin: [] },
    repos: [],
    contacts: [],
    env: [],
  };
}

/** Pure — the problems of a card, as strings. `publicRepo`: admin URLs and contacts must not be in the committed file. */
export function validate(card, { publicRepo = false, committed = true } = {}) {
  const out = [];
  if (!card || typeof card !== 'object' || Array.isArray(card)) return ['the card is not a JSON object'];
  if (card.schema !== SCHEMA) out.push(`schema must be ${SCHEMA}`);
  if (!ID_RE.test(String(card.id ?? '')))
    out.push('id must be the Tally id: one plain folder name (letters, digits, . _ -)');
  if (!String(card.name ?? '').trim()) out.push('name is missing');
  const list = (v, label) => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      out.push(`${label} must be a list`);
      return [];
    }
    return v;
  };
  const urls = card.urls ?? {};
  for (const kind of ['public', 'admin'])
    for (const [i, u] of list(urls[kind], `urls.${kind}`).entries()) {
      if (!u || !String(u.label ?? '').trim()) out.push(`urls.${kind}[${i}] needs a label`);
      if (!URL_RE.test(String(u?.url ?? ''))) out.push(`urls.${kind}[${i}] needs an http(s) url`);
    }
  for (const [i, r] of list(card.repos, 'repos').entries())
    if (!REPO_RE.test(String(r?.repo ?? ''))) out.push(`repos[${i}].repo must be owner/name`);
  for (const [i, c] of list(card.contacts, 'contacts').entries())
    if (!String(c?.label ?? '').trim() || !String(c?.value ?? '').trim())
      out.push(`contacts[${i}] needs a label and a value`);
  for (const [i, e] of list(card.env, 'env').entries()) {
    if (!String(e?.where ?? '').trim())
      out.push(`env[${i}] needs where (a file or a platform), never a value`);
    if (e && 'value' in e) out.push(`env[${i}] has a value: cards hold where env lives, never values`);
  }
  for (const hit of findSecrets(JSON.stringify(card)))
    out.push(`key-shaped string ${hit.slice(0, 10)}… (cards never hold secrets)`);
  if (publicRepo && committed) {
    if ((urls.admin ?? []).length)
      out.push(`this repo is public: move urls.admin to ${PRIVATE_FILE} (gitignored)`);
    if ((card.contacts ?? []).length)
      out.push(`this repo is public: move contacts to ${PRIVATE_FILE} (gitignored)`);
  }
  return out;
}

/** Pure — the committed card with the private overlay applied (admin URLs and contacts appended, deduplicated). */
export function merge(card, priv) {
  if (!priv) return card;
  const out = structuredClone(card);
  out.urls = { public: [...(card.urls?.public ?? [])], admin: [...(card.urls?.admin ?? [])] };
  const seen = new Set(out.urls.admin.map((u) => u.url));
  for (const u of priv.urls?.admin ?? priv.admin ?? []) if (!seen.has(u.url)) out.urls.admin.push(u);
  const cs = new Set((out.contacts ?? []).map((c) => `${c.label}\0${c.value}`));
  out.contacts = [...(out.contacts ?? [])];
  for (const c of priv.contacts ?? []) if (!cs.has(`${c.label}\0${c.value}`)) out.contacts.push(c);
  return out;
}

/** Pure — split a card for a public repo: what can be committed, and what goes in the private file. */
export function split(card) {
  const pub = structuredClone(card);
  const priv = { urls: { admin: pub.urls?.admin ?? [] }, contacts: pub.contacts ?? [] };
  pub.urls = { ...pub.urls, admin: [] };
  pub.contacts = [];
  return { pub, priv };
}

/** Pure — owner/name from a git remote URL, or null. */
export function repoFromRemote(url) {
  const m = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(String(url ?? '').trim());
  return m ? m[1] : null;
}

/** Pure — Tally's sites.json entry for this folder: matched by `repo` (Tally stores the folder name) or by id. */
export function siteFor(sites, folder, id = '') {
  for (const [k, v] of Object.entries(sites ?? {})) {
    if (k.startsWith('_') || !v || typeof v !== 'object') continue;
    if (v.repo === folder || (id && k === id)) return { id: k, ...v };
  }
  return null;
}

/** Pure — the VM tenant whose TENANTS.md row names this repo (`owner/<repo>`, or a local path ending in `/<folder>`). */
export function tenantFor(tenantsMd, { repo, folder }) {
  for (const line of String(tenantsMd ?? '').split('\n')) {
    if (!line.startsWith('| **')) continue;
    const cells = line.split('|');
    const where = cells[2] ?? '';
    if ((repo && where.includes(`\`${repo}\``)) || (folder && where.includes(`/${folder}\``))) {
      const m = /\*\*([^*]+)\*\*/.exec(cells[1] ?? '');
      return m ? m[1].trim() : null;
    }
  }
  return null;
}

/** Pure — where env lives in this repo, from which files exist (names of files and platforms, never values). */
export function envWhere(has) {
  const out = [];
  if (has('.env.example')) out.push({ where: '.env.example', note: 'the names, committed' });
  if (has('.env.local')) out.push({ where: '.env.local', note: 'this machine (gitignored)' });
  if (has('deploy/oci/web.env.example') || has('deploy/oci'))
    out.push({ where: 'the VM', note: 'deploy/oci: the env file beside the tenant' });
  if (has('wrangler.toml') || has('wrangler.jsonc'))
    out.push({ where: 'Cloudflare', note: 'wrangler secrets' });
  // Vercel only when this checkout is linked to a project (.vercel/project.json): a leftover vercel.json proves nothing.
  if (has('.vercel/project.json')) out.push({ where: 'Vercel', note: 'project env' });
  if (has('.github/workflows'))
    out.push({ where: 'GitHub Actions', note: 'repository secrets and variables' });
  return out;
}

/**
 * A first card from what this machine knows: the git remote, Tally's sites.json and oracle-edge's TENANTS.md (both
 * looked for in sibling folders `tally/` and `oracle-edge/` beside the repo, or at GF_TALLY_SITES / GF_TENANTS_MD). Returns { card, sources }.
 */
export function gather({ root, env = process.env, run, configId = '' }) {
  const folder = basename(root);
  const remote = run(root, ['remote', 'get-url', 'origin']).stdout.trim();
  const repo = repoFromRemote(remote);
  const read = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8') : '');
  const sitesPath = env.GF_TALLY_SITES || join(dirname(root), 'tally', 'sites.json');
  let sites = {};
  try {
    sites = JSON.parse(read(sitesPath) || '{}');
  } catch {
    sites = {};
  }
  const site = siteFor(sites, folder, configId);
  const tenants = read(env.GF_TENANTS_MD || join(dirname(root), 'oracle-edge', 'TENANTS.md'));
  const id = configId || site?.id || folder;
  const card = blankCard(id, site?.name || folder);
  card.folder = folder;
  card.tenant = site?.tenant || tenantFor(tenants, { repo, folder }) || null;
  if (site?.url) card.urls.public.push({ label: 'Site', url: site.url });
  if (repo) card.repos.push({ repo, role: 'app', url: `https://github.com/${repo}` });
  card.env = envWhere((p) => existsSync(join(root, p)));
  const sources = [
    repo ? 'git remote' : null,
    site ? `tally sites.json (${site.id})` : null,
    card.tenant ? 'TENANTS.md' : null,
  ].filter(Boolean);
  return { card, sources };
}

/** Pure — a card as written to disk (stable key order, two-space indent, trailing newline). */
export function serialize(card) {
  const order = [
    'schema',
    'id',
    'name',
    'summary',
    'folder',
    'tenant',
    'recipe',
    'urls',
    'repos',
    'contacts',
    'env',
  ];
  const out = {};
  for (const k of order) if (k in card) out[k] = card[k];
  for (const k of Object.keys(card)) if (!(k in out)) out[k] = card[k];
  return `${JSON.stringify(out, null, 2)}\n`;
}

export { PRIVATE_KEYS };
