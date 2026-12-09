# Agent guide: clipscout

Read [docs/SPEC.md](docs/SPEC.md) first, then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Change flow (spec-driven)

1. Find or add the requirement in `docs/SPEC.md`.
2. Write the test. 3. Implement the minimum. 4. `npm run check` must pass; bump the version.
3. Update the README (public, in English) if user-visible behaviour changes.

## Commands

```bash
npm run check                  # lint + format + tests
npm run e2e                    # end-to-end walkthroughs in Chromium (e2e/correr, < 10 min)
./desplegar.sh --simular       # what a deploy would do (checks + all tests)
```

**Target:** this machine by default; if the app runs on another server, a `.desplegar.env` (not
versioned) with `CLIPSCOUT_REMOTO=user@host` makes Docker, the data backup and the post-deploy key
lookup run there over SSH (data at the same absolute path as this repo).

**Deploying: `./desplegar.sh` is the ONLY way** (never `docker compose up -d --build` by hand). It
blocks if unit tests, lint, format or `e2e/correr` fail, backs up `data/` first, keeps the previous
image as `clipscout:anterior` (`./desplegar.sh --volver`) and checks the live instance read-only
(`e2e/tras-desplegar`). A screen or flow that changes needs its walkthrough in `e2e/recorridos/`.

## Rules

- Before redeploying, make sure no search or crawl is running.
- No `innerHTML` in `public/`. Constants belong in `src/config/`. New strings go in both `es.js` and `en.js`.
- Code comments are in Spanish and explain why.
- Everything tracked stays generic: example domains only, no real site names, nothing that hints at what anyone uses it for. `data/` and site extensions stay out of git.
- A protocol change means updating `docs/CREW.md` and all three apps together.
