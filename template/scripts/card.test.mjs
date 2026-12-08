// card.test.mjs — the project card (project-card S1.1–S1.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sealedEnv } from './artifact.mjs';
import { cmdCheck, cmdInit, cmdPublish } from './card.mjs';
import {
  blankCard,
  envWhere,
  merge,
  repoFromRemote,
  siteFor,
  split,
  tenantFor,
  validate,
} from './lib/project-card.mjs';

const g = (cwd, ...rest) => {
  const args = Array.isArray(rest[0]) ? rest[0] : rest; // pushHub passes one array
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
const sink = () => {
  const o = { out: '', errText: '' };
  o.log = (s) => (o.out += s);
  o.err = (s) => (o.errText += s);
  return o;
};
const fakeGit = (remote) => (_cwd, args) =>
  args[0] === 'remote' ? { status: 0, stdout: remote, stderr: '' } : g(_cwd, ...args);

test('validate: a good card passes; each kind of mistake is named', () => {
  const c = blankCard('shop', 'Shop');
  c.urls.public.push({ label: 'Site', url: 'https://shop.example' });
  c.repos.push({ repo: 'me/shop' });
  assert.deepEqual(validate(c), []);
  const bad = {
    ...blankCard('../x', ''),
    repos: [{ repo: 'nope' }],
    env: [{ where: 'Vercel', value: 'x' }],
    urls: { public: [{ label: '', url: 'ftp://x' }] },
  };
  const p = validate(bad).join('\n');
  for (const want of [
    'id must be the Tally id',
    'name is missing',
    'owner/name',
    'never values',
    'needs a label',
    'http(s) url',
  ])
    assert.match(p, new RegExp(want.replace(/[()]/g, '\\$&')));
  assert.match(validate({ ...c, summary: 'sk_live_ABCDEFGHIJKLMNOPQRSTUV' }).join(), /key-shaped/);
});

test('a public repo keeps admin URLs and contacts out of the committed file; merge brings them back for the hub', () => {
  const c = blankCard('shop', 'Shop');
  c.urls.admin.push({ label: 'Admin', url: 'https://admin.shop.example' });
  c.contacts.push({ label: 'Support', value: 'hola@shop.example' });
  assert.equal(validate(c, { publicRepo: true }).length, 2);
  const { pub, priv } = split(c);
  assert.deepEqual(validate(pub, { publicRepo: true }), []);
  const back = merge(pub, priv);
  assert.deepEqual(back.urls.admin, c.urls.admin);
  assert.deepEqual(back.contacts, c.contacts);
  assert.deepEqual(merge(back, priv).contacts.length, 1, 'merging twice adds nothing');
});

test('the generator reads git, Tally and TENANTS: folder-named Tally repos, the tenant row, env homes', () => {
  assert.equal(repoFromRemote('git@github.com:acme/Corner-Shop-App.git'), 'acme/Corner-Shop-App');
  assert.equal(repoFromRemote('https://github.com/a/b'), 'a/b');
  const sites = {
    _doc: 'x',
    cornershop: {
      name: 'Corner Shop',
      url: 'https://cornershop.example',
      repo: 'corner-shop-app',
      tenant: 'corner',
    },
  };
  assert.equal(siteFor(sites, 'corner-shop-app').id, 'cornershop');
  const md =
    '| **Corner Shop** | `acme/Corner-Shop-App` (`infra/oci/`) | `/opt/corner` |\n| **analytics** (x) | `~/dobby/analytics` (local repo) | |';
  assert.equal(tenantFor(md, { repo: 'acme/Corner-Shop-App' }), 'Corner Shop');
  assert.equal(tenantFor(md, { folder: 'analytics' }), 'analytics');
  const has = (p) => ['.env.example', 'wrangler.toml'].includes(p);
  assert.deepEqual(
    envWhere(has).map((e) => e.where),
    ['.env.example', 'Cloudflare']
  );
});

test('init writes project.json + the gitignored private file; it never overwrites; check passes', () => {
  const base = mkdtempSync(join(tmpdir(), 'gf-card-'));
  const root = join(base, 'corner-shop-app');
  mkdirSync(join(base, 'analytics'), { recursive: true });
  mkdirSync(root);
  spawnSync('git', ['init', '-q', root], { env: sealedEnv() });
  writeFileSync(
    join(base, 'analytics', 'sites.json'),
    JSON.stringify({
      cornershop: {
        name: 'Corner Shop',
        url: 'https://cornershop.example',
        repo: 'corner-shop-app',
        tenant: 'corner',
      },
    })
  );
  writeFileSync(join(root, '.env.example'), 'A=\n');
  const o = sink();
  const deps = {
    root,
    env: { GF_TALLY_SITES: join(base, 'analytics', 'sites.json') },
    out: o,
    run: fakeGit('git@github.com:me/Corner-Shop-App.git'),
    isPublic: () => false,
  };
  assert.equal(cmdInit({ flags: {} }, deps).code, 0, o.errText);
  const card = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  assert.equal(card.id, 'cornershop');
  assert.equal(card.tenant, 'corner');
  assert.deepEqual(card.repos[0].repo, 'me/Corner-Shop-App');
  assert.equal(card.urls.public[0].url, 'https://cornershop.example');
  assert.ok(existsSync(join(root, 'project.private.json')));
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /^project\.private\.json$/m);
  assert.equal(cmdInit({ flags: {} }, { ...deps, out: sink() }).code, 1, 'never overwrites without --force');
  assert.equal(cmdCheck({}, { ...deps, out: sink() }).code, 0);
});

