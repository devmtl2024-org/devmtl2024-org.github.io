# /dev/mtl website

Pre-requisites:

- Install [node.js](https://nodejs.org/en/)
- Enable yarn with `corepack enable`

You should be able to run `yarn --version` and see the version that matches the one in `package.json`.

## Run the website locally

First, make sure to install the dependencies: `yarn install`

Then, run the website: `yarn dev`

## Cloudflare hosting

The production site has used Cloudflare Workers Static Assets since December 5, 2026. `main` deploys through Workers Builds. GitHub Pages is no longer the origin.

`cloudflare.config.ts` selects the /dev/mtl account
(`29354cd7722980e1d0a1a723c2e8df5b`, `devmontreal.conf@gmail.com`). The production
Worker is `devmtl2024-org-github-io`, serving `www.dev-mtl.ca` and `dev-mtl.ca`. Each branch gets
a native Cloudflare Preview under that same Worker, with its own URL. Preview
uploads do not change production domains.

The existing Vite build produces `dist`. The CLI deploys that directory directly,
so the Cloudflare Vite plugin and a framework upgrade are unnecessary. Cloudflare's
SPA routing serves `index.html` for direct navigation to React routes, including
`/schedule`, `/speaker/:name`, and `/scan`. A generated `404.html` and GitHub's
`CNAME` file are no longer needed.

### Validate and deploy

Use the latest Node.js 22 LTS patch release and the project's pinned Yarn version:

```bash
yarn install --immutable
yarn typecheck
yarn lint
yarn test --run
yarn deploy:check
```

`deploy:check` builds the site and validates a Cloudflare deployment without
uploading files or requiring credentials.

### Workers Builds and pull request previews

Cloudflare builds and deploys the repository directly. The GitHub Actions
deployment workflow has been removed. All checks run inside Workers Builds before
Cloudflare publishes production or updates a branch Preview.

The /dev/mtl account connects `devmtl2024-org/devmtl2024-org.github.io` to the
`devmtl2024-org-github-io` Worker. Its `workers.dev` subdomain is
`devmontreal-conf`. These settings are applied under Settings > Build:

| Setting               | Value                                                          |
| --------------------- | -------------------------------------------------------------- |
| Production branch     | `main`                                                         |
| Root directory        | Repository root                                                |
| Build command         | `corepack enable && yarn install --immutable && yarn build:ci` |
| Deploy command        | `yarn cf deploy ./dist`                                        |
| Preview command       | `yarn cf previews deploy ./dist`                               |
| Preview branch builds | Enabled for non-production branches                            |
| Node.js version       | `22` (also pinned in `.node-version`)                          |
| Yarn version          | `3.6.3` (pinned in `package.json` and `.yarnrc.yml`)           |

Set the build variable `SKIP_DEPENDENCY_INSTALL=1`, since the build command
performs an explicit immutable install. Use the build token managed by Cloudflare. No Cloudflare secret needs to be stored
in GitHub, and local CLI authentication is unnecessary for automatic builds.
These repository connection, branch, and command settings live in Cloudflare
Workers Builds, not in `cloudflare.config.ts`. They must be applied to the account;
editing this repository alone does not activate automatic deployments.

`yarn build:ci` runs type checking, lint, tests, the Vite build, and a production
deployment dry run. Only after those checks pass does Cloudflare run the deploy
command for `main`, or the Preview command for a non-production branch. Both
commands reuse `dist`, so the site is built once. The CLI detects the branch name
from Workers Builds and updates that branch's native Preview. Enable the GitHub
integration's PR comments to make the Preview URL available in the PR.

The Worker name stays `devmtl2024-org-github-io` for both production and Previews. `isPreview` in
`cloudflare.config.ts` selects the Preview configuration; a separate Worker named
`dev-mtl-preview` is not created. The `cf` Preview command reports the URL back to
Workers Builds.

The initial bootstrap deployment has finished. Keep the production deploy command
as shown in the table, without `--mode bootstrap`. Bootstrap mode deliberately
omits custom domains and is only for initializing a new deployment before cutover.

If you need to deploy a branch Preview from your machine, authenticate the CLI
with the /dev/mtl identity (`yarn cf auth login`) and run `yarn deploy:preview`.
The Codex plugin's connection does not authenticate the CLI.

Test the returned Preview URL: navigate directly to `/schedule`, `/speakers/2026`,
`/speaker/david-guida`, and `/scan`, refresh each route, and check images, language
switching, and browser errors. Each new push updates the branch Preview, while
pushes to `main` update production after the checks pass.

### Domains and recovery

Both `www.dev-mtl.ca` and `dev-mtl.ca` are attached to
`devmtl2024-org-github-io` as Worker custom domains. Cloudflare manages their DNS
and HTTPS certificates. A zone Redirect Rule sends apex-domain requests and HTTP
requests to `https://www.dev-mtl.ca`, preserving paths and query strings.
The rule is named `Canonical website hostname`; it is managed in Cloudflare,
separately from the Worker configuration.

The pre-cutover DNS, build configuration, and ruleset inventory are backed up
locally in `.cloudflare/backups/before-cutover-20261205.json` (gitignored).
Mail and unrelated DNS records were preserved. The old GitHub Pages deployment
workflow is removed. The Pages setting still needs to be disabled by a repository
administrator: the connected GitHub App can read it, but its DELETE request is
rejected with HTTP 403 (Resource not accessible by integration).

To roll back the hosting migration, pause automatic production deployments in
Workers Builds, remove the Worker's custom-domain associations and the canonical
redirect rule, and restore the saved web DNS records. The previous apex used
`185.199.108.153`, `185.199.109.153`, `185.199.110.153`, and `185.199.111.153`;
`www` was a proxied CNAME to `devmtl2024-org.github.io`.
Restore the GitHub Pages workflow, `CNAME`, and SPA fallback from commit `1b561ce`,
re-enable GitHub Pages, and publish a successful Pages build before directing
traffic back to GitHub. Reverting DNS alone is insufficient after Pages is disabled.

References: [static assets](https://developers.cloudflare.com/workers/static-assets/),
[SPA routing](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/),
[custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/),
[Cloudflare CLI deployments](https://developers.cloudflare.com/cf/projects/),
[Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/),
[branch Previews](https://developers.cloudflare.com/workers/previews/).
