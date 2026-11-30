#!/usr/bin/env node
// Converts the GitBook docs in /docs into the formats Fern, Mintlify and ReadMe read.
//
// GitBook is the source of truth: edit /docs (or GitBook), never the generated output.
// Generated (wiped and rebuilt on every run):
//   fern/docs.yml + fern/docs/synced/   -> Fern
//   mintlify/                           -> Mintlify (set the monorepo path to /mintlify)
//   readme/                             -> ReadMe (uploaded with `rdme docs upload` / `rdme changelog upload`)
//
// Included: the English docs space, Guides, and Changelog. Excluded: French and Enterprise.
// Pages marked `hidden: true` in GitBook are skipped.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GITBOOK_SITE_URL = 'https://gitbook-webinars.gitbook.io';

// Each GitBook space we publish. `urlPrefix` is where its pages live on the generated sites,
// `sitePath` is its path on the GitBook site (used to rewrite absolute GitBook links).
const SPACES = [
  { id: 'docs', dir: 'docs/syncly-documentation/en', tab: 'Documentation', urlPrefix: '', sitePath: 'syncly-documentation', defaultGroup: 'Getting started', readmeSlug: 'introduction' },
  { id: 'guides', dir: 'docs/guides', tab: 'Guides', urlPrefix: 'guides', sitePath: 'guides', defaultGroup: 'Guides', readmeSlug: 'overview' },
];
const CHANGELOG = 'docs/changelog/README.md';

const OUT = {
  fernPages: 'fern/docs/synced',
  fernDocsYml: 'fern/docs.yml',
  mintlify: 'mintlify',
  readme: 'readme',
};

const warnings = [];
const warn = (msg) => warnings.push(msg);

