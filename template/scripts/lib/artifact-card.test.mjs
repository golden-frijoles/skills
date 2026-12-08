// artifact-card.test.mjs — the card definition and where artifacts go (artifacts-in-the-kit S1.1, S1.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { KINDS, artifactId, newCard, slugify, validateCard } from './artifact-card.mjs';
import {
  assertHubReady,
  assertProjectName,
  ensurePrivateIgnored,
  interpretHub,
  projectDir,
  resolveHub,
  ruleLine,
} from './artifact-hub.mjs';

test('slugify folds accents, punctuation and length, never empty', () => {
  assert.equal(slugify('Señor Café — v2!'), 'senor-cafe-v2');
  assert.equal(slugify('   '), 'untitled');
  assert.ok(slugify('x'.repeat(100)).length <= 60);
  assert.ok(!slugify('a'.repeat(59) + ' b').endsWith('-'));
});

test('artifactId suffixes -2, -3 past taken ids', () => {
  assert.equal(artifactId('2026-12-08', 'Plan'), '2026-12-08-plan');
  assert.equal(
    artifactId('2026-12-08', 'Plan', new Set(['2026-12-08-plan', '2026-12-08-plan-2'])),
    '2026-12-08-plan-3'
  );
});

test('a new card is a valid draft; validation names each problem', () => {
  const card = newCard({
    id: '2026-12-08-plan',
    title: 'Plan',
    kind: 'report',
    project: 'p',
    created: '2026-12-08',
  });
  assert.equal(card.status, 'draft');
  assert.deepEqual(validateCard(card, { folder: '2026-12-08-plan', project: 'p' }), []);
  const msgs = validateCard(
    { ...card, kind: 'poster', status: 'x', created: 'today', supersedes: 'a' },
    { folder: 'bad', project: 'q' }
  ).map((p) => p.msg);
  assert.ok(msgs.includes("id '2026-12-08-plan' must equal the folder name"));
  assert.ok(msgs.includes('folder must be YYYY-MM-DD-lowercase-slug'));
  assert.ok(msgs.includes("project 'p' must equal its folder 'q'"));
  assert.ok(msgs.some((m) => m.startsWith("kind 'poster' is not one of")));
  assert.ok(msgs.includes('created must be YYYY-MM-DD'));
  assert.ok(msgs.includes('supersedes must be a list'));
  assert.equal(KINDS.length, 10);
});

test('-vN names warn unless the card is adopted', () => {
  const c = newCard({
    id: '2026-12-08-x-v2',
    title: 'x',
    kind: 'mockup',
    project: 'p',
    created: '2026-12-08',
  });
  assert.equal(validateCard(c, { folder: c.id, project: 'p' })[0].level, 'warn');
  assert.deepEqual(validateCard({ ...c, tags: ['adopted'] }, { folder: c.id, project: 'p' }), []);
});

test('interpretHub: absolute or ~ is a hub, relative is in-repo, blank is unset', () => {
  assert.equal(interpretHub(null, { root: '/r' }), null);
  assert.equal(interpretHub('  ', { root: '/r' }), null);
  assert.deepEqual(interpretHub('~/hub', { root: '/r', home: '/home/me' }), {
    mode: 'hub',
    dir: '/home/me/hub',
  });
  assert.deepEqual(interpretHub('artifacts', { root: '/r' }), { mode: 'in-repo', dir: '/r/artifacts' });
});

test('resolveHub: env overrides config; project defaults to the folder name', () => {
  const get = (k) => ({ 'artifacts.hub': '/cfg/hub', 'artifacts.project': null })[k];
  assert.equal(resolveHub({ root: '/x/my-repo', env: {}, get }).project, 'my-repo');
  assert.equal(resolveHub({ root: '/x/my-repo', env: {}, get }).dir, '/cfg/hub');
  assert.equal(
    resolveHub({ root: '/x/my-repo', env: { GF_ARTIFACTS_HUB: '/env/hub', GF_ARTIFACTS_PROJECT: 'p' }, get })
      .dir,
    '/env/hub'
  );
  assert.equal(resolveHub({ root: '/x', env: {}, get: () => null }), null);
  assert.equal(projectDir({ mode: 'hub', dir: '/h', project: 'p' }), '/h/p');
  assert.equal(projectDir({ mode: 'in-repo', dir: '/r/artifacts', project: 'p' }), '/r/artifacts');
});

test('in-repo mode gitignores artifacts/_private/ exactly once; hub mode never', () => {
  const root = mkdtempSync(join(tmpdir(), 'gf-hub-'));
  const hub = { mode: 'in-repo', dir: join(root, 'artifacts'), root, project: 'p' };
  assert.equal(ensurePrivateIgnored(hub), true);
  assert.equal(ensurePrivateIgnored(hub), false);
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8').match(/artifacts\/_private\//g).length, 1);
  assert.equal(ensurePrivateIgnored({ ...hub, mode: 'hub' }), false);
});

test('the rule line names where artifacts go and both commands', () => {
  const line = ruleLine({ mode: 'hub', dir: '/h', project: 'p' });
  assert.match(line, /\/h\/p\//);
  assert.match(line, /artifact new/);
  assert.match(line, /artifact publish/);
});

test('the hub never points outside: ../ in-repo paths and path-like project names are refused (cross-review)', () => {
  assert.throws(() => interpretHub('../outside', { root: '/r/repo' }), /inside this repo/);
  assert.throws(() => interpretHub('.', { root: '/r/repo' }), /inside this repo/);
  const get = (k) => (k === 'artifacts.hub' ? '/h' : null);
  assert.throws(
    () => resolveHub({ root: '/x/r', env: { GF_ARTIFACTS_PROJECT: '../../etc' }, get }),
    /plain folder name/
  );
  assert.throws(
    () => resolveHub({ root: '/x/r', env: { GF_ARTIFACTS_PROJECT: 'a/b' }, get }),
    /plain folder name/
  );
});

test('supersedes entries are artifact ids, never paths into another project (verifier, #477)', () => {
  const base = newCard({
    id: '2026-12-08-b',
    title: 'b',
    kind: 'report',
    project: 'p',
    created: '2026-12-08',
    entry: 'index.html',
    summary: 's',
  });
  const errs = (supersedes) =>
    validateCard({ ...base, supersedes }, { folder: '2026-12-08-b', project: 'p' }).filter(
      (x) => x.level === 'error'
    );
  assert.equal(errs(['2026-12-07-a']).length, 0);
  for (const bad of [['../other/2026-12-07-a'], ['2026-12-07-a/../../x'], [42]])
    assert.match(
      errs(bad)
        .map((x) => x.msg)
        .join('\n'),
      /is not an artifact id/,
      JSON.stringify(bad)
    );
});

test('assertProjectName and assertHubReady: one folder name; a hub must be a clone before anything is written', () => {
  assert.equal(assertProjectName('shop.v2'), 'shop.v2');
  for (const bad of ['../x', 'a/b', '', '.hidden', 'a..b'])
    assert.throws(() => assertProjectName(bad), /plain folder name/);
  const hub = { mode: 'hub', dir: '/nowhere/hub', project: 'p' };
  assert.throws(() => assertHubReady(hub, { exists: () => false }), /not a git clone/);
  assert.equal(assertHubReady(hub, { exists: (p) => p === '/nowhere/hub/.git' }), hub);
  assert.equal(
    assertHubReady({ mode: 'in-repo', dir: '/r/artifacts' }, { exists: () => false }).mode,
    'in-repo'
  );
});
