// modules.mjs — the menu (menu-and-recipes epic): the framework as modules an agent orders, and recipes that bundle them.
//
// Each module has one shape: what it's for, when to order it, the files it writes (written only when missing), what it
// needs, what it upgrades to, and a doctor check. A module either writes files (`files`), runs an existing kit command
// (`run`), or points at a skill that does the work (`skill`). The order is recorded in golden-frijoles.config.json as
// `menu.recipe` and `menu.modules`, so the next agent can see what was chosen.
//
// Zero deps. Pure: the CLIs (add.mjs, menu.mjs) do the writing.

export const GROUPS = Object.freeze(['Base', 'Plan', 'Think', 'Learn', 'Measure · Operate · Assure']);

const SLICES = `# Slices

One slice = one shippable piece. Keep the status line current; the next agent starts here.
When this outgrows a list (several agents, sprints, a board), upgrade: \`frijoles-kit add plan-epics\` turns each slice into a seed.

## Slice 1 — <title>
- **Goal:** <the outcome, in one sentence>
- **Inputs:** <what it needs>
- **Deliverables:** <what ships>
- **Acceptance:** <how you know it works>
- **Status:** not started
`;

const DECISIONS = `# Decisions

One line per decision, with why. Number them (D1, D2…) and never renumber; a later decision may supersede an earlier one
("D7 supersedes D3").

- **D1 · <decision>.** <why, in one line> (<date>)
`;

const RETROS_README = `# Retros

One file per retro: \`retros/YYYY-MM-DD-topic.md\`, **checklist first** (what to do next time), then what happened. Read the
checklists before repeating something that has bitten before.
`;

const PROGRESS = `# Progress

## Where we are
<one paragraph: what works today, what is half-done>

## Next
1. <the next concrete step>

## Watch out
- <anything the next agent would trip on>
`;

const DOCS = {
  'docs/VISION.md': '# Vision\n\n<the mission, the promises, what this is not>\n',
  'docs/PERSONAS.md': '# Personas\n\n<who it is for, the jobs they hire it for, ranked>\n',
  'docs/DESIGN.md': '# Design\n\n<the design system: type, colour, components, the rules>\n',
  'docs/VOICE.md': '# Voice\n\n<how it talks: words to use, words never to use>\n',
  'docs/UX.md': '# UX\n\n<the main flows, screen by screen>\n',
};

const AGENTS = `# Agent index

## What is this?
<one paragraph: what the project is, who it is for, how it runs>

## Read first
| File | Why |
|---|---|
| \`project.json\` | the project card: names, URLs, repos, where env lives |

## Rules
1. <the rules that cannot be violated>
`;

