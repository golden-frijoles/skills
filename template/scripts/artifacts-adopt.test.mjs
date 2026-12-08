// artifacts-adopt.test.mjs — the adopt port (artifacts-in-the-kit S2.3), on a temp repo shaped like a real campaign folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { globMatch, guessKind, main, plan, slug, versionKey } from './artifacts-adopt.mjs';
import { checkProject, formatReport } from './lib/artifact-check.mjs';

const noGit = () => '';
const VP = '<meta name="viewport" content="width=device-width">';
function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'gf-adopt-repo-'));
  const c = join(repo, 'campaign');
  mkdirSync(join(c, 'board'), { recursive: true });
  mkdirSync(join(c, 'board', 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(c, 'outbound.html'), `${VP}<title>Outbound</title>`);
  for (const v of [2, 3, 4, 5, 6])
    writeFileSync(join(c, `outbound-v${v}.html`), `${VP}<title>Outbound v${v}</title>`);
  writeFileSync(join(c, 'board', 'index.html'), `${VP}<title>Barrio board — Campaign</title>`);
  writeFileSync(join(c, 'board', 'node_modules', 'x', 'big.js'), 'x'.repeat(1000));
  writeFileSync(
    join(c, 'lore.html'),
    `${VP}<title>Lore</title><img src="data:image/png;base64,${'A'.repeat(3 * 1024 * 1024)}">`
  );
  mkdirSync(join(repo, 'Claude outputs'));
  writeFileSync(join(repo, 'Claude outputs', 'finops-kickoff.md'), '# Finops kickoff\n');
  writeFileSync(join(repo, 'src.html'), 'not under a home but loose at the root');
  return repo;
}

test('pure helpers: slug, globs that cross /, version order, kind guesses', () => {
  assert.equal(slug('Outbound Email — v2'), 'outbound-email-v2');
  assert.ok(globMatch('campaign/how-we-work/review-local.html', 'campaign/*review-local.html'));
  assert.ok(!globMatch('campaign/a.html', 'gtm/*'));
  assert.deepEqual(versionKey('outbound-v0.3'), [0, 3]);
  assert.equal(guessKind('docs/decks/organic-launch.html'), 'deck');
  assert.equal(guessKind('reports/Some research.md'), 'report');
  assert.equal(guessKind('campaign/how-we-work/review.html'), 'report');
  assert.equal(guessKind('references/screensaver-scenes-preview.html'), 'mockup');
});

test('plan: -vN files are one lineage (newest current, ids keep -vN), index folders are one unit, base64 is media', () => {
  const items = plan(fixture(), { run: noGit });
  const outbound = items.filter((i) => i.base === 'outbound').sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(outbound.length, 6);
  const current = outbound.filter((i) => i.status === 'current');
  assert.equal(current.length, 1);
  assert.match(current[0].id, /-outbound-v6$/);
  assert.ok(outbound.some((i) => i.supersedes.length === 1));
  const board = items.find((i) => i.source === 'campaign/board');
  assert.ok(board, 'the index.html folder is one artifact');
  assert.match(board.id, /-board$/); // the folder's name, as adopt.py; only index/src/page stems take the <title>
  assert.ok(board.bytes < 1000, 'node_modules is not counted');
  assert.equal(items.find((i) => i.source === 'campaign/lore.html').skip, null);
  assert.equal(items.find((i) => i.source === 'Claude outputs/finops-kickoff.md').kind, 'kickoff');
  assert.ok(
    items.some((i) => i.source === 'src.html'),
    'loose html at the root is found'
  );
});

test('dry run writes nothing; --apply copies only, drops node_modules, and the cards pass artifact check', () => {
  const repo = fixture();
  const hub = mkdtempSync(join(tmpdir(), 'gf-adopt-hub-'));
  let text = '';
  assert.equal(
    main([repo, '--project', 'shop', '--hub', hub, '--exclude', 'src.html'], {
      out: (s) => (text += s),
      run: noGit,
    }),
    0
  );
  assert.match(text, /^DRY RUN · .* 9 to copy, 0 skipped/);
  assert.ok(!existsSync(join(hub, 'shop')));
  assert.equal(
    main([repo, '--project', 'shop', '--hub', hub, '--exclude', 'src.html', '--apply'], {
      out: () => {},
      run: noGit,
    }),
    0
  );
  const ids = readdirSync(join(hub, 'shop'));
  assert.equal(ids.length, 9);
  const board = ids.find((d) => d.endsWith('-board'));
  assert.ok(!existsSync(join(hub, 'shop', board, 'node_modules')));
  const card = JSON.parse(readFileSync(join(hub, 'shop', board, 'artifact.json'), 'utf8'));
  assert.equal(card.title, 'Barrio board — Campaign');
  assert.deepEqual(card.tags, ['adopted']);
  const report = formatReport(checkProject(join(hub, 'shop'), 'shop'));
  assert.ok(report.ok, report.text);
  assert.ok(existsSync(join(repo, 'campaign', 'outbound.html')), 'the source is untouched');
});

test('--bundle makes a folder one artifact with the named entry; --only keeps matches', () => {
  const repo = fixture();
  mkdirSync(join(repo, 'references', 'Audit'), { recursive: true });
  writeFileSync(join(repo, 'references', 'Audit', '00 Hub.html'), `${VP}<title>Audit hub</title>`);
  writeFileSync(join(repo, 'references', 'Audit', '01 Part.html'), `${VP}<title>Part</title>`);
  let text = '';
  main(
    [
      repo,
      '--project',
      'p',
      '--hub',
      mkdtempSync(join(tmpdir(), 'h-')),
      '--bundle',
      'references/Audit=00 Hub.html',
      '--only',
      'references/*',
      '--json',
    ],
    { out: (s) => (text += s), run: noGit }
  );
  const items = JSON.parse(text);
  assert.equal(items.length, 1);
  assert.equal(items[0].source, 'references/Audit');
  assert.equal(items[0].entry_file, '00 Hub.html');
});

test('a path-like --project is refused before anything is copied (verifier, #477: same class as the hub fix)', () => {
  const repo = fixture();
  const hub = mkdtempSync(join(tmpdir(), 'gf-adopt-hub-'));
  let err = '';
  const code = main([repo, '--project', '../../escaped', '--hub', hub, '--apply'], {
    out: () => {},
    err: (s) => (err += s),
    run: noGit,
  });
  assert.equal(code, 2);
  assert.match(err, /plain folder name/);
  assert.ok(!existsSync(join(hub, '..', '..', 'escaped')), 'nothing written outside the hub');
});
