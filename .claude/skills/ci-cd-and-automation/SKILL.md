---
name: ci-cd-and-automation
description: Use when setting up or debugging CI workflows, GitHub Actions, Vercel build settings, preview deployments, release checks or rollbacks for Sploot, Monet, Soar and Soar2.
license: MIT
---

# Check and deliver the right build

Start at [package.json](../../../package.json) and [vercel.json](../../../vercel.json). Identify the failing commit, job, working directory and first failed command. Compare the runner's Node version, lockfiles and available fixtures with a clean checkout.

## Choose checks by target

Run from the repository root. Install with `npm ci`. The root has named tests instead of a single `npm test`.

| Target | Commands | What to check |
| --- | --- | --- |
| Viewer library | `npm run typecheck` and `npm run test:loaders` | The loader suite builds `dist/`, including the package and declarations. |
| Sploot and Monet scene loading | `npm run test:scenes` | Install the matching Playwright Chromium first. This test runs local Vite servers. |
| Soar | `npm ci --prefix soar` then `npm test --prefix soar` | The game has its own lockfile and test suite. |
| Soar2 | `npm ci --prefix soar` then `npm test --prefix soar2` | The [browser test](../../../soar2/test.mjs) uses shared Soar dependencies and Chrome. Set `CHROME_PATH` for a custom executable. |
| Website | `npm run build:demo` | Vite builds the demo, Monet and both editions of Soar under `demo-dist/`. The command installs Soar dependencies itself. |

For site changes, reproduce the hosting build and check each entry point in a fresh checkout.

```sh
set -eu
npm ci
npm run build:demo
for page in index.html monet/index.html soar/index.html soar2/index.html; do
  test -s "demo-dist/$page" || { echo "Missing $page" >&2; exit 1; }
done
```

## Configure the pipeline

- Run fast checks before expensive builds. Cache npm downloads using the relevant lockfiles. Isolate jobs that reinstall dependencies or write to the same output directory.
- Give PR checks read-only repository access. Keep deploy credentials out of untrusted builds and production data out of test fixtures. Scope any deployment credentials to the environment that needs them.
- For a new service, test migrations on a disposable database and exercise a request against it. Keep those jobs separate from the static site build.
- On failure, preserve the first useful error and sanitized artifacts. Reproduce the failing command and rerun it after the fix. Report which checks actually ran.

## Verify the release

Check whether Vercel's Git integration already creates a preview for this commit before adding a deploy step. Match the preview to the commit SHA. Confirm the changed route and its assets load under the deployed base path. A successful HTML response alone can hide missing JS or a fallback page.

For an authorized production release, identify the last healthy deployment first. Compare errors and latency after rollout with the previous version. If a rollback is needed, check that the previous version can still read current data before restoring it. Verify the affected route again after recovery.