/** The modules, in menu order. `links`: names AGENTS.md should mention once the module is ordered (doctor checks). */
export const MODULES = Object.freeze([
  {
    id: 'card',
    group: 'Base',
    label: 'Project card',
    for: 'one project.json: id, names, URLs, admin URLs, repos, contacts, VM tenant, where env lives',
    run: ['card', 'init'],
    writes: ['project.json'],
    base: true,
  },
  {
    id: 'agent-doc',
    group: 'Base',
    label: 'Agent doc',
    for: 'AGENTS.md with the read-first table and the rules; CLAUDE.md is just @AGENTS.md',
    files: { 'AGENTS.md': AGENTS, 'CLAUDE.md': '@AGENTS.md\n' },
    base: true,
  },
  {
    id: 'artifacts',
    group: 'Base',
    label: 'Artifacts',
    for: 'the rule that every mockup, report or deck goes to the artifacts hub with a card',
    run: ['artifact', 'rule'],
    writes: [],
    needs: ['agent-doc'],
    links: ['frijoles-kit artifact new'],
    base: true,
  },
  {
    id: 'plan-lite',
    group: 'Plan',
    label: 'Slices',
    for: 'one SLICES.md: goal · inputs · deliverables · acceptance per slice, plus a status line',
    files: { 'Roadmap/SLICES.md': SLICES },
    upgrade: 'plan-epics',
    links: ['Roadmap/SLICES.md'],
  },
  {
    id: 'plan-epics',
    group: 'Plan',
    label: 'Epics',
    for: 'Roadmap domains, epics and sprints with the frontmatter contract, the ideas funnel, refine as the front door',
    run: ['init'],
    writes: ['Roadmap/README.md'],
    needs: ['card'],
  },
  {
    id: 'board',
    group: 'Plan',
    label: 'Board',
    for: 'the build-order board, build view and owed ledger, once 2+ agents build in parallel',
    skill: 'refine (the board comes with plan-epics; regenerate with build-order)',
    needs: ['plan-epics'],
  },
  {
    id: 'strategy',
    group: 'Think',
    label: 'Strategy',
    for: 'cold read, PMF narrative, North Star and inputs, riskiest assumption, in Roadmap/00-strategy/',
    skill: 'strategy',
  },
  {
    id: 'decisions',
    group: 'Think',
    label: 'Decisions',
    for: 'DECISIONS.md: D1, D2… one line plus why, superseding allowed',
    files: { 'DECISIONS.md': DECISIONS },
    links: ['DECISIONS.md'],
  },
  {
    id: 'docs-product',
    group: 'Think',
    label: 'Docs set',
    for: 'VISION · PERSONAS · DESIGN · VOICE · UX stubs for a consumer product',
    files: DOCS,
    links: ['docs/VISION.md'],
  },
  {
    id: 'retros',
    group: 'Learn',
    label: 'Retros',
    for: 'retros/YYYY-MM-DD-topic.md, checklist first, linked from the agent doc',
    files: { 'retros/README.md': RETROS_README },
    upgrade: 'learnings',
    links: ['retros/'],
  },
  {
    id: 'learnings',
    group: 'Learn',
    label: 'Learnings',
    for: 'LEARNINGS.md promoted from retros at epic close',
    skill: 'refine (epic close promotes to Roadmap/LEARNINGS.md)',
    needs: [['retros', 'plan-epics']], // retros or epics
  },
  {
    id: 'handoff',
    group: 'Learn',
    label: 'Handoff',
    for: 'PROGRESS.md: where we are and what is next, for repos without epics',
    files: { 'PROGRESS.md': PROGRESS },
    links: ['PROGRESS.md'],
  },
  {
    id: 'tally',
    group: 'Measure · Operate · Assure',
    label: 'Tally',
    for: "Tally's t.js snippet, goals and a sites.json entry from the card",
    skill:
      "tally's Settings → Install on a page (the sites.json entry follows the card: tally scripts/cards-to-sites.py)",
    needs: ['card'],
  },
  {
    id: 'engine',
    group: 'Measure · Operate · Assure',
    label: 'Growth engine',
    for: 'the Golden Frijoles SDK: flags, TARS, A/B, North Star sync, for products with members',
    skill: 'setup (frijoles login, then the SDK)',
    needs: ['strategy'],
  },
  {
    id: 'tenant',
    group: 'Measure · Operate · Assure',
    label: 'VM tenant',
    for: 'the shared VM contract: deploy/oci/, caps, health, backup unit, site file, ONCALL.json',
    skill: "the VM owner's tenant contract (TENANTS.md)",
    needs: ['card'],
  },
  {
    id: 'smoke',
    group: 'Measure · Operate · Assure',
    label: 'Smoke',
    for: 'a real-browser check with a screenshot and a JSON report',
    skill: 'smoke',
  },
  {
    id: 'review',
    group: 'Measure · Operate · Assure',
    label: 'Review',
    for: 'the fresh verifier and semantic lint on PRs',
    skill: 'the verifier agent (golden-frijoles:verifier)',
    needs: ['plan-epics'],
  },
  {
    id: 'report',
    group: 'Measure · Operate · Assure',
    label: 'Report',
    for: 'standup, weekly recap, the PMO packet to Telegram/Slack',
    skill: 'report',
    needs: [['plan-lite', 'plan-epics']], // any one plan
  },
]);

export const BASE = Object.freeze(MODULES.filter((m) => m.base).map((m) => m.id));

/** Recipes: set menus taken from projects that already work. The base is always included. */
export const RECIPES = Object.freeze({
  weekend: { for: 'a build to try an idea', modules: ['plan-lite', 'handoff', 'tally'] },
  site: {
    for: 'a static site or a data pipeline',
    modules: ['plan-lite', 'decisions', 'docs-product', 'tally'],
  },
  campaign: {
    for: 'a landing page and go-to-market pushes',
    modules: ['strategy', 'retros', 'tally', 'report'],
  },
  ops: {
    for: 'an internal tool or a service on the VM',
    modules: ['decisions', 'retros', 'tenant', 'smoke'],
  },
  game: {
    for: 'a game with seasons and players',
    modules: ['strategy', 'plan-epics', 'retros', 'tally', 'smoke'],
  },
  product: {
    for: 'members, money and several agents',
    modules: ['strategy', 'plan-epics', 'board', 'learnings', 'engine', 'tenant', 'review', 'report'],
  },
});

