# Syncly

Syncly's docs are written in **GitBook**, which syncs them to `/docs`. The same docs are converted for Fern, Mintlify and ReadMe so they can be compared side by side.

| Tool | Folder | How it syncs |
|---|---|---|
| GitBook (source of truth) | `docs/` (config: `docs/gitbook-docs.yaml`) | GitBook Git Sync |
| Fern | `fern/docs.yml`, `fern/docs/synced/` | `.github/workflows/publish-docs.yml` runs `fern generate --docs` |
| Mintlify | `mintlify/` (config: `mintlify/docs.json`) | Mintlify GitHub app, monorepo path `/mintlify` |
| ReadMe | `readme/docs/`, `readme/changelog/` | `.github/workflows/readme-sync.yml` runs `rdme docs upload` and `rdme changelog upload` |

Only the English docs, Guides and Changelog are converted. French and Enterprise are GitBook-only.

## Edit the docs

Edit in GitBook (or in `docs/`). Never edit `fern/docs.yml`, `fern/docs/synced/`, `mintlify/` or `readme/` by hand: they are rebuilt from `docs/` by

```bash
npm run docs:convert
```

On each push to `main` that changes `docs/`, `.github/workflows/convert-docs.yml` runs the conversion and commits the result.

The script (`scripts/convert-docs.mjs`) reads each space's `SUMMARY.md` for the page order, skips pages marked `hidden: true`, and converts GitBook blocks (hints, steppers, card tables, includes, changelog updates) and links into each tool's format. It prints a warning for each link it can't resolve.

## Preview locally

```bash
cd fern && npx fern-api docs dev    # Fern
cd mintlify && npx mint dev         # Mintlify
npx rdme docs upload ./readme/docs --dry-run --key=<README_API_KEY>   # ReadMe
```
