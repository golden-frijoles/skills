#!/usr/bin/env node
// add.mjs — order from the menu (menu-and-recipes epic): `frijoles-kit add <module…>` or `add --recipe <name>`.
//
//   frijoles-kit add decisions retros       write those modules (and what they need), record the order
//   frijoles-kit add --recipe weekend        the base (card, agent-doc, artifacts) + the recipe's modules
//   frijoles-kit add plan-epics              on a plan-lite repo: the Roadmap skeleton + one raw seed per slice
//
// A module writes only files that don't exist, runs an existing kit command (card init, init, artifact rule), or names
// the skill that does its work. The order goes to golden-frijoles.config.json → menu.recipe / menu.modules.
//
// Zero deps.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getKey, setKey } from './lib/config.mjs';
import { isMain } from './lib/is-main.mjs';
import { RECIPES, byId, parseSlices, recipeModules, resolve, seedFor, seedSlugs } from './lib/modules.mjs';
import { projectRoot } from './lib/project-root.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const USAGE = `usage: add <module…> | add --recipe <${Object.keys(RECIPES).join('|')}>   (frijoles-kit menu lists the modules)`;

/** Run a sibling kit script against `root`. Returns { status, stdout, stderr }. */
function runScript(name, args, root) {
  const r = spawnSync(process.execPath, [join(HERE, `${name}.mjs`), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GF_PROJECT_ROOT: root },
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const localDay = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Write each of a module's files that doesn't exist yet. Returns the paths written. */
function writeFiles(root, files) {
  const wrote = [];
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel);
    if (existsSync(p)) continue;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
    wrote.push(rel);
  }
  return wrote;
}

/**
 * The plan-lite → plan-epics upgrade: one raw seed per slice (a title with no letters becomes `slice-<n>`, a repeated one
 * `-2`), and a pointer left in SLICES.md, only once every slice has its seed. Returns the paths written.
 */
export function upgradeSlices(root, { today = localDay() } = {}) {
  const sp = join(root, 'Roadmap', 'SLICES.md');
  if (!existsSync(sp)) return [];
  const text = readFileSync(sp, 'utf8');
  if (text.includes('<!-- upgraded to epics')) return [];
  const slices = parseSlices(text);
  if (!slices.length) return [];
  const dir = join(root, 'Roadmap', '00-ideas', 'seeds');
  mkdirSync(dir, { recursive: true });
  const slugs = seedSlugs(slices);
  const wrote = [];
  slices.forEach((s, k) => {
    const rel = join('Roadmap', '00-ideas', 'seeds', `${slugs[k]}.md`);
    if (existsSync(join(root, rel))) return; // a seed of that name is already there: keep it
    writeFileSync(join(root, rel), seedFor(s, today, slugs[k]));
    wrote.push(rel);
  });
  appendFileSync(
    sp,
    `\n<!-- upgraded to epics ${today}: each slice above is now a raw seed in Roadmap/00-ideas/seeds/ (refine takes it from there). -->\n`
  );
  return wrote;
}

/**
 * Pure — the agent doc with a read-first row for each of `rows` ([label, path, why]) it doesn't mention yet: appended to
 * the "## Read first" table when there is one, else in a new section at the end.
 */