export const byId = (id) => MODULES.find((m) => m.id === id) ?? null;

/** Pure — a recipe's full module list: the base first, then its own, no duplicates. */
export function recipeModules(name) {
  const r = RECIPES[name];
  if (!r) return null;
  return [...new Set([...BASE, ...r.modules])];
}

/**
 * Pure — modules plus everything they need, in menu order. A need is an id, or a list meaning "any one of these": it is
 * met by whichever is already ordered (so `product`'s plan-epics satisfies report, and no slices plan is added), else
 * by the first. `have` = modules this repo already ordered. Unknown ids are returned in `unknown`.
 */
export function resolve(ids, have = []) {
  const want = new Set();
  const unknown = [];
  for (const id of ids) byId(id) ? want.add(id) : unknown.push(id);
  const met = (n) => want.has(n) || have.includes(n);
  for (let changed = true; changed;) {
    changed = false;
    for (const id of [...want])
      for (const need of byId(id).needs ?? []) {
        const options = Array.isArray(need) ? need : [need];
        if (options.some(met)) continue;
        want.add(options[0]);
        changed = true;
      }
  }
  return { modules: MODULES.filter((m) => want.has(m.id)).map((m) => m.id), unknown };
}

/** Pure — a module's needs as text ("plan-lite or plan-epics"). */
export const needsText = (m) =>
  (m.needs ?? []).map((n) => (Array.isArray(n) ? n.join(' or ') : n)).join(', ');

/** Pure — what a module writes (its files, or the file its command writes). */
export function writesOf(m) {
  return m.files ? Object.keys(m.files) : (m.writes ?? []);
}

/**
 * Pure — doctor: for each ordered module, its files must exist and the agent doc must mention what it links.
 * `has(path)` and `agentDoc` (the text of AGENTS.md, or '') are injected. Returns [{ id, problem }].
 */
export function doctor(ordered, { has, agentDoc = '' }) {
  const out = [];
  for (const id of ordered) {
    const m = byId(id);
    if (!m) {
      out.push({ id, problem: 'not on the menu (renamed or removed?)' });
      continue;
    }
    for (const f of writesOf(m))
      if (!has(f)) out.push({ id, problem: `${f} is missing: frijoles-kit add ${id}` });
    if ((m.links ?? []).length && !agentDoc) {
      out.push({
        id,
        problem: 'ordered, but there is no AGENTS.md to link it from: frijoles-kit add agent-doc',
      });
      continue;
    }
    for (const l of m.links ?? [])
      if (!agentDoc.includes(l))
        out.push({
          id,
          problem: `ordered, but AGENTS.md never mentions ${l}: link it so the next agent reads it`,
        });
  }
  return out;
}

/** Pure — the slices in a SLICES.md: [{ n, title, body }], from `## Slice N — title` headings. */
export function parseSlices(text) {
  const out = [];
  const re = /^## Slice (\d+)\s*[—-]\s*(.+)$/gm;
  const heads = [...String(text).matchAll(re)];
  heads.forEach((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : text.length;
    out.push({ n: Number(m[1]), title: m[2].trim(), body: text.slice(m.index + m[0].length, end).trim() });
  });
  return out.filter((s) => s.title && !/^<.*>$/.test(s.title));
}

/** Pure — a slug from a title (lowercase, ascii, dashes). */
export function slugOf(title) {
  return String(title)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Pure — a seed slug for each slice: its title's slug, `slice-<n>` when that is empty, `-2`, `-3`… on a collision. */
export function seedSlugs(slices, taken = new Set()) {
  const used = new Set(taken);
  return slices.map((s) => {
    const base = slugOf(s.title) || `slice-${s.n}`;
    let slug = base;
    for (let k = 2; used.has(slug); k++) slug = `${base}-${k}`;
    used.add(slug);
    return slug;
  });
}

/** Pure — a raw seed for one slice (the upgrade from plan-lite to plan-epics). */
export function seedFor(slice, today, slug = slugOf(slice.title) || `slice-${slice.n}`) {
  return `---
title: ${JSON.stringify(slice.title)}
slug: ${slug}
status: raw
type: feature
risk: low
epic: null
updated: ${today}
intent_ask: proxy
---

# ${slice.title}

From Roadmap/SLICES.md (slice ${slice.n}), on the upgrade to epics. Refine it into a pitch before it is funded.

${slice.body}
`;
}
