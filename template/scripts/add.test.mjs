// add.test.mjs — the menu (menu-and-recipes S1.1–S2.3): modules, recipes, the order record, doctor and the upgrade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { linkRows, main as add, upgradeSlices } from './add.mjs';
import { main as menu, renderMenu } from './menu.mjs';
import {
  BASE,
  MODULES,
  RECIPES,
  doctor,
  parseSlices,
  recipeModules,
  resolve,
  seedSlugs,
  slugOf,
} from './lib/modules.mjs';

const sink = () => {
  const o = { out: '', errText: '' };
  o.log = (s) => (o.out += s);
  o.err = (s) => (o.errText += s);
  return o;
};
// The command modules run other kit scripts; here they are faked: card writes project.json, artifact prints a rule.
const fakeRun = (calls) => (name, args, root) => {
  calls.push([name, ...args].join(' '));
  if (name === 'card') writeFileSync(join(root, 'project.json'), '{"schema":"gf-project/1"}\n');
  if (name === 'init') {
    mkdirSync(join(root, 'Roadmap'), { recursive: true });
    writeFileSync(join(root, 'Roadmap', 'README.md'), '# Roadmap\n');
  }
  return {
    status: 0,
    stdout: name === 'artifact' ? '- **Artifacts:** use frijoles-kit artifact new <kind> "title".' : '',
    stderr: '',
  };
};
const repo = () => mkdtempSync(join(tmpdir(), 'gf-menu-'));
const config = (root) => JSON.parse(readFileSync(join(root, 'golden-frijoles.config.json'), 'utf8'));

test('the manifest: every module has one shape; recipes are the base plus known modules; needs resolve', () => {
  for (const m of MODULES) {
    assert.ok(m.id && m.group && m.label && m.for, m.id);
    assert.equal(
      [m.files, m.run, m.skill].filter(Boolean).length,
      1,
      `${m.id}: files, run or skill — exactly one`
    );
  }
  assert.deepEqual(BASE, ['card', 'agent-doc', 'artifacts']);
  for (const [name, r] of Object.entries(RECIPES))
    for (const id of r.modules)
      assert.ok(
        MODULES.some((m) => m.id === id),
        `${name}: ${id}`
      );
  assert.deepEqual(recipeModules('weekend'), [
    'card',
    'agent-doc',
    'artifacts',
    'plan-lite',
    'handoff',
    'tally',
  ]);
  assert.deepEqual(
    resolve(['board']).modules,
    ['card', 'plan-epics', 'board'],
    'board needs plan-epics, which needs card'
  );
  assert.deepEqual(resolve(['nope']).unknown, ['nope']);
});

test('add --recipe weekend: the base and the recipe, linked from AGENTS.md, recorded; a second run changes nothing', () => {
  const root = repo();
  const calls = [];
  const o = sink();
  assert.equal(add(['--recipe', 'weekend'], { root, out: o, run: fakeRun(calls) }).code, 0, o.errText);
  for (const f of ['project.json', 'AGENTS.md', 'CLAUDE.md', 'Roadmap/SLICES.md', 'PROGRESS.md'])
    assert.ok(existsSync(join(root, f)), f);
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n');
  const doc = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(doc, /\| `Roadmap\/SLICES\.md` \|/);
  assert.match(doc, /\| `PROGRESS\.md` \|/);
  assert.match(doc, /frijoles-kit artifact new/);
  assert.deepEqual(config(root).menu, {
    modules: ['card', 'agent-doc', 'artifacts', 'plan-lite', 'handoff', 'tally'],
    recipe: 'weekend',
  });
  const before = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  const o2 = sink();
  add(['--recipe', 'weekend'], { root, out: o2, run: fakeRun([]) });
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), before, 'nothing written twice');
  assert.match(o2.out, /= agent-doc: already there/);
  assert.match(o2.out, /= artifacts: already there/);
});

test('add never overwrites a file the project already has', () => {
  const root = repo();
  writeFileSync(join(root, 'DECISIONS.md'), '# ours\n');
  add(['decisions'], { root, out: sink(), run: fakeRun([]) });
  assert.equal(readFileSync(join(root, 'DECISIONS.md'), 'utf8'), '# ours\n');
  assert.deepEqual(config(root).menu.modules, ['decisions']);
});

test('add: an unknown module or recipe is a usage error, and nothing is recorded', () => {
  const root = repo();
  const o = sink();
  assert.equal(add(['nope'], { root, out: o, run: fakeRun([]) }).code, 2);
  assert.match(o.errText, /not on the menu: nope/);
  assert.equal(add(['--recipe', 'banquet'], { root, out: sink(), run: fakeRun([]) }).code, 2);
  assert.ok(!existsSync(join(root, 'golden-frijoles.config.json')));
});

