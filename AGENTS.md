# dinukasal.github.io — dinuka.blog

Personal site of Dinuka Salwathura: one long static homepage plus a `research/`
section of field-report articles. Astro static build, deployed to GitHub Pages.

## Hard rule: no private project details on the site

This site is public. **Never publish information about projects that live on the
host computer unless explicitly asked.** That includes repo names, product names,
customer names, env-var names, host paths, ports, secrets, URLs and traffic
figures of non-public/work projects.

What that looks like in practice:

- Write workloads generically: "a Next.js 15.5.18 web application", "a backend
  compose stack (MongoDB, Redis, Bun API)" — not `pricemark.io`, `pola`,
  `welandapola`, `price-index-nextjs`, etc.
- Redact instead of quoting: "a required secret", "a host data directory" rather
  than `SOMETHING_API_KEY`, `/data/app`.
- Benchmarks, field reports and numbers are fine; identifying the employer or
  private codebase is not. Public open-source repos (`dinukasal/*` listed on the
  homepage) are the exception — they are already public.
- When unsure, ask before publishing; default to the generic form.

## Stack

- Astro 7 (`output: static`), **no UI framework, no Tailwind** — hand-written CSS
  in `public/style.css`, plain JS in `public/theme.js` (theme toggle).
- Content collection `research` = Markdown files in `src/content/research/*.md`.
- `@astrojs/sitemap`; `src/lib/github.ts` fetches stars/views at build time.
- Zero test suite, zero linter. Don't create one unless asked.

## Commands

```sh
npm run dev      # astro dev
npm run build    # astro build -> dist/
npm run preview  # astro preview
```

Node/npm only (no bun lockfile). `npm ci` works from `package-lock.json`.

## Layout

| Path | Purpose |
|---|---|
| `src/pages/index.astro` | The whole homepage: profile, experience, open-source cards, research list |
| `src/pages/research/[slug].astro` | Renders a research post through `src/layouts/Research.astro` |
| `src/pages/research/[slug].md.ts` | Serves the post body as `text/markdown` (the "Markdown source" link) |
| `src/layouts/Research.astro` | Post shell: `og:url` = `https://dinuka.blog/research/<slug>.html`, nav, footer |
| `src/content.config.ts` | Zod schema for the `research` collection |
| `src/lib/github.ts` | Build-time GitHub API stats; fails soft to `null` |
| `astro.config.mjs` | Site config, `build.format: 'file'`, sitemap `serialize`, `rehypeLegacy` |
| `public/` | `style.css`, `theme.js`, `CNAME`, `robots.txt`, images |
| `.github/workflows/deploy.yml` | Deploy to GitHub Pages on push to **`master`**, daily 03:17 UTC rebuild, manual dispatch |

## Conventions that will bite if ignored

- **URLs keep `.html`.** `build.format: 'file'` means `research/foo.md` →
  `/research/foo.html`. The sitemap `serialize` re-adds `.html`; internal links
  must be written as `research/foo.html`, not `./foo` or `/research/foo`.
- **Frontmatter is validated.** Every research post needs `title`, `description`,
  `ogTitle`, `ogDescription` (all strings, all required). Optional `ids:` picks
  the heading-slug algorithm: default is Python-Markdown style (`foo_bar`
  duplicates get `_1`), `ids: pandoc` gives pandoc/dash style. Don't change
  `ids` on an existing post — it breaks inbound `#anchors`.
- `rehypeLegacy` in `astro.config.mjs` injects heading ids and wraps every
  `<table>` in `<div class="table-wrap">`. Don't add a slug plugin or wrap tables
  by hand; it'll double up.
- No syntax highlighting (`syntaxHighlight: false`) and `smartypants: false` —
  code blocks stay verbatim, don't introduce `---` → em-dash surprises.
- `og:url` is hardcoded to the production domain, so posts render absolute
  canonical links even in `dev`.

## Adding a research post

1. Create `src/content/research/<slug>.md` with the four required frontmatter
   fields plus a `# H1`, abstract, and `*Test date: …*` line matching the
   existing five posts.
2. Add a card/link to it in the research list in `src/pages/index.astro`
   (anchor href `research/<slug>.html`).
3. `npm run build` — catch schema errors and dead `.md.ts` routes locally.
4. Commit and push to **`master`** (not `main`). GitHub Actions builds and
   deploys; live in ~1–2 min at https://dinuka.blog.

## Deploying

Push to `master` = deploy. Always ship when a change is done (the site is
static and the workflow is cheap); don't stop at "build passes". Never use
`main` — the workflow triggers on `master` only.

`REPO_STATS_TOKEN` (fine-grained PAT with push access to the listed repos) is
required for view counts; without it `src/lib/github.ts` silently omits the
views badge. Stars work with the default `GITHUB_TOKEN`.

## Gotchas

- Repo name is `dinukasal.github.io` but the custom domain is `dinuka.blog`
  (`public/CNAME`); don't "fix" links back to `dinukasal.github.io`.
- `dist/` and `.astro/` are generated and gitignored — never edit or commit them.
- Content is committed as written by the author (long-form research prose).
  Preserve voice and claims; don't "improve" copy or numbers unless asked.
