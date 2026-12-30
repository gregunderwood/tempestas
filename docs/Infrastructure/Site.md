# Site

## What it is

The product site at [tempestas.ca](https://tempestas.ca): what tempestas is, and how-tos for people
who use it. It is a static site, built with [Astro](https://astro.build) and
[Starlight](https://starlight.astro.build) and served by GitHub Pages. These docs are for people
working on the code; the site is for everyone else.

## Key files

- [../../apps/site/src/pages/index.astro](../../apps/site/src/pages/index.astro) — the home page
- [../../apps/site/src/content/docs/how-to/](../../apps/site/src/content/docs/how-to/) — the how-tos, one Markdown file each; the sidebar lists them by itself
- [../../apps/site/src/lib/cold-night.ts](../../apps/site/src/lib/cold-night.ts) — the night the home page's chart draws, from the pumphouse's frost setpoints
- [../../apps/site/scripts/check-links.mjs](../../apps/site/scripts/check-links.mjs) — fails the build on an internal link that goes nowhere
- [../../.github/workflows/site.yml](../../.github/workflows/site.yml) — publishes the site
- [../../tools/site-showcase-app.sh](../../tools/site-showcase-app.sh) — serves the built site for `ptah screenshots`

## How it works

```bash
npx nx serve site     # http://localhost:4321, reloading as you edit
npx nx build site     # apps/site/dist, with every internal link checked
```

- **It has its own `package.json` and lockfile**, as `infra/hub` does, so none of its packages reach
  the controller's. Its targets install them when they are missing.
- **A merge to `main` that touches `apps/site` publishes it.** It carries no release and reaches no
  controller, so it does not wait for a version tag.
- **The address is a repository setting**, under Settings, Pages. GitHub ignores a `CNAME` file when a
  workflow publishes.
- **It loads nothing from anyone else**: its font is bundled, and it has no tracker, form or cookie.

## Writing for it

- **Say no more than the code does.** Check a claim about relays, failures or safe positions against
  [Safety](../Safety.md) and the code. Name what does not work yet.
- **Describe the latest release**, not what `main` has and no release carries.
- **Follow a how-to as written before merging it**, from its first step.
- **Call tempestas source available**, never open source.
- **Its screenshots come from the simulator**, never a real site, and say so.

## Pitfalls

- **Astro drops the space between text and a link that starts the next line.** End the line with
  `{' '}` in an `.astro` file. Markdown is not affected.

## When to update this file

- The site moves host or address, or gains anything that is not static
- How it is built or published changes
