// Builds site/public/docs/** from the fragments in site/docs/*.html. No dependencies:
//   node site/build-docs.mjs
// Each fragment starts with <!-- title: ... --> and <!-- description: ... --> and an <h1>.
// <h2 id="..."> headings feed the "On this page" list.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'https://github.com/bnap00/kagaz';

const PAGES = [
  { slug: '', file: 'index', nav: 'Getting started', icon: 'rocket-launch' },
  { slug: 'install', nav: 'Install and hosting', icon: 'cloud' },
  { slug: 'configuration', nav: 'Configuration', icon: 'gear-six' },
  { slug: 'using', nav: 'Using Kagaz', icon: 'folder-simple' },
  { slug: 'printing', nav: 'Printing and locked PDFs', icon: 'printer' },
  { slug: '2fa-codes', nav: '2FA backup codes', icon: 'key' },
  { slug: 'ai-assistants', nav: 'AI assistants (MCP)', icon: 'robot' },
  { slug: 'backups', nav: 'Backups and recovery', icon: 'lifebuoy' },
  { slug: 'security', nav: 'Security', icon: 'shield-check' },
];

const icon = (name) => `<svg class="icon"><use href="/assets/icons.svg#${name}" /></svg>`;
const href = (p) => `/docs/${p.slug ? `${p.slug}/` : ''}`;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

for (const [i, page] of PAGES.entries()) {
  const file = `${page.file ?? page.slug}.html`;
  const src = readFileSync(path.join(root, 'docs', file), 'utf8');
  const title = src.match(/<!--\s*title:\s*(.+?)\s*-->/)?.[1] ?? page.nav;
  const description = src.match(/<!--\s*description:\s*(.+?)\s*-->/)?.[1] ?? '';
  const body = src.replace(/<!--\s*(title|description):.*?-->\s*/g, '').trim();
  const toc = [...body.matchAll(/<h2 id="([^"]+)">(.*?)<\/h2>/g)].map(([, id, text]) => ({ id, text: text.replace(/<[^>]+>/g, '') }));
  const links = (cls) =>
    PAGES.map((p) => `<li><a href="${href(p)}"${p === page ? ' aria-current="page"' : ''}>${cls ? icon(p.icon) : ''}${p.nav}</a></li>`).join('\n          ');
  const prev = PAGES[i - 1];
  const next = PAGES[i + 1];
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${esc(title)} · Kagaz docs</title>
  <meta name="description" content="${esc(description)}" />
  <meta name="theme-color" content="#f3f4f6" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#101216" media="(prefers-color-scheme: dark)" />
  <link rel="canonical" href="https://kagaz.bnap.dev${href(page)}" />
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <link rel="preload" href="/assets/fonts/geist.woff2" as="font" type="font/woff2" crossorigin />
  <meta property="og:title" content="${esc(title)} · Kagaz docs" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="https://kagaz.bnap.dev/assets/og.png" />
  <link rel="stylesheet" href="/assets/site.css" />
</head>
<body class="docs-page">
  <a class="skip" href="#main">Skip to content</a>
  <header class="nav" id="nav">
    <div class="wrap">
      <a class="brand" href="/"><img src="/icon.svg" alt="" width="28" height="28" />Kagaz</a>
      <nav class="nav-links" aria-label="Main">
        <a href="/#features">Features</a>
        <a href="/#assistants">AI assistants</a>
        <a href="/#hosting">Hosting</a>
        <a href="/docs/" aria-current="page">Docs</a>
      </nav>
      <div class="nav-end">
        <a class="gh-link" href="${REPO}">${icon('github-logo')}<span>GitHub</span></a>
        <button class="btn btn-ghost btn-sm icon-btn menu-btn" type="button" aria-label="Menu" aria-expanded="false" aria-controls="nav">${icon('list')}</button>
      </div>
    </div>
  </header>
  <div class="wrap docs">
    <aside class="sidebar" aria-label="Documentation">
      <h4>Documentation</h4>
      <ul>
          ${links(true)}
      </ul>
    </aside>
    <main class="prose" id="main">
      <details class="docs-menu">
        <summary>${icon('book-open-text')}${page.nav}</summary>
        <ul>
          ${links(false)}
        </ul>
      </details>
${body}
      <nav class="pager" aria-label="Previous and next">
        ${prev ? `<a class="prev" href="${href(prev)}"><small>Previous</small><span>${prev.nav}</span></a>` : ''}
        ${next ? `<a class="next" href="${href(next)}"><small>Next</small><span>${next.nav}</span></a>` : ''}
      </nav>
      <p class="edit-link"><a href="${REPO}/blob/main/site/docs/${file}">Edit this page on GitHub</a></p>
    </main>
    ${toc.length ? `<nav class="toc" aria-label="On this page">
      <h4>On this page</h4>
      <ul>
        ${toc.map((t) => `<li><a href="#${t.id}">${t.text}</a></li>`).join('\n        ')}
      </ul>
    </nav>` : ''}
  </div>
  <footer class="footer">
    <div class="wrap">
      <a class="brand" href="/"><img src="/icon.svg" alt="" width="24" height="24" />Kagaz</a>
      <span>MIT licensed. Made for households and small businesses that keep the paperwork.</span>
      <nav aria-label="Footer"><a href="/docs/">Docs</a><a href="/docs/security/">Security</a><a href="${REPO}">GitHub</a></nav>
    </div>
  </footer>
  <script src="/assets/site.js" defer></script>
</body>
</html>
`;
  const outDir = path.join(root, 'public', 'docs', page.slug);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'index.html'), html);
  console.log('built', href(page));
}
