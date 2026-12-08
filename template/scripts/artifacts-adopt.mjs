#!/usr/bin/env node
// artifacts-adopt.mjs — bring a repo's scattered artifacts into one place (artifacts-in-the-kit S2.3; GF rule #7).
//
//   frijoles-kit artifacts-adopt <repo> --project <id>                    DRY RUN: prints the plan, touches nothing
//   frijoles-kit artifacts-adopt <repo> --project <id> --apply            copies, writes the cards
//     [--exclude <glob>]… [--only <glob>]… [--bundle <dir>=<entry>]… [--hub <dir>] [--json]
//
// A port of the hub's scripts/adopt.py, proven on 99 artifacts across 11 projects on 2026-12-07. It only COPIES:
// removing the originals and leaving a pointer behind is the adopt PR in the source repo, after a person has read the
// dry run. Filenames with versions (-v2, -v0.3, -final) become one lineage: the newest `current`, the rest `superseded`,
// chained through `supersedes`. A folder with an index.html is one artifact; `--bundle dir=entry` makes any folder one.
// Where it copies to: `--hub`, else this project's `artifacts.hub`. Zero deps.

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

import { serializeCard } from './lib/artifact-card.mjs';
import { assertProjectName, expandHome, resolveHub } from './lib/artifact-hub.mjs';
import { isMain } from './lib/is-main.mjs';
import { sealedEnv } from './artifact.mjs';
import { projectRoot } from './lib/project-root.mjs';

const MB = 1024 * 1024;
// Where artifacts were found in the 2026-12-07 retro. html anywhere in these; md only where marked.
export const HOMES = Object.freeze({
  references: { md: false },
  'Claude outputs': { md: true },
  docs: { md: false },
  campaign: { md: false },
  gtm: { md: false },
  marketing: { md: false },
  reports: { md: true },
  research_notes: { md: true },
  design: { md: false },
  'Roadmap/00-ideas/sketches': { md: false },
  'Roadmap/00-strategy/one-pagers': { md: false },
});
const SKIP_PARTS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  '_site',
  'public',
  '.vercel',
  '.venv',
  'test-results',
  'playwright-report',
  'src',
  'templates',
]);
export const KIND_RULES = Object.freeze([
  // first match wins, on the lowercased path
  ['kickoff', /kickoff/],
  ['deck', /deck|slides|pitch/],
  ['sketch', /sketch/],
  ['one-pager', /one-pager|canvas|persona-poster|value-proposition/],
  ['brand', /brand|lockup|specimen|mark-|logo|cover|og\.html|design-system|diseno/],
  ['creative', /\/ads?\/|ads\.html|_1x1|_9x16|organic|tiles|creative/],
  ['release', /release|qa-|smoke/],
  ['prototype', /prototype|proto\b|maqueta|producto/],
  ['report', /report|research|\breview|audit|retro|\bplan\b/],
  ['mockup', /landing|mock|screen|ui-|polish|proposal|preview/],
]);
const VERSION_RE = /[-_ ]?(?:v\d+(?:\.\d+)*|final|copy|\(\d+\))$/i;
const TEXT_EXT = new Set(['.html', '.htm', '.md', '.js', '.css', '.json', '.svg', '.txt', '.csv']);
const DATA_URI = /data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]+/gi;

function git(repo, args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20_000, env: sealedEnv() });
  return (r.stdout ?? '').trim();
}

/** Pure — adopt.py's slug (no accent folding: ids must match what adopt.py produced). */
export function slug(s) {
  const t = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  return t.slice(0, 60).replace(/^-+|-+$/g, '') || 'untitled';
}

