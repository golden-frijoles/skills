#!/usr/bin/env node
// menu.mjs — the menu (menu-and-recipes epic): what can be ordered, what this repo ordered, and whether it's wired.
//
//   frijoles-kit menu           every module by group (✓ = ordered here), and the recipes
//   frijoles-kit menu doctor    each ordered module's check: its files exist, the agent doc links it (exit 1 if not)
//
// Order with `frijoles-kit add <module…>` or `add --recipe <name>`. Zero deps.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { getKey } from './lib/config.mjs';
import { isMain } from './lib/is-main.mjs';
import { BASE, GROUPS, MODULES, RECIPES, doctor, needsText } from './lib/modules.mjs';
import { projectRoot } from './lib/project-root.mjs';

export function ordered(root) {
  const m = getKey('menu.modules', { root });
  return Array.isArray(m) ? m : [];
}

/** Pure — the menu as text. */
export function renderMenu(have, recipe) {
  const lines = [];
  for (const g of GROUPS) {
    lines.push(`${g}${g === 'Base' ? ' (always served)' : ''}`);
    for (const m of MODULES.filter((x) => x.group === g)) {
      const mark = have.includes(m.id) ? '✓' : ' ';
      const extra = [
        m.needs?.length ? `needs ${needsText(m)}` : '',
        m.upgrade ? `upgrades to ${m.upgrade}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      lines.push(`  ${mark} ${m.id.padEnd(13)} ${m.for}${extra ? ` (${extra})` : ''}`);
    }
  }
  lines.push('', `Recipes (each = ${BASE.join(' + ')} + …)${recipe ? ` · this repo: ${recipe}` : ''}`);
  for (const [k, r] of Object.entries(RECIPES))
    lines.push(`  ${k.padEnd(9)} ${r.for}: ${r.modules.join(', ')}`);
  lines.push('', 'Order: frijoles-kit add <module…>  or  frijoles-kit add --recipe <name>');
  return lines.join('\n');
}

export function main(argv, deps = {}) {
  const out = deps.out ?? { log: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
  const root = deps.root ?? projectRoot();
  const have = ordered(root);
  if (argv[0] === 'doctor') {
    if (!have.length) {
      out.log('nothing ordered yet: frijoles-kit add --recipe <name> (frijoles-kit menu lists them)\n');
      return { code: 0 };
    }
    const ap = join(root, 'AGENTS.md');
    const problems = doctor(have, {
      has: (p) => existsSync(join(root, p)),
      agentDoc: existsSync(ap) ? readFileSync(ap, 'utf8') : '',
    });
    for (const p of problems) out.log(`✗ ${p.id}: ${p.problem}\n`);
    out.log(
      problems.length
        ? `${problems.length} problem(s) in ${have.length} module(s)\n`
        : `ok · ${have.length} module(s)\n`
    );
    return { code: problems.length ? 1 : 0 };
  }
  if (argv.length && argv[0] !== '--help') {
    out.err('usage: menu | menu doctor\n');
    return { code: 2 };
  }
  out.log(`${renderMenu(have, getKey('menu.recipe', { root }))}\n`);
  return { code: 0 };
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)).code);
