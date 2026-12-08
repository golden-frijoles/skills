// artifact.test.mjs — new / check / publish against a temp hub with a temp bare remote (artifacts-in-the-kit S1.2, S1.4).
// The browser is stubbed (CI has none); GF_TEST_CHROME=1 runs one real render on a machine that has Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { cmdNew, cmdPublish, fillTemplate, main, parseArgs, sealedEnv } from './artifact.mjs';
import { findChrome } from './lib/chrome.mjs';

const g = (cwd, ...rest) => {
  const args = Array.isArray(rest[0]) ? rest[0] : rest;
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...sealedEnv(),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'gf-artifact-'));
  const remote = join(base, 'remote.git');
  const hub = join(base, 'hub');
  const proj = join(base, 'proj');
  const env0 = { env: sealedEnv() }; // never let a hook's GIT_DIR turn these into the real repo
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote], env0);
  spawnSync('git', ['init', '-q', '-b', 'main', hub], env0);
  spawnSync('git', ['init', '-q', proj], env0);
  g(hub, 'commit', '-q', '--allow-empty', '-m', 'init');
  g(hub, 'remote', 'add', 'origin', remote);
  g(hub, 'push', '-q', '-u', 'origin', 'main');
  const env = { GF_ARTIFACTS_HUB: hub, GF_ARTIFACTS_PROJECT: 'demo', GF_AGENT: 'test' };
  return { base, remote, hub, proj, env };
}
const sink = () => {
  const o = { out: '', errText: '' };
  o.log = (s) => (o.out += s);
  o.err = (s) => (o.errText += s);
  return o;
};
const okBrowser = {
  chrome: '/fake/chrome',
  measure: () => ({ ok: true, width: 360, client: 360, overflow: 0 }),
  shot: (_b, _f, out) => (writeFileSync(out, 'png'), { ok: true }),
};

test('parseArgs splits flags and positionals; booleans take no value', () => {
  assert.deepEqual(parseArgs(['mockup', 'A', 'b', '--epic', 'x', '--no-push']), {
    pos: ['mockup', 'A', 'b'],
    flags: { epic: 'x', 'no-push': true },
  });
  assert.deepEqual(parseArgs(['--summary=hi there']).flags, { summary: 'hi there' });
});

test('fillTemplate escapes HTML in the values', () => {
  assert.equal(
    fillTemplate('<h1>{{TITLE}}</h1>{{DATE}}', { title: 'A <b> & "c"', date: '2026-12-08' }),
    '<h1>A &lt;b&gt; &amp; &quot;c&quot;</h1>2026-12-08'
  );
});

test('new: creates <project>/<date-slug>/ with a draft card and the kind template; a second gets -2', () => {
  const { hub, proj, env } = setup();
  const o = sink();
  const now = new Date(2026, 11, 8, 10);
  const r = cmdNew(parseArgs(['mockup', 'Checkout', 'v2']), { root: proj, env, out: o, now, run: g });
  assert.equal(r.code, 0);
  assert.equal(r.id, '2026-12-08-checkout-v2');
  const card = JSON.parse(readFileSync(join(hub, 'demo', r.id, 'artifact.json'), 'utf8'));
  assert.equal(card.status, 'draft');
  assert.equal(card.kind, 'mockup');
  assert.equal(card.project, 'demo');
  const html = readFileSync(join(hub, 'demo', r.id, 'index.html'), 'utf8');
  assert.match(html, /<title>Checkout v2<\/title>/);
  assert.match(html, /name="viewport"/);
  assert.match(o.out, /First artifact for this project/);
  const r2 = cmdNew(parseArgs(['mockup', 'Checkout v2']), { root: proj, env, out: sink(), now, run: g });
  assert.equal(r2.id, '2026-12-08-checkout-v2-2');
});

test('new: an unknown kind lists the ten and exits 2', () => {
  const { proj, env } = setup();
  const o = sink();
  assert.equal(cmdNew(parseArgs(['poster', 'x']), { root: proj, env, out: o }).code, 2);
  assert.match(
    o.errText,
    /report, prototype, mockup, deck, one-pager, sketch, creative, brand, release, kickoff/
  );
});

test('every kind template passes check with no warnings', () => {
  const { proj, env } = setup();
  for (const kind of [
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
  ]) {
    cmdNew(parseArgs([kind, `A ${kind}`]), { root: proj, env, out: sink(), run: g });
  }
  const o = sink();
  assert.equal(main(['check'], { root: proj, env, out: o }).code, 0);
  assert.match(o.out, /^ok · 10 artifact\(s\)\n$/);
});

test('publish: checks, renders, marks current, supersedes, commits only its paths and pushes', () => {
  const { hub, remote, proj, env } = setup();
  const now = new Date(2026, 11, 8, 10);
  const a = cmdNew(parseArgs(['mockup', 'Checkout v2']), { root: proj, env, out: sink(), now, run: g });
  writeFileSync(join(hub, 'unrelated.txt'), 'not mine'); // must not be committed
  const p1 = cmdPublish(parseArgs([a.id]), { root: proj, env, out: sink(), now, run: g, ...okBrowser });
  assert.equal(p1.code, 0);
  assert.deepEqual(p1.steps, ['card ok', '390 px ok', 'thumb']);
  assert.ok(existsSync(join(hub, 'demo', a.id, 'thumb.png')));
  const b = cmdNew(parseArgs(['mockup', 'Checkout v3', '--supersedes', a.id]), {
    root: proj,
    env,
    out: sink(),
    now,
    run: g,
  });
  const p2 = cmdPublish(parseArgs([b.id]), { root: proj, env, out: sink(), now, run: g, ...okBrowser });
  assert.equal(p2.code, 0);
  const statusOf = (id) => JSON.parse(readFileSync(join(hub, 'demo', id, 'artifact.json'), 'utf8')).status;
  assert.equal(statusOf(a.id), 'superseded');
  assert.equal(statusOf(b.id), 'current');
  const files = g(remote, 'log', '--name-only', '--format=', 'main').stdout.split('\n').filter(Boolean);
  assert.ok(
    files.every((f) => f.startsWith('demo/')),
    `only demo/ paths pushed, got ${files}`
  );
  assert.ok(!files.includes('unrelated.txt'));
  assert.match(
    g(hub, 'status', '--porcelain', '--', 'unrelated.txt').stdout,
    /^\?\? unrelated\.txt/,
    'never staged either'
  );
  assert.match(
    g(remote, 'log', '-1', '--format=%s', 'main').stdout,
    /demo: Checkout v3 \(artifact publish\)/
  );
});