/** Pure — fnmatch-style glob (`*` crosses `/`, as Python's does). */
export function globMatch(path, glob) {
  const rx = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${rx}$`, 's').test(path);
}

/** Pure — the order of versions inside a lineage. */
export function versionKey(stem) {
  const m = /v(\d+(?:\.\d+)*)$/i.exec(stem);
  if (m) return m[1].split('.').map(Number);
  if (/final$/i.test(stem)) return [999];
  return [0];
}
function cmpVersion(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

/** Pure — the kind a path most likely is. */
export function guessKind(relPath) {
  const p = `/${relPath.toLowerCase()}`;
  const hit = KIND_RULES.find(([, rx]) => rx.test(p));
  return hit ? hit[0] : p.endsWith('.md') ? 'report' : 'mockup';
}

function localDay(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function created(repo, rel, run = git) {
  const d = run(repo, ['log', '--diff-filter=A', '--follow', '--format=%cs', '--', rel])
    .split('\n')
    .filter(Boolean);
  if (d.length) return [d[d.length - 1], 'git'];
  return [localDay(statSync(join(repo, rel)).mtimeMs), 'mtime'];
}

function textBytes(p, n) {
  if (n <= 256 * 1024) return n;
  let inline = 0;
  for (const m of readFileSync(p, 'latin1').matchAll(DATA_URI)) inline += m[0].length;
  return n - inline;
}
/** [total, text] bytes of a file or folder; node_modules is never counted (it is not copied). */
export function sizes(p) {
  const st = statSync(p);
  if (st.isFile()) return [st.size, TEXT_EXT.has(extname(p).toLowerCase()) ? textBytes(p, st.size) : 0];
  let tot = 0;
  let txt = 0;
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const q = join(d, name);
      const s = statSync(q);
      if (s.isDirectory()) {
        if (name !== 'node_modules') walk(q);
      } else {
        tot += s.size;
        if (TEXT_EXT.has(extname(name).toLowerCase())) txt += textBytes(q, s.size);
      }
    }
  };
  walk(p);
  return [tot, txt];
}

/** Every candidate file under the known homes, plus loose html at the repo root. */
export function find(repo) {
  const found = new Set();
  for (const [home, opt] of Object.entries(HOMES)) {
    const base = join(repo, home);
    if (!existsSync(base) || !statSync(base).isDirectory()) continue;
    const walk = (d) => {
      for (const name of readdirSync(d)) {
        const q = join(d, name);
        const s = statSync(q);
        if (s.isDirectory()) {
          if (!SKIP_PARTS.has(name) && !name.startsWith('.')) walk(q);
          continue;
        }
        const ext = extname(name).toLowerCase();
        if (
          ext === '.html' ||
          ext === '.htm' ||
          (ext === '.md' && opt.md && name.toLowerCase() !== 'readme.md')
        )
          found.add(relative(repo, q));
      }
    };
    walk(base);
  }
  for (const name of readdirSync(repo)) {
    const q = join(repo, name);
    if (/\.html?$/i.test(name) && statSync(q).isFile() && name.toLowerCase() !== 'index.html')
      found.add(name);
  }
  return [...found].sort();
}

/** The plan: one item per artifact, with its id, kind, status and lineage. `taken` = ids already in the target. */
export function plan(repo, { bundles = {}, taken = new Set(), run = git } = {}) {
  const b = Object.fromEntries(Object.entries(bundles).map(([k, v]) => [k.replace(/\/+$/, ''), v]));
  let found = find(repo);
  for (const [d, entry] of Object.entries(b))
    found = [...found.filter((f) => !f.startsWith(`${d}/`)), `${d}/${entry}`];
  const items = [];
  for (const rel of found) {
    let name = basename(rel);
    const bdir = Object.keys(b).find((d) => rel === `${d}/${b[d]}`);
    let unit;
    if (bdir) {
      unit = bdir;
      name = b[bdir];
    } else
      unit =
        name.toLowerCase() === 'index.html' && !(dirname(rel) in HOMES) && dirname(rel) !== '.'
          ? dirname(rel)
          : rel;
    let stem = unit === rel ? basename(unit, extname(unit)) : basename(unit);
    if (['index', 'src', 'page'].includes(stem.toLowerCase())) {
      const t = readFileSync(join(repo, rel), 'utf8').slice(0, 20000);
      const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(t);
      if (m) stem = m[1].trim().split(/\s[—|·-]\s/)[0];
    }
    const base = stem.replace(VERSION_RE, '');
    const [day, from] = created(repo, rel, run);
    const [bytes, text] = sizes(join(repo, unit));
    items.push({
      source: unit,
      entry_file: name,
      stem,
      lineageKey: `${dirname(unit)}\0${base.toLowerCase()}`,
      base,
      kind: guessKind(rel),
      created: day,
      date_from: from,
      bytes,
      text,
    });
  }
  const folders = new Set(
    items.filter((it) => statSync(join(repo, it.source)).isDirectory()).map((it) => it.source)
  );
  const seen = new Set();
  const uniq = [];
  for (const it of items) {
    if (seen.has(it.source)) continue;
    if ([...folders].some((f) => it.source !== f && it.source.startsWith(`${f}/`))) continue;
    seen.add(it.source);
    uniq.push(it);
  }
  const groups = new Map();
  for (const it of uniq) groups.set(it.lineageKey, [...(groups.get(it.lineageKey) ?? []), it]);
  const ids = new Set(taken);
  for (const its of groups.values()) {
    its.sort(
      (x, y) => cmpVersion(versionKey(x.stem), versionKey(y.stem)) || x.created.localeCompare(y.created)
    );
    let prev = null;
    its.forEach((it, i) => {
      const vm = its.length > 1 ? /(v\d+(?:\.\d+)*|final)$/i.exec(it.stem) : null;
      let id = `${it.created}-${slug(it.base)}${vm ? `-${slug(vm[1])}` : ''}`;
      for (let n = 2; ids.has(id); n++) id = `${it.created}-${slug(it.base)}-${n}`;
      ids.add(id);
      Object.assign(it, {
        id,
        status: i === its.length - 1 ? 'current' : 'superseded',
        supersedes: prev ? [prev] : [],
        title: it.stem
          .replace(/[-_]+/g, ' ')
          .trim()
          .replace(/^./, (c) => c.toUpperCase()),
        skip:
          it.bytes > 17 * MB
            ? `${Math.round(it.bytes / MB)} MB, over budget: link it from the media bucket`
            : it.text > 2 * MB
              ? `${(it.text / MB).toFixed(1)} MB of text, over the 2 MB budget`
              : null,
      });
      prev = id;
    });
  }
  return uniq;
}

function unescapeHtml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Copy every non-skipped item into `target` and write its card. */
export function apply(repo, project, target, items, run = git) {
  const m = /github\.com[:/](.+?)(?:\.git)?$/.exec(run(repo, ['remote', 'get-url', 'origin']));
  const repoSlug = m ? m[1] : null;
  for (const it of items) {
    if (it.skip) continue;
    const dst = join(target, it.id);
    const src = join(repo, it.source);
    if (statSync(src).isDirectory()) {
      cpSync(src, dst, {
        recursive: true,
        filter: (p) => !/(^|\/)(node_modules|\.DS_Store|\.env[^/]*)$/.test(p),
      });
    } else {
      mkdirSync(dst, { recursive: true });
      copyFileSync(src, join(dst, it.entry_file));
    }
    let title = it.title;
    let summary = null;
    try {
      const t = readFileSync(join(dst, it.entry_file), 'utf8').slice(0, 60000);
      const tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(t) || /^#\s+(.+)$/m.exec(t);
      if (tm) title = unescapeHtml(tm[1]).replace(/\s+/g, ' ').trim().slice(0, 120) || title;
      const d = /<meta\s+name="description"\s+content="([^"]+)"/i.exec(t);
      if (d) summary = `${d[1].trim().replace(/\.+$/, '')}.`;
    } catch {
      /* no readable entry: keep the filename's title */
    }
    if (it.kind === 'kickoff' && !title.toLowerCase().startsWith('kickoff')) title = `Kickoff: ${title}`;
    const card = {
      schema: 'gf-artifact/1',
      id: it.id,
      title,
      kind: it.kind,
      status: it.status,
      project,
      repo: repoSlug,
      related: [],
      created: it.created,
      updated: it.created,
      author: { agent: 'adopt', model: null },
      entry: it.entry_file,
      summary: `${summary ?? `${title}.`} (Adopted from ${basename(resolve(repo))}/${it.source}.)`,
      supersedes: it.supersedes,
      epic: null,
      tags: ['adopted'],
      adopted_from: it.source,
    };
    writeFileSync(join(dst, 'artifact.json'), serializeCard(card));
  }
}

export function parseArgs(argv) {
  const a = {
    repo: null,
    project: null,
    apply: false,
    json: false,
    exclude: [],
    only: [],
    bundle: [],
    hub: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--apply') a.apply = true;
    else if (k === '--json') a.json = true;
    else if (['--project', '--hub'].includes(k)) a[k.slice(2)] = argv[++i];
    else if (['--exclude', '--only', '--bundle'].includes(k)) a[k.slice(2)].push(argv[++i]);
    else if (!k.startsWith('--') && a.repo === null) a.repo = k;
    else return { error: `unknown argument ${k}` };
  }
  return a;
}

export function main(
  argv,
  {
    out = (s) => process.stdout.write(s),
    err = (s) => process.stderr.write(s),
    env = process.env,
    root,
    run = git,
  } = {}
) {
  const a = parseArgs(argv);
  if (a.error || !a.repo || !a.project) {
    err(
      `${a.error ? `${a.error}\n` : ''}usage: artifacts-adopt <repo> --project <id> [--apply] [--exclude <glob>]… [--only <glob>]… [--bundle <dir>=<entry>]… [--hub <dir>] [--json]\n`
    );
    return 2;
  }
  const repo = resolve(expandHome(a.repo));
  const hub = a.hub
    ? { mode: 'hub', dir: resolve(expandHome(a.hub)) }
    : resolveHub({ root: root ?? projectRoot(), env });
  if (!hub) {
    err(
      'artifacts-adopt: no hub. Pass --hub <dir> or set artifacts.hub (frijoles-kit config set artifacts.hub <path>)\n'
    );
    return 7;
  }
  try {
    if (hub.mode === 'hub') assertProjectName(a.project);
  } catch (e) {
    err(`artifacts-adopt: ${e.message}\n`);
    return 2;
  }
  const target = hub.mode === 'hub' ? join(hub.dir, a.project) : hub.dir;
  const taken = new Set(existsSync(target) ? readdirSync(target) : []);
  const bundles = Object.fromEntries(a.bundle.map((x) => x.split('=', 2)));
  const items = plan(repo, { bundles, taken, run }).filter(
    (i) =>
      !a.exclude.some((g) => globMatch(i.source, g)) &&
      (!a.only.length || a.only.some((g) => globMatch(i.source, g)))
  );
  if (a.json) {
    out(`${JSON.stringify(items, null, 1)}\n`);
    return 0;
  }
  const take = items.filter((i) => !i.skip);
  out(
    `${a.apply ? 'APPLY' : 'DRY RUN'} · ${repo} → ${a.project}/ · ${take.length} to copy, ${items.length - take.length} skipped\n\n`
  );
  for (const it of items) {
    const flag = it.skip ? 'SKIP ' : it.status === 'current' ? '     ' : '  ↳  ';
    out(
      `${flag}${it.id.padEnd(58)} ${it.kind.padEnd(10)} ${it.status.padEnd(10)} ${String(Math.round(it.bytes / 1024)).padStart(7)} KB  ← ${it.source}` +
        `${it.skip ? `  [${it.skip}]` : ''}${it.date_from === 'mtime' ? ' (date from mtime)' : ''}\n`
    );
  }
  if (a.apply) {
    mkdirSync(target, { recursive: true });
    apply(repo, a.project, target, items, run);
    out(
      `\ncopied. Now: frijoles-kit artifact check, review titles and kinds, publish; then remove the originals in the source repo's own PR.\n`
    );
  } else out('\nNothing was written. Re-run with --apply after review.\n');
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
