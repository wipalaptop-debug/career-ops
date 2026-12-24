# Career Ops Cloudflare Deployment — Handoff Record (2026-12-24)

This file documents the production Cloudflare deployment that is live and working. A desktop/local AI agent working on this repo should read this before changing deployment files.

## Live endpoints

- Primary custom domain: https://jobboard.download (custom domain attached to Worker `career-ops`, environment `production`; SSL/DNS managed by Cloudflare).
- Workers.dev URL: https://career-ops.empowerment-florida.workers.dev
- Public health check: `/api/health` (excluded from Basic Auth and proxy host guard via `proxy.ts` matcher).

## Cloudflare account and Worker

- Cloudflare account ID: `063546005c3fe79cae44eaafe2658dd1` (Workers Paid plan enabled 2026-12-23 to enable Containers).
- Worker name: `career-ops` (`workers_dev: true`, `keep_vars: true` in `wrangler.jsonc`).
- Git integration: `wipalaptop-debug/career-ops` (Cloudflare Workers and Pages GitHub App installed with access to `career-ops` only).
  - Production branch: `cloudflare-deployment` (branch includes `["cloudflare-deployment"]`).
  - Build command: none (Dockerfile builds Next.js).
  - Deploy command: `npx wrangler deploy`.
  - Root directory: `/` (repo root).
  - Build variable: `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`.
  - Preview builds disabled in build settings; pushes to `cloudflare-deployment` trigger production builds via GitHub webhook.

## Container runtime and R2 storage

- Container class: `CareerOpsContainer` (Durable Object, SQLite-backed, single named instance `"production"`), image `Dockerfile.cloudflare`.
- Instance size: `standard-1` (0.5 vCPU, 4 GiB RAM, 8 GB ephemeral disk), `scheduling_policy: durable_object`.
- R2 bucket: `career-ops-data`. R2 Account API token `career-ops-r2-data` (Object Read & Write, scoped to `career-ops-data` only) provides S3 credentials for `tigrisfs`.
- Mount: `tigrisfs` mounts `career-ops-data` at `/mnt/r2`; app data root is `CAREER_OPS_DATA_DIR=/mnt/r2/career-ops`. `container-start` runs a write/rename/read/lock smoke probe before starting Next.js on port `10000`.

## Authentication and environment variables

- Basic Auth is enforced in `web/src/proxy.ts` using `CAREER_OPS_AUTH_USERNAME` (`glenn`) and `CAREER_OPS_AUTH_PASSWORD`.
- Secrets stored in Cloudflare Worker Settings (NOT in this repo): `CAREER_OPS_AUTH_PASSWORD`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
- Plain runtime variables set in Cloudflare dashboard: `R2_ACCOUNT_ID`, `CAREER_OPS_WEB_ALLOWED_HOSTS` = `jobboard.download,www.jobboard.download,career-ops.empowerment-florida.workers.dev` (also `CAREER_OPS_AUTH_USERNAME` and `R2_BUCKET_NAME` in `wrangler.jsonc` vars).

## Important code fix made during deployment

`cloudflare/worker.js` previously set `url.host = "container"` before `getTcpPort().fetch()`. Cloudflare's container TCP fetch derives the HTTP `Host` header from `url.host`, so Career Ops received `Host: container` and `proxy.ts` rejected every page with `403 this host is not allowed`. Fixed so `url.host = requestHost(request)` (plus `x-forwarded-host` header). Commit `cba4aba` on `cloudflare-deployment`.

## Verification results (2026-12-24)

- `GET /api/health` → `200` `{"ok":true}`
- `GET /` without credentials → `401` with `WWW-Authenticate: Basic realm="Career Ops"`
- `GET /` with Basic Auth → `200` HTML (`<title>career-ops — official web experience</title>`)
- `GET /pipeline` with Basic Auth → `200`

## Operational notes for agents

- Do NOT commit real passwords, R2 secret keys, or AI API keys to this repo (it is public).
- Users should type `https://jobboard.download` directly into a browser tab or use a bookmark. `origin-guard.mjs` intentionally rejects `Sec-Fetch-Site: cross-site` or `same-site` navigations (`cross-origin request refused`). Only `same-origin` and `none` pass.
- Container sleeps after 6 hours of inactivity; next request triggers cold start and health polling (may take 1–2 minutes). Image or container env changes restart the container via `environmentFingerprint`.
- Optional AI secrets `GEMINI_API_KEY` and `OPENROUTER_API_KEY` are forwarded by `cloudflare/environment.mjs` when set as Worker secrets; neither was set at handoff time. Without them, manual tracking/browsing/PDF work, while AI evaluation/tailoring needs keys.
- R2 FUSE filesystem is not full local-disk POSIX. Keep independent backups and test report/PDF generation across restarts.
- To change password or add API keys: Cloudflare dashboard → Workers & Pages → `career-ops` → Settings → Variables and Secrets (Production), then redeploy.