test('publish: an overflowing page is refused with its width', () => {
  const { proj, env } = setup();
  const a = cmdNew(parseArgs(['report', 'Wide']), { root: proj, env, out: sink(), run: g });
  const o = sink();
  const r = cmdPublish(parseArgs([a.id]), {
    root: proj,
    env,
    out: o,
    run: g,
    chrome: '/fake',
    measure: () => ({ ok: true, width: 640, client: 360, overflow: 280 }),
    shot: okBrowser.shot,
  });
  assert.equal(r.code, 1);
  assert.match(o.errText, /640px wide in a 360px screen/);
});

test('publish: no browser warns and still publishes', () => {
  const { proj, env } = setup();
  const a = cmdNew(parseArgs(['deck', 'No browser']), { root: proj, env, out: sink(), run: g });
  const o = sink();
  const r = cmdPublish(parseArgs([a.id]), { root: proj, env, out: o, run: g, chrome: null });
  assert.equal(r.code, 0);
  assert.match(o.out, /no Chrome or Chromium found/);
});

test('publish: a planted key-shaped string blocks it', () => {
  const { hub, proj, env } = setup();
  const a = cmdNew(parseArgs(['report', 'Leaky']), { root: proj, env, out: sink(), run: g });
  writeFileSync(join(hub, 'demo', a.id, 'notes.md'), 'key sk_live_ABCDEFGHIJKLMNOPQRSTUV');
  const o = sink();
  assert.equal(cmdPublish(parseArgs([a.id]), { root: proj, env, out: o, run: g, chrome: null }).code, 1);
  assert.match(o.out, /key-shaped string in notes\.md/);
});

test('publish: a rejected push pulls and retries once', () => {
  const { hub, proj, env } = setup();
  const a = cmdNew(parseArgs(['report', 'Race']), { root: proj, env, out: sink(), run: g });
  let pushes = 0;
  const run = (cwd, args) => {
    if (args[0] === 'push' && pushes++ === 0)
      return { status: 1, stdout: '', stderr: 'rejected (fetch first)' };
    return g(cwd, args);
  };
  const o = sink();
  assert.equal(cmdPublish(parseArgs([a.id]), { root: proj, env, out: o, run, chrome: null }).code, 0);
  assert.equal(pushes, 2);
  assert.match(o.out, /push rejected; pulling and trying once more/);
  assert.ok(readdirSync(join(hub, 'demo')).includes(a.id));
});

test('in-repo mode: writes under artifacts/, gitignores _private once, never runs git', () => {
  const { proj } = setup();
  const env = { GF_ARTIFACTS_HUB: 'artifacts', GF_ARTIFACTS_PROJECT: 'demo' };
  const a = cmdNew(parseArgs(['sketch', 'Local']), { root: proj, env, out: sink(), run: g });
  assert.ok(existsSync(join(proj, 'artifacts', a.id, 'artifact.json')));
  cmdNew(parseArgs(['sketch', 'Local two']), { root: proj, env, out: sink(), run: g });
  const ignore = readFileSync(join(proj, '.gitignore'), 'utf8');
  assert.equal(ignore.split('\n').filter((l) => l === 'artifacts/_private/').length, 1);
  let gitCalls = 0;
  const o = sink();
  const r = cmdPublish(parseArgs([a.id]), {
    root: proj,
    env,
    out: o,
    chrome: null,
    run: (c, args) => (gitCalls++, g(c, args)),
  });
  assert.equal(r.code, 0);
  assert.equal(gitCalls, 0);
  assert.match(o.out, /commit it with your change/);
});

test(
  'real Chrome: a template renders at 390 px without overflow and gets a thumbnail',
  { skip: process.env.GF_TEST_CHROME !== '1' || !findChrome() },
  () => {
    const { proj, env } = setup();
    const a = cmdNew(parseArgs(['report', 'Real render']), { root: proj, env, out: sink(), run: g });
    const o = sink();
    const r = cmdPublish(parseArgs([a.id, '--no-push']), { root: proj, env, out: o, run: g });
    assert.equal(r.code, 0, o.out + o.errText);
    assert.deepEqual(r.steps.slice(0, 3), ['card ok', '390 px ok', 'thumb']);
  }
);

test('publish refuses a card that supersedes an id that does not exist (cross-review)', () => {
  const { proj, env } = setup();
  const a = cmdNew(parseArgs(['report', 'Orphan', '--supersedes', '2026-01-01-ghost']), {
    root: proj,
    env,
    out: sink(),
    run: g,
  });
  const o = sink();
  assert.equal(cmdPublish(parseArgs([a.id]), { root: proj, env, out: o, run: g, chrome: null }).code, 1);
  assert.match(o.errText, /supersedes '2026-01-01-ghost'/);
});