// ---------------------------------------------------------------------------
// Reading GitBook content
// ---------------------------------------------------------------------------

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function parseFrontmatter(src) {
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { data: {}, body: src };
  const data = {};
  const lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    let [, key, value] = kv;
    if (/^[>|]-?$/.test(value)) {
      // Folded/literal block scalar: collect the indented lines that follow.
      const parts = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(value.startsWith('>') ? ' ' : '\n');
    } else if (value === '') {
      continue; // nested map (e.g. GitBook `layout:`), not needed here
    }
    value = value.replace(/^(['"])(.*)\1$/, '$2');
    data[key] = value === 'true' ? true : value === 'false' ? false : value;
  }
  return { data, body: src.slice(m[0].length) };
}

function titleCase(s) {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Parses a GitBook SUMMARY.md into an ordered list of { title, file, group }.
function parseSummary(space) {
  const entries = [];
  let group = null;
  for (const line of read(`${space.dir}/SUMMARY.md`).split('\n')) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) { group = titleCase(heading[1].trim()); continue; }
    if (/^\*\*\*\s*$/.test(line)) { group = null; continue; }
    const item = line.match(/^\s*\*\s+\[(.+?)\]\((.+?)\)/);
    if (item) entries.push({ title: item[1], file: item[2], group: group ?? space.defaultGroup });
  }
  return entries;
}

function loadPages() {
  const pages = [];
  for (const space of SPACES) {
    for (const entry of parseSummary(space)) {
      const srcPath = path.posix.join(space.dir, entry.file);
      const { data, body } = parseFrontmatter(read(srcPath));
      if (data.hidden === true) continue;
      const base = entry.file.replace(/\.md$/, '');
      const local = path.posix.basename(base) === 'README'
        ? path.posix.join(path.posix.dirname(base), space.readmeSlug).replace(/^\.\//, '')
        : base;
      const h1 = body.match(/^#\s+(.+)$/m);
      pages.push({
        space,
        srcPath,
        navTitle: entry.title,
        title: h1 ? h1[1].trim() : entry.title,
        description: typeof data.description === 'string' ? data.description : '',
        group: entry.group,
        url: [space.urlPrefix, local].filter(Boolean).join('/'), // e.g. calendar/overview, guides/overview
        body: body.replace(/^\s*#\s+.+\n+/, ''), // drop the H1; the title comes from frontmatter
      });
    }
  }

  // ReadMe slugs are global to the project, so give pages that share a file name a group prefix.
  const counts = {};
  for (const p of pages) { const b = path.posix.basename(p.url); counts[b] = (counts[b] ?? 0) + 1; }
  for (const p of pages) {
    const b = path.posix.basename(p.url);
    p.readmeSlug = counts[b] > 1 ? `${slugify(p.group)}-${b}` : b;
  }
  return pages;
}

// ---------------------------------------------------------------------------
// GitBook -> MDX transforms
// ---------------------------------------------------------------------------

// Each target describes how to render the GitBook blocks we use.
const TARGETS = {
  fern: {
    url: (p) => `/${p.url}`,
    hint: (style, body) => {
      const tag = { info: 'Info', warning: 'Warning', danger: 'Error', success: 'Check' }[style] ?? 'Note';
      return `<${tag}>\n\n${body}\n\n</${tag}>`;
    },
    steps: (steps) => `<Steps>\n\n${steps.map((s) => `<Step title=${attr(s.title)}>\n\n${s.body}\n\n</Step>`).join('\n\n')}\n\n</Steps>`,
    cards: (cards) => `<CardGroup cols={${Math.min(cards.length, 3)}}>\n\n${cards.map((c) =>
      `<Card title=${attr(c.title)}${c.icon ? ` icon=${attr(`fa-solid fa-${c.icon}`)}` : ''}${c.href ? ` href=${attr(c.href)}` : ''}>\n${c.description}\n</Card>`).join('\n\n')}\n\n</CardGroup>`,
  },
  mintlify: {
    url: (p) => `/${p.url}`,
    hint: (style, body) => {
      const tag = { info: 'Info', warning: 'Warning', danger: 'Danger', success: 'Check' }[style] ?? 'Note';
      return `<${tag}>\n\n${body}\n\n</${tag}>`;
    },
    steps: (steps) => `<Steps>\n\n${steps.map((s) => `<Step title=${attr(s.title)}>\n\n${s.body}\n\n</Step>`).join('\n\n')}\n\n</Steps>`,
    cards: (cards) => `<CardGroup cols={${Math.min(cards.length, 3)}}>\n\n${cards.map((c) =>
      `<Card title=${attr(c.title)}${c.icon ? ` icon=${attr(c.icon)}` : ''}${c.href ? ` href=${attr(c.href)}` : ''}>\n${c.description}\n</Card>`).join('\n\n')}\n\n</CardGroup>`,
  },
  readme: {
    url: (p) => `/docs/${p.readmeSlug}`,
    // ReadMe callouts are blockquotes that start with an emoji.
    hint: (style, body) => {
      const [emoji, label] = { info: ['📘', 'Note'], warning: ['🚧', 'Warning'], danger: ['❗️', 'Important'], success: ['👍', 'Tip'] }[style] ?? ['📘', 'Note'];
      return [`> ${emoji} ${label}`, '>', ...body.split('\n').map((l) => (l ? `> ${l}` : '>'))].join('\n');
    },
    steps: (steps) => steps.map((s, i) => `### ${i + 1}. ${s.title}\n\n${s.body}`).join('\n\n'),
    cards: (cards) => cards.map((c) => `* **${c.href ? `[${c.title}](${c.href})` : c.title}**: ${c.description}`).join('\n'),
  },
};

const attr = (s) => JSON.stringify(s);

// Replaces fenced code blocks with placeholders so transforms never touch code.
function protectCode(md) {
  const blocks = [];
  const text = md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, (m) => `\u0000CODE${blocks.push(m) - 1}\u0000`);
  return { text, restore: (s) => s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => blocks[+i]) };
}

function stripHtml(s) {
  return s.replace(/<[^>]+>/g, '').replace(/:[\w-]+:/g, '').trim();
}

function convert(md, { srcPath, target, pageIndex }) {
  const t = TARGETS[target];
  const srcDir = path.posix.dirname(srcPath);
  const { text, restore } = protectCode(md);
  let out = text;

  // {% include "file" %} -> inline the included file.
  out = out.replace(/\{%\s*include\s+"(.+?)"\s*%\}/g, (_, inc) => parseFrontmatter(read(path.posix.join(srcDir, inc))).body.trim());

  // {% hint style="x" %}...{% endhint %}
  out = out.replace(/\{%\s*hint\s+style="(\w+)"\s*%\}\n?([\s\S]*?)\n?\{%\s*endhint\s*%\}/g, (_, style, body) => t.hint(style, body.trim()));

  // {% stepper %}{% step %}### Title ...{% endstep %}{% endstepper %}
  out = out.replace(/\{%\s*stepper\s*%\}([\s\S]*?)\{%\s*endstepper\s*%\}/g, (_, inner) => {
    const steps = [...inner.matchAll(/\{%\s*step\s*%\}([\s\S]*?)\{%\s*endstep\s*%\}/g)].map(([, s]) => {
      const body = s.trim();
      const h = body.match(/^#{1,6}\s+(.+)\n*/);
      return h ? { title: h[1].trim(), body: body.slice(h[0].length).trim() } : { title: '', body };
    });
    return t.steps(steps);
  });

  // GitBook card tables: <table data-view="cards">...</table>
  out = out.replace(/<table data-view="cards">([\s\S]*?)<\/table>/g, (_, table) => {
    const rows = [...(table.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? '').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((r) => r[1]);
    const cards = rows.map((row) => {
      const cells = [...row.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
      const icon = row.match(/class="fa-([\w-]+)"/)?.[1];
      const link = row.match(/<a href="(.+?)">/)?.[1];
      const texts = cells.filter((c) => !/<a |class="fa-/.test(c)).map(stripHtml).filter(Boolean);
      return {
        icon,
        title: texts[0] ?? '',
        description: texts.slice(1).join(' '),
        href: link ? resolveLink(link, { srcPath, target, pageIndex }) : undefined,
      };
    });
    return t.cards(cards);
  });

  // Markdown links: rewrite relative .md links and absolute GitBook links to the target's URLs.
  out = out.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (m, bang, label, href) => {
    if (bang) return m;
    const resolved = resolveLink(href, { srcPath, target, pageIndex });
    return resolved === null ? label : `[${label}](${resolved})`;
  });

  const leftover = out.match(/\{%[^%]*%\}/);
  if (leftover) warn(`${srcPath}: unsupported GitBook block left as-is: ${leftover[0]}`);

  return restore(out).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// Returns the target URL for a link, the link unchanged if it is external, or null if it is broken.
function resolveLink(href, { srcPath, target, pageIndex }) {
  const [file, hash = ''] = href.split('#');
  const anchor = hash ? `#${hash}` : '';
  let source = null;

  if (href.startsWith(`${GITBOOK_SITE_URL}/`)) {
    const sitePath = href.slice(GITBOOK_SITE_URL.length + 1).split('#')[0].replace(/\/$/, '');
    for (const space of SPACES) {
      if (sitePath === space.sitePath || sitePath.startsWith(`${space.sitePath}/`)) {
        const rest = sitePath.slice(space.sitePath.length + 1);
        source = path.posix.join(space.dir, rest ? `${rest}.md` : 'README.md');
      }
    }
    if (!source) return href;
  } else if (/^[a-z]+:/i.test(href) || href.startsWith('#')) {
    return href;
  } else if (href.startsWith('/broken/')) {
    warn(`${srcPath}: broken GitBook link "${href}" (already broken in GitBook) — link removed, text kept`);
    return null;
  } else if (file.endsWith('.md')) {
    source = path.posix.normalize(path.posix.join(path.posix.dirname(srcPath), file));
  } else {
    return href;
  }

  const page = pageIndex.get(source);
  if (!page) {
    warn(`${srcPath}: link to "${href}" points to a page that is missing or not published — link removed, text kept`);
    return null;
  }
  return TARGETS[target].url(page) + anchor;
}

// ---------------------------------------------------------------------------
// Changelog
// ---------------------------------------------------------------------------

function loadChangelog() {
  const { body } = parseFrontmatter(read(CHANGELOG));
  const intro = body.slice(0, body.search(/\{%\s*updates/)).replace(/^\s*#\s+.+\n+/, '').trim();
  const entries = [...body.matchAll(/\{%\s*update\s+date="([\d-]+)"\s*%\}([\s\S]*?)\{%\s*endupdate\s*%\}/g)].map(([, date, content]) => {
    const text = content.trim();
    const h = text.match(/^##\s+(.+)\n*/);
    return { date, title: h ? h[1].trim() : date, body: h ? text.slice(h[0].length).trim() : text, raw: text };
  });
  return { intro, entries };
}

// ---------------------------------------------------------------------------
// Writers
// ---------------------------------------------------------------------------

function frontmatter(obj) {
  const lines = ['---'];
  const emit = (o, indent) => {
    for (const [k, v] of Object.entries(o)) {
      if (v === undefined || v === '') continue;
      if (typeof v === 'object' && Object.values(v).every((x) => x === undefined || x === '')) continue;
      if (typeof v === 'object') { lines.push(`${indent}${k}:`); emit(v, `${indent}  `); }
      else lines.push(`${indent}${k}: ${typeof v === 'string' ? JSON.stringify(v) : v}`);
    }
  };
  emit(obj, '');
  lines.push('---', '');
  return lines.join('\n');
}

function write(rel, content) {
  const abs = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function clean(rel) {
  fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true });
}

// Groups pages in order: [{ tab, groups: [{ group, pages: [...] }] }]
function navigation(pages) {
  return SPACES.map((space) => {
    const groups = [];
    for (const p of pages.filter((p) => p.space === space)) {
      let g = groups.find((g) => g.group === p.group);
      if (!g) groups.push((g = { group: p.group, pages: [] }));
      g.pages.push(p);
    }
    return { space, groups };
  });
}

function writeFern(pages, pageIndex, changelog) {
  clean(OUT.fernPages);
  for (const p of pages) {
    write(`${OUT.fernPages}/${p.url}.mdx`,
      frontmatter({ title: p.title, subtitle: p.description, description: p.description }) + '\n' +
      convert(p.body, { srcPath: p.srcPath, target: 'fern', pageIndex }));
  }
  // Fern needs a folder named exactly `changelog`, with one dated file per entry.
  write(`${OUT.fernPages}/changelog/overview.mdx`,
    frontmatter({ title: 'Changelog' }) + '\n' + convert(changelog.intro, { srcPath: CHANGELOG, target: 'fern', pageIndex }));
  for (const e of changelog.entries) {
    write(`${OUT.fernPages}/changelog/${e.date}.mdx`, convert(e.raw, { srcPath: CHANGELOG, target: 'fern', pageIndex }));
  }

  const rel = path.posix.relative(path.posix.dirname(OUT.fernDocsYml), OUT.fernPages);
  const nav = [];
  for (const { groups } of navigation(pages)) {
    for (const g of groups) {
      // URL = section slug + page slug, so the section's slug is its pages' folder (e.g. calendar/).
      const dirs = [...new Set(g.pages.map((p) => path.posix.dirname(p.url)))];
      if (dirs.length > 1) warn(`Fern: section "${g.group}" mixes folders ${dirs.join(', ')}; using "${dirs[0]}"`);
      const dir = dirs[0] === '.' ? '' : dirs[0];
      nav.push(`  - section: ${JSON.stringify(g.group)}`, dir ? `    slug: ${dir}` : '    skip-slug: true', '    contents:');
      for (const p of g.pages) {
        nav.push(`      - page: ${JSON.stringify(p.navTitle)}`, `        path: ${rel}/${p.url}.mdx`, `        slug: ${path.posix.basename(p.url)}`);
      }
    }
  }
  const navYaml = nav.join('\n');

  write(OUT.fernDocsYml, `# yaml-language-server: $schema=https://schema.buildwithfern.dev/docs-yml.json
# GENERATED by scripts/convert-docs.mjs from the GitBook docs in /docs — edit the script, not this file.

instances:
  - url: syncly.docs.buildwithfern.com
title: Syncly | Documentation
layout:
  searchbar-placement: header
  page-width: full
  tabs-placement: header
navigation:
${navYaml}
  - changelog: ${rel}/changelog
    title: Changelog
    slug: changelog
colors:
  accent-primary:
    light: "#3895B3"
    dark: "#4EAAC8"
  background:
    light: "#FFFFFF"
    dark: "#111113"
  border:
    light: "#E5E7EB"
    dark: "#222325"
theme:
  page-actions: toolbar
  footer-nav: minimal
logo:
  dark: docs/assets/logo-dark.svg
  light: docs/assets/logo.svg
  height: 20
favicon: docs/assets/favicon.svg
redirects:
  # URLs from the Fern starter site, which the GitBook pages replaced.
  - source: "/welcome"
    destination: "/introduction"
  - source: "/guides/coming-soon"
    destination: "/guides/overview"
css:
  - styles.css
  - docs/assets/onboarding-theme.css
typography:
  headingsFont:
    name: Inter
  bodyFont:
    name: Inter
`);
}

function writeMintlify(pages, pageIndex, changelog) {
  clean(OUT.mintlify);
  for (const p of pages) {
    write(`${OUT.mintlify}/${p.url}.mdx`,
      frontmatter({ title: p.title, sidebarTitle: p.navTitle !== p.title ? p.navTitle : undefined, description: p.description }) + '\n' +
      convert(p.body, { srcPath: p.srcPath, target: 'mintlify', pageIndex }));
  }
  write(`${OUT.mintlify}/changelog.mdx`,
    frontmatter({ title: 'Changelog', rss: true }) + '\n' +
    convert(changelog.intro, { srcPath: CHANGELOG, target: 'mintlify', pageIndex }) + '\n' +
    changelog.entries.map((e) =>
      `<Update label=${attr(e.date)}>\n\n${convert(e.raw, { srcPath: CHANGELOG, target: 'mintlify', pageIndex }).trim()}\n\n</Update>`,
    ).join('\n\n') + '\n');

  for (const asset of ['logo.svg', 'logo-dark.svg', 'favicon.svg']) {
    fs.mkdirSync(path.join(ROOT, OUT.mintlify, 'images'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'fern/docs/assets', asset), path.join(ROOT, OUT.mintlify, 'images', asset));
  }

  const docsJson = {
    $schema: 'https://mintlify.com/docs.json',
    theme: 'mint',
    name: 'Syncly',
    colors: { primary: '#4EAAC8', light: '#4EAAC8', dark: '#4EAAC8' },
    logo: { light: '/images/logo.svg', dark: '/images/logo-dark.svg' },
    favicon: '/images/favicon.svg',
    navigation: {
      tabs: [
        ...navigation(pages).map(({ space, groups }) => ({
          tab: space.tab,
          groups: groups.map((g) => ({ group: g.group, pages: g.pages.map((p) => p.url) })),
        })),
        { tab: 'Changelog', groups: [{ group: 'Changelog', pages: ['changelog'] }] },
      ],
    },
  };
  write(`${OUT.mintlify}/docs.json`, JSON.stringify(docsJson, null, 2) + '\n');
}

function writeReadme(pages, pageIndex, changelog) {
  clean(OUT.readme);
  for (const { groups } of navigation(pages)) {
    for (const g of groups) {
      g.pages.forEach((p, position) => {
        write(`${OUT.readme}/docs/${slugify(g.group)}/${p.readmeSlug}.md`,
          frontmatter({ title: p.title, content: { excerpt: p.description || undefined }, slug: p.readmeSlug, category: { uri: slugify(g.group) }, position }) + '\n' +
          convert(p.body, { srcPath: p.srcPath, target: 'readme', pageIndex }));
      });
    }
  }
  for (const e of changelog.entries) {
    write(`${OUT.readme}/changelog/${e.date}-${slugify(e.title)}.md`,
      frontmatter({ title: e.title }) + '\n' + convert(e.body, { srcPath: CHANGELOG, target: 'readme', pageIndex }));
  }
  write(`${OUT.readme}/README.md`, generatedReadme('ReadMe'));
}

function generatedReadme(tool) {
  return `# Generated — do not edit\n\nThis folder is generated for ${tool} by \`scripts/convert-docs.mjs\` from the GitBook docs in \`/docs\`.\nEdit the pages in GitBook (or \`/docs\`), then run \`npm run docs:convert\`.\n`;
}

// ---------------------------------------------------------------------------

const pages = loadPages();
const pageIndex = new Map(pages.map((p) => [p.srcPath, p]));
const changelog = loadChangelog();

writeFern(pages, pageIndex, changelog);
writeMintlify(pages, pageIndex, changelog);
writeReadme(pages, pageIndex, changelog);

const unique = [...new Set(warnings)];
console.log(`Converted ${pages.length} pages and ${changelog.entries.length} changelog entries for Fern, Mintlify and ReadMe.`);
if (unique.length) {
  console.log(`\n${unique.length} warning(s):`);
  for (const w of unique) console.log(`  - ${w}`);
}
