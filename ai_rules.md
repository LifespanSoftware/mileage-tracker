# AI agent rules

Project-specific rules for AI agents (Claude, Codex, etc.) working on this repo.

## Versioning

- **Increase the version number once on every calendar day that changes are
  made.** The first change of the day bumps it; a day with changes never ends
  without a bump.
- **Only once per day**, even if there are multiple changes that day, and
  even across multiple commits or PRs landing that day.
- If the version has already been bumped today, fold any further same-day
  changes into that day's `CHANGELOG.md` entry instead of bumping again.
- A bump means updating the version everywhere it appears, so they all
  match: the root, `client/`, `server/` and `e2e/` `package.json` files, the version
  badge and the `/api/health` example in `README.md`, and a new dated entry
  in `CHANGELOG.md` (moving what was under `[Unreleased]` into it).

## Every feature has an automatic check

- A new feature ships with a check that proves it works, in the same pull request. Nobody ticks anything off, so a feature
  with no check is one nobody will notice breaking.
  - What the server does: add it to `CHECKS` in `server/src/feature-checks.js`. The live app runs these every night and after an
    update, and `server/test/feature-checks.test.mjs` runs them on every change.
  - What happens on the phone (PDFs, the receipt scanner, screens): `e2e/app.test.mjs`.
- When a change makes a check out of date, put the check right in the same pull request. Never delete or loosen one to get green.
- Don't write `### Try it` lists in `CHANGELOG.md`. The older ones stay as they are.