test('menu marks what was ordered; doctor names a missing file and an unlinked module', () => {
  assert.match(renderMenu(['retros'], null), /✓ retros/);
  const root = repo();
  add(['retros', 'handoff'], { root, out: sink(), run: fakeRun([]) });
  const o = sink();
  assert.equal(menu([], { root, out: o }).code, 0);
  assert.match(o.out, /✓ retros/);
  writeFileSync(join(root, 'AGENTS.md'), '# Agent index\n');
  const d = sink();
  assert.equal(menu(['doctor'], { root, out: d }).code, 1);
  assert.match(d.out, /retros: ordered, but AGENTS\.md never mentions retros\//);
  assert.deepEqual(
    doctor(['handoff'], { has: () => false, agentDoc: '' })[0].problem,
    'PROGRESS.md is missing: frijoles-kit add handoff'
  );
});

test('the upgrade: each slice becomes a raw seed, a pointer is left, and the template placeholder is skipped', () => {
  const root = repo();
  mkdirSync(join(root, 'Roadmap'));
  writeFileSync(
    join(root, 'Roadmap', 'SLICES.md'),
    '# Slices\n\n## Slice 1 — <title>\n- x\n\n## Slice 2 — Búsqueda que sí funciona\n- **Goal:** find a movie fast\n'
  );
  assert.deepEqual(
    parseSlices(readFileSync(join(root, 'Roadmap', 'SLICES.md'), 'utf8')).map((s) => s.n),
    [2]
  );
  assert.equal(slugOf('Búsqueda que sí funciona'), 'busqueda-que-si-funciona');
  const wrote = upgradeSlices(root, { today: '2026-12-08' });
  assert.deepEqual(wrote, [join('Roadmap', '00-ideas', 'seeds', 'busqueda-que-si-funciona.md')]);
  const seed = readFileSync(join(root, wrote[0]), 'utf8');
  assert.match(seed, /^status: raw$/m);
  assert.match(seed, /find a movie fast/);
  assert.match(readFileSync(join(root, 'Roadmap', 'SLICES.md'), 'utf8'), /upgraded to epics 2026-12-08/);
  assert.deepEqual(upgradeSlices(root), [], 'a second upgrade does nothing');
  const calls = [];
  add(['plan-epics'], { root, out: sink(), run: fakeRun(calls) });
  assert.deepEqual(
    calls.filter((c) => c === 'init'),
    ['init']
  );
});

test('linkRows: rows go into the Read first table, or a new section when there is none', () => {
  const doc = '# A\n\n## Read first\n| File | Why |\n|---|---|\n| `x` | y |\n\n## Rules\n';
  const out = linkRows(doc, [['Slices', 'Roadmap/SLICES.md', 'the plan']]);
  assert.match(out, /\| `x` \| y \|\n\| `Roadmap\/SLICES\.md` \| the plan \|\n\n## Rules/);
  assert.equal(linkRows(out, [['Slices', 'Roadmap/SLICES.md', 'the plan']]), out);
  // A Read first section with no table never writes into the next section's table (verifier, #484).
  const prose = '## Read first\nStart with the README.\n\n## Rules\n| Rule | Why |\n|---|---|\n| r | w |\n';
  const fixed = linkRows(prose, [['Decisions', 'DECISIONS.md', 'why']]);
  assert.match(fixed.split('## Rules')[0], /`DECISIONS\.md`/);
  assert.doesNotMatch(fixed.split('## Rules')[1], /DECISIONS/);
  assert.match(
    linkRows('# A\n', [['H', 'PROGRESS.md', 'next']]),
    /## Read first\n\| File \| Why \|\n\|---\|---\|\n\| `PROGRESS\.md` \| next \|/
  );
});

test('a needed setting stops add with exit 7 and the setting line, and the module is not recorded (verifier, #484)', () => {
  const root = repo();
  const run = (name, args, r) => {
    if (name === 'artifact')
      return { status: 7, stdout: 'GF-NEEDS-SETTING {"key":"artifacts.hub"}\n', stderr: '' };
    return fakeRun([])(name, args, r);
  };
  const o = sink();
  assert.equal(add(['artifacts'], { root, out: o, run }).code, 7);
  assert.match(o.errText, /^GF-NEEDS-SETTING \{"key":"artifacts\.hub"\}/m);
  assert.deepEqual(config(root).menu.modules, ['agent-doc'], 'artifacts waits for its rule');
  assert.match(
    doctor(['artifacts'], { has: () => true, agentDoc: '# A\n' })[0].problem,
    /never mentions frijoles-kit artifact new/
  );
});

test('any-of needs: product orders epics without a slices plan; learnings rides on retros (verifier, #484)', () => {
  const product = resolve(recipeModules('product')).modules;
  assert.ok(product.includes('plan-epics') && !product.includes('plan-lite'), product.join(','));
  assert.deepEqual(resolve(['learnings', 'retros']).modules, ['retros', 'learnings']);
  assert.deepEqual(
    resolve(['report']).modules,
    ['plan-lite', 'report'],
    'alone, report brings the lighter plan'
  );
  assert.deepEqual(
    resolve(['report'], ['plan-epics']).modules,
    ['report'],
    'an epics repo is not given slices'
  );
});

test('seed slugs: a title with no letters and a repeated title still get their own seed (verifier, #484)', () => {
  assert.deepEqual(
    seedSlugs([
      { n: 3, title: '日本語' },
      { n: 4, title: 'Search' },
      { n: 5, title: 'search' },
    ]),
    ['slice-3', 'search', 'search-2']
  );
});

test('add rejects an unknown option instead of acting on it (verifier, #484)', () => {
  const root = repo();
  assert.equal(add(['decisions', '--dry-run'], { root, out: sink(), run: fakeRun([]) }).code, 2);
  assert.ok(!existsSync(join(root, 'DECISIONS.md')));
});