test('publish writes <id>/project.json in the hub (merged), pushes only that path, and an unchanged card is a no-op', () => {
  const base = mkdtempSync(join(tmpdir(), 'gf-card-pub-'));
  const remote = join(base, 'remote.git');
  const hub = join(base, 'hub');
  const root = join(base, 'shop');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: sealedEnv() });
  spawnSync('git', ['init', '-q', '-b', 'main', hub], { env: sealedEnv() });
  g(hub, 'commit', '-q', '--allow-empty', '-m', 'init');
  g(hub, 'remote', 'add', 'origin', remote);
  g(hub, 'push', '-q', '-u', 'origin', 'main');
  mkdirSync(root);
  const c = blankCard('shop', 'Shop');
  c.repos.push({ repo: 'me/shop' });
  writeFileSync(join(root, 'project.json'), JSON.stringify(c));
  writeFileSync(
    join(root, 'project.private.json'),
    JSON.stringify({
      urls: { admin: [{ label: 'Admin', url: 'https://admin.shop.example' }] },
      contacts: [{ label: 'Support', value: 'hola@shop.example' }],
    })
  );
  writeFileSync(join(hub, 'unrelated.txt'), 'not mine');
  const deps = {
    root,
    env: { GF_ARTIFACTS_HUB: hub, GF_ARTIFACTS_PROJECT: 'shop' },
    run: g,
    isPublic: () => true,
  };
  const o = sink();
  assert.equal(cmdPublish({ flags: {} }, { ...deps, out: o }).code, 0, o.errText + o.out);
  const pushed = JSON.parse(g(remote, 'show', 'main:shop/project.json').stdout);
  assert.equal(
    pushed.urls.admin[0].url,
    'https://admin.shop.example',
    'the private half reaches the private hub'
  );
  assert.equal(pushed.contacts[0].value, 'hola@shop.example');
  assert.match(g(hub, 'status', '--porcelain', '--', 'unrelated.txt').stdout, /^\?\? unrelated\.txt/);
  assert.equal(cmdPublish({ flags: {} }, { ...deps, out: sink() }).unchanged, true);
});

test('publish refuses a card that fails check, and an in-repo artifacts folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'gf-card-bad-'));
  writeFileSync(
    join(root, 'project.json'),
    JSON.stringify({
      ...blankCard('shop', 'Shop'),
      urls: { public: [], admin: [{ label: 'A', url: 'https://a.example' }] },
    })
  );
  const o = sink();
  assert.equal(
    cmdPublish(
      { flags: {} },
      { root, env: { GF_ARTIFACTS_HUB: 'artifacts' }, out: o, run: g, isPublic: () => true }
    ).code,
    1
  );
  assert.match(o.out, /this repo is public: move urls\.admin/);
  const ok = mkdtempSync(join(tmpdir(), 'gf-card-inrepo-'));
  writeFileSync(join(ok, 'project.json'), JSON.stringify(blankCard('shop', 'Shop')));
  const o2 = sink();
  assert.equal(
    cmdPublish(
      { flags: {} },
      { root: ok, env: { GF_ARTIFACTS_HUB: 'artifacts' }, out: o2, run: g, isPublic: () => false }
    ).code,
    1
  );
  assert.match(o2.errText, /shared hub/);
});

test('check fails closed when it cannot tell whether the repo is public (verifier, #482)', () => {
  const root = mkdtempSync(join(tmpdir(), 'gf-card-unknown-'));
  const c = blankCard('shop', 'Shop');
  c.contacts.push({ label: 'Support', value: 'hola@shop.example' });
  writeFileSync(join(root, 'project.json'), JSON.stringify(c));
  const o = sink();
  assert.equal(cmdCheck({}, { root, out: o, isPublic: () => null }).code, 1);
  assert.match(o.out, /move contacts/);
});

test('publish pushes a card the remote does not have yet, even when the working tree already matches (verifier, #482)', () => {
  const base = mkdtempSync(join(tmpdir(), 'gf-card-strand-'));
  const remote = join(base, 'remote.git');
  const hub = join(base, 'hub');
  const root = join(base, 'shop');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: sealedEnv() });
  spawnSync('git', ['init', '-q', '-b', 'main', hub], { env: sealedEnv() });
  g(hub, 'commit', '-q', '--allow-empty', '-m', 'init');
  g(hub, 'remote', 'add', 'origin', remote);
  g(hub, 'push', '-q', '-u', 'origin', 'main');
  mkdirSync(root);
  writeFileSync(join(root, 'project.json'), JSON.stringify(blankCard('shop', 'Shop')));
  const deps = {
    root,
    env: { GF_ARTIFACTS_HUB: hub, GF_ARTIFACTS_PROJECT: 'shop' },
    run: g,
    isPublic: () => false,
  };
  assert.equal(cmdPublish({ flags: { 'no-push': true } }, { ...deps, out: sink() }).code, 0);
  assert.notEqual(g(remote, 'show', 'main:shop/project.json').status, 0, 'not on the remote yet');
  const again = cmdPublish({ flags: {} }, { ...deps, out: sink() });
  assert.notEqual(again.unchanged, true);
  assert.equal(g(remote, 'show', 'main:shop/project.json').status, 0, 'the second run pushed it');
  assert.equal(cmdPublish({ flags: {} }, { ...deps, out: sink() }).unchanged, true);
});