export function linkRows(doc, rows) {
  const missing = rows.filter(([, path]) => !doc.includes(path));
  if (!missing.length) return doc;
  const lines = missing.map(([, path, why]) => `| \`${path}\` | ${why} |`);
  const at = doc.search(/^## Read first\s*$/m);
  if (at >= 0) {
    const after = doc.slice(at).split('\n');
    // The section ends at the next heading: never write into another section's table.
    let stop = after.findIndex((l, k) => k > 0 && /^#{1,6} /.test(l));
    if (stop < 0) stop = after.length;
    const first = after.findIndex((l, k) => k > 0 && k < stop && l.startsWith('|'));
    let i;
    if (first < 0) {
      i = 1; // no table yet under the heading: start one right below it
      lines.unshift('| File | Why |', '|---|---|');
    } else {
      i = first;
      while (i < stop && after[i].startsWith('|')) i++;
    }
    after.splice(i, 0, ...lines);
    return doc.slice(0, at) + after.join('\n');
  }
  return `${doc}${doc.endsWith('\n') ? '' : '\n'}\n## Read first\n| File | Why |\n|---|---|\n${lines.join('\n')}\n`;
}

/** Link a module's files from AGENTS.md (when the repo has one), so the next agent reads them. */
function linkFromAgentDoc(root, m) {
  const ap = join(root, 'AGENTS.md');
  if (!m.links?.length || !existsSync(ap)) return false;
  const doc = readFileSync(ap, 'utf8');
  const next = linkRows(
    doc,
    m.links.map((l) => [m.label, l, m.for])
  );
  if (next === doc) return false;
  writeFileSync(ap, next);
  return true;
}

/** Add one module. Returns { lines, ok }. */
export function addModule(m, root, run = runScript) {
  const lines = [];
  if (m.files) {
    const wrote = writeFiles(root, m.files);
    const linked = linkFromAgentDoc(root, m);
    lines.push(
      wrote.length || linked
        ? `+ ${m.id}: ${[wrote.length ? `wrote ${wrote.join(', ')}` : '', linked ? 'linked from AGENTS.md' : ''].filter(Boolean).join('; ')}`
        : `= ${m.id}: already there`
    );
    return { lines, ok: true };
  }
  if (m.run) {
    const [name, ...args] = m.run;
    if (m.id === 'card' && existsSync(join(root, 'project.json')))
      return { lines: [`= card: already there`], ok: true };
    if (m.id === 'plan-epics') {
      const r = run('init', [], root);
      const seeds = r.status === 0 ? upgradeSlices(root) : [];
      lines.push(
        `${r.status === 0 ? '+' : '✗'} plan-epics: the Roadmap skeleton${seeds.length ? `; ${seeds.length} slice(s) → raw seeds (${seeds.join(', ')})` : ''}`
      );
      return { lines, ok: r.status === 0 };
    }
    const r = run(name, args, root);
    if (m.id === 'artifacts') {
      // `artifact rule` prints the line for the agent doc; it goes into AGENTS.md once.
      if (r.status === 7) {
        // A setting is needed (artifacts.hub): the GF-NEEDS-SETTING line goes out as is, and add exits 7 so the agent
        // asks, saves the answer and runs add again. The module is not recorded until its rule is written.
        const need = `${r.stdout}${r.stderr}`.split('\n').find((l) => l.startsWith('GF-NEEDS-SETTING')) ?? '';
        return { lines: [`! artifacts: needs a setting first`], ok: false, needsSetting: need };
      }
      if (r.status !== 0)
        return { lines: [`✗ artifacts: ${(r.stderr || r.stdout).trim().split('\n').pop()}`], ok: false };
      const rule = r.stdout.trim();
      const ap = join(root, 'AGENTS.md');
      const doc = existsSync(ap) ? readFileSync(ap, 'utf8') : '';
      if (doc.includes('frijoles-kit artifact new'))
        return { lines: ['= artifacts: already there'], ok: true };
      appendFileSync(ap, `${doc && !doc.endsWith('\n') ? '\n' : ''}\n${rule}\n`);
      return { lines: ['+ artifacts: the rule is in AGENTS.md'], ok: true };
    }
    lines.push(`${r.status === 0 ? '+' : '✗'} ${m.id}: ${name} ${args.join(' ')}`.trim());
    if (r.status !== 0) lines.push(`  ${(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ')}`);
    return { lines, ok: r.status === 0 };
  }
  lines.push(`→ ${m.id}: ordered; its work is done by ${m.skill}`);
  return { lines, ok: true };
}

export function main(argv, deps = {}) {
  const out = deps.out ?? { log: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
  const root = deps.root ?? projectRoot();
  const run = deps.run ?? runScript;
  const bad = argv.filter((a) => a.startsWith('--') && a !== '--recipe');
  if (bad.length) {
    out.err(`unknown option ${bad.join(', ')}\n${USAGE}\n`);
    return { code: 2 };
  }
  const i = argv.indexOf('--recipe');
  const recipe = i >= 0 ? argv[i + 1] : null;
  const names = argv.filter((a, j) => !a.startsWith('--') && !(i >= 0 && j === i + 1));
  if (i >= 0 && !RECIPES[recipe]) {
    out.err(`unknown recipe '${recipe ?? ''}'. Recipes: ${Object.keys(RECIPES).join(', ')}\n`);
    return { code: 2 };
  }
  const asked = [...(recipe ? recipeModules(recipe) : []), ...names];
  if (!asked.length) {
    out.err(`${USAGE}\n`);
    return { code: 2 };
  }
  const had0 = getKey('menu.modules', { root });
  const { modules, unknown } = resolve(asked, Array.isArray(had0) ? had0 : []);
  if (unknown.length) {
    out.err(`not on the menu: ${unknown.join(', ')} (frijoles-kit menu lists them)\n`);
    return { code: 2 };
  }
  let ok = true;
  const done = [];
  let needsSetting = '';
  for (const id of modules) {
    const r = addModule(byId(id), root, run);
    ok &&= r.ok;
    out.log(`${r.lines.join('\n')}\n`);
    if (r.needsSetting !== undefined) needsSetting ||= r.needsSetting || 'GF-NEEDS-SETTING';
    else done.push(id);
  }
  const ordered = [...new Set([...(Array.isArray(had0) ? had0 : []), ...done])];
  setKey('menu.modules', ordered, { root });
  if (recipe) setKey('menu.recipe', recipe, { root });
  out.log(
    `recorded in golden-frijoles.config.json → menu${recipe ? `: recipe ${recipe},` : ':'} ${ordered.length} module(s). Check it: frijoles-kit menu doctor\n`
  );
  if (needsSetting) {
    out.err(`${needsSetting}\n`);
    return { code: 7 };
  }
  return { code: ok ? 0 : 1 };
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)).code);
