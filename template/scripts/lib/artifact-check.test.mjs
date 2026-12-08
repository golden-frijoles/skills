// artifact-check.test.mjs — the hub's rules, in the kit (artifacts-in-the-kit S1.3), and the browser probe parser (S1.4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkHubDir, checkProject, findSecrets, formatReport, inlineBytes } from './artifact-check.mjs';
import { findChrome, parseProbe, probePage } from './chrome.mjs';

const card = (id, extra = {}) => ({
  schema: 'gf-artifact/1',
  id,
  title: id,
  kind: 'report',
  status: 'current',
  project: 'p',
  created: id.slice(0, 10),
  entry: 'index.html',
  summary: 's',
  supersedes: [],
  ...extra,
});
function make(dir, id, extra = {}, html = '<meta name="viewport" content="width=device-width">ok') {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, 'artifact.json'), JSON.stringify(card(id, extra)));
  writeFileSync(join(dir, id, 'index.html'), html);
}

test('findSecrets flags key-shaped strings, ignores placeholders', () => {
  assert.equal(findSecrets('x sk_live_ABCDEFGHIJKLMNOPQRSTUV y').length, 1);
  assert.equal(findSecrets('pk_live_demo… sk_live_demoABCDEFGHIJKLMNOP').length, 0);
  assert.equal(findSecrets('AKIAABCDEFGHIJKLMNOP').length, 1);
  assert.equal(findSecrets('123456789:AA' + 'b'.repeat(33)).length, 1);
});

test('a valid project passes; a missing viewport warns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gf-chk-'));
  make(dir, '2026-12-08-a');
  make(dir, '2026-12-08-b', {}, '<p>no viewport</p>');
  const { text, ok } = formatReport(checkProject(dir, 'p'));
  assert.ok(ok);
  assert.match(text, /! p\/2026-12-08-b: no viewport meta/);
  assert.match(text, /ok · 2 artifact\(s\) · 1 warning\(s\)$/);
});

test('errors: bad card, loose file, env file, node_modules, planted key, broken lineage', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gf-chk-'));
  make(dir, '2026-12-08-old');
  make(dir, '2026-12-08-new', { supersedes: ['2026-12-08-old', '2026-01-01-ghost'] });
  make(dir, 'bad-name', { kind: 'poster' });
  writeFileSync(join(dir, 'loose.html'), 'x');
  writeFileSync(join(dir, '2026-12-08-new', '.env.local'), 'A=1');
  mkdirSync(join(dir, '2026-12-08-new', 'node_modules'));
  writeFileSync(join(dir, '2026-12-08-new', 'notes.md'), 'sk_live_ABCDEFGHIJKLMNOPQRSTUV');
  const { text, ok } = formatReport(checkProject(dir, 'p'));
  assert.equal(ok, false);
  for (const want of [
    'p/loose.html: loose file; every artifact is a folder',
    "p/bad-name: kind 'poster' is not one of",
    'p/2026-12-08-new: env file .env.local',
    'p/2026-12-08-new: contains node_modules',
    'p/2026-12-08-new: key-shaped string in notes.md',
    "p/2026-12-08-new: supersedes '2026-01-01-ghost', which isn't in p/ or _archive/",
    "p/2026-12-08-old: still 'current' but 2026-12-08-new supersedes it",
  ])
    assert.ok(text.includes(want), `missing: ${want}\n${text}`);
});

test('budgets: inline base64 images count as media, so a 4.5 MB mostly-image page passes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gf-chk-'));
  const img = 'A'.repeat(4.4 * 1024 * 1024);
  make(
    dir,
    '2026-12-08-lore',
    {},
    `<meta name="viewport" content="width=device-width"><img src="data:image/png;base64,${img}">`
  );
  assert.ok(inlineBytes(`x data:image/png;base64,${'A'.repeat(10)} y`) > 10);
  const { ok, text } = formatReport(checkProject(dir, 'p'));
  assert.ok(ok, text);
  make(
    dir,
    '2026-12-08-wordy',
    {},
    `<meta name="viewport" content="width=device-width">${'x'.repeat(2.2 * 1024 * 1024)}`
  );
  assert.match(
    formatReport(checkProject(dir, 'p')).text,
    /MB of text: html, css, js, md, json \(budget 2 MB\)/
  );
});

test('checkHubDir walks every project folder but skips scripts/, _archive/ and dotfolders', () => {
  const hub = mkdtempSync(join(tmpdir(), 'gf-hub-'));
  make(join(hub, 'p'), '2026-12-08-a');
  mkdirSync(join(hub, 'scripts'));
  mkdirSync(join(hub, '_archive', 'p'), { recursive: true });
  assert.equal(checkHubDir(hub).count, 1);
});

test('the browser probe: page shape, verdict parsing, missing browser', () => {
  const page = probePage('<p>hi</p><script>x("</script>")</script>', 'file:///a/b c/"x"/');
  assert.match(page, /width:375px/);
  assert.match(page, /f\.srcdoc = /, 'the artifact is a srcdoc frame: same origin, no relaxed security');
  assert.doesNotMatch(
    page.split('f.srcdoc = ')[1],
    /<\/script>"\)/,
    'the artifact cannot close the probe script'
  );
  assert.match(page, /&#34;x&#34;/, 'the base href is escaped');
  assert.deepEqual(parseProbe('<title>GFW=908 GFC=375</title>'), {
    ok: true,
    width: 908,
    client: 375,
    overflow: 533,
  });
  assert.equal(parseProbe('<title>GFW=360 GFC=360</title>').overflow, 0);
  assert.equal(parseProbe('<title></title>').ok, false);
  assert.equal(findChrome({ env: { CHROME_PATH: '/nope', PATH: '' }, exists: () => false }), null);
  assert.equal(
    findChrome({ env: { PATH: '/usr/bin' }, exists: (p) => p === '/usr/bin/chromium', platform: 'linux' }),
    '/usr/bin/chromium'
  );
});

test('_private/ is checked as a folder of artifacts, secret scan included (verifier, #477)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gf-chk-'));
  make(dir, '2026-12-08-pub');
  make(
    join(dir, '_private'),
    '2026-12-08-secret',
    {},
    '<meta name="viewport" content="width=device-width">sk_live_ABCDEFGHIJKLMNOPQRSTUV'
  );
  const { text, ok } = formatReport(checkProject(dir, 'p'));
  assert.equal(ok, false);
  assert.match(text, /p\/_private\/2026-12-08-secret: key-shaped string/);
  assert.match(text, /in 2 artifact\(s\)/);
});

test('measureOverflow runs Chrome without relaxing web security', async () => {
  const { measureOverflow } = await import('./chrome.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'gf-chk-'));
  writeFileSync(join(dir, 'index.html'), '<p>x</p>');
  let seen;
  const m = measureOverflow('/fake', join(dir, 'index.html'), {
    run: (_b, args) => ((seen = args), { status: 0, stdout: '<title>GFW=375 GFC=375</title>' }),
  });
  assert.equal(m.overflow, 0);
  assert.ok(!seen.some((a) => /disable-web-security|allow-file-access/.test(a)), seen.join(' '));
});
