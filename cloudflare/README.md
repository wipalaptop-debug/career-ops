# Career Ops on Cloudflare

This branch runs the existing Career Ops Next.js/Node.js application on **Cloudflare Containers**. It does not convert the application to a limited Worker runtime: child processes, Playwright, PDF generation, and the existing file-based data contract remain inside the container.

## Architecture

- One Worker routes every request to one Durable Object named `production` and therefore one writable application container.
- The container uses Node.js 22 and the Playwright image already tested by this deployment branch.
- Before forwarding traffic, the Durable Object polls the application's public `/api/health` route.
- The original request path, query, and public `Host` header are preserved so Career Ops' existing origin and hostname guards still run.
- Basic Authentication is mandatory. The Worker refuses to start the container when either authentication setting is missing.
- R2 is mounted read-write at `/mnt/r2`; Career Ops keeps its canonical files under `/mnt/r2/career-ops` through `CAREER_OPS_DATA_DIR`.
- Startup tests create, rename, read, lock, and delete a small probe on the mount. A failed probe prevents the application from becoming ready.
- Changes to the image, authentication, R2 credentials, or forwarded settings trigger a controlled container replacement. The container stops after six hours of inactivity and starts again on the next request.

**Storage caveat:** Cloudflare's R2 FUSE support does not provide local-disk performance or complete POSIX semantics. The startup probe checks only the basic operations Career Ops needs most often. Test status changes, report generation, PDF generation, and a restart with sample data before uploading real CVs or personal documents. Keep an independent backup. The container is intentionally single-instance; do not route additional names to writable containers sharing the same bucket.

Background processes do not keep a Cloudflare container awake by themselves. Long unattended jobs can be stopped after the inactivity timeout even though the interactive application restarts on demand. Career Ops still never submits an application automatically.

## Costs and prerequisites

Containers require the **Workers Paid** plan; R2 storage and operations, Workers, Durable Objects, container runtime, logs, and container egress can incur charges. Review the current [Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/) and [R2 pricing](https://developers.cloudflare.com/r2/pricing/) in the dashboard before approving deployment. The configured `standard-1` instance has 0.5 vCPU, 4 GiB memory, and 8 GB ephemeral disk.

Create these resources in the correct Cloudflare account:

1. An R2 bucket named `career-ops-data` (or change `R2_BUCKET_NAME` in `wrangler.jsonc`).
2. An R2 API token scoped to that bucket with **Object Read & Write** permission. Its Access Key ID and Secret Access Key become Worker secrets. A read-only token is insufficient.

## Deploy through GitHub and the Cloudflare dashboard

1. In **Workers & Pages**, create a Worker by importing the GitHub repository `wipalaptop-debug/career-ops`.
2. Select the `cloudflare-deployment` branch as the **production branch**.
3. Use these build settings:
   - **Root directory:** leave empty (repository root)
   - **Build command:** leave empty; `Dockerfile.cloudflare` builds the Next.js application
   - **Deploy command:** `npx wrangler deploy`
   - **Build variable:** `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` (the production image already contains Chromium)
4. Do not rely on ordinary non-production Version URLs. Workers containing Durable Objects/Containers do not receive them. Production builds use the full deploy command above.
5. Under the Worker's **Settings → Variables and Secrets**, add the following **runtime** values, not just build values:

| Name | Type | Value |
| --- | --- | --- |
| `R2_ACCOUNT_ID` | Text | The Cloudflare account ID that owns the R2 bucket |
| `CAREER_OPS_AUTH_PASSWORD` | Secret | A new, strong production password; do not reuse the temporary preview password |
| `AWS_ACCESS_KEY_ID` | Secret | Access Key ID from the bucket-scoped R2 token |
| `AWS_SECRET_ACCESS_KEY` | Secret | Secret Access Key from the bucket-scoped R2 token |
| `CAREER_OPS_WEB_ALLOWED_HOSTS` | Text, recommended | The real `career-ops.<subdomain>.workers.dev` hostname, without `https://` |

`CAREER_OPS_AUTH_USERNAME` defaults to `glenn`, and `R2_BUCKET_NAME` defaults to `career-ops-data` in `wrangler.jsonc`. `keep_vars` preserves runtime text variables added in the dashboard on later deployments; secrets are preserved separately.

If `CAREER_OPS_WEB_ALLOWED_HOSTS` is omitted, the Durable Object pins the first real public hostname it receives. Before using another hostname or a custom domain, set this variable to every allowed hostname, separated by commas, and deploy again so the container picks up the change. Do not enable `CAREER_OPS_WEB_TRUST_REQUEST_HOST`.

Optional `GEMINI_API_KEY` and `OPENROUTER_API_KEY` secrets are forwarded to the container when configured. `CAREER_OPS_ALLOWED_ORIGINS` is also forwarded, but is normally unnecessary for browser use on the same public hostname.

6. Deploy and inspect both the Workers Builds log and container logs. The first request can take longer while the image, R2 mount, and Next.js server start.

## Verify the deployment

Replace the hostname with the actual deployed Worker URL:

```bash
# Public readiness endpoint: expect HTTP 200 and {"ok":true}
curl -i https://career-ops.YOUR-SUBDOMAIN.workers.dev/api/health

# Without credentials: expect HTTP 401, not the dashboard
curl -i https://career-ops.YOUR-SUBDOMAIN.workers.dev/

# curl prompts for the password without placing it in shell history: expect HTTP 200
curl --user glenn -i https://career-ops.YOUR-SUBDOMAIN.workers.dev/
```

Then sign in through the browser and test with sample data: onboarding, a tracker/status write, report generation, PDF generation, and persistence after the container has stopped and restarted. Check the R2 bucket for the persisted files. Do not treat a successful Worker build alone as proof that the container is healthy.

## Optional CLI route

With Node.js 22.19 or later, `npx wrangler login` opens Cloudflare's browser OAuth flow. Do not paste account passwords or API tokens into chat. After signing in locally:

```bash
npm install
npx wrangler deploy --dry-run --containers-rollout=none
npx wrangler deploy
npx wrangler secret put CAREER_OPS_AUTH_PASSWORD
npx wrangler secret put AWS_ACCESS_KEY_ID
npx wrangler secret put AWS_SECRET_ACCESS_KEY
```

Set `R2_ACCOUNT_ID` and `CAREER_OPS_WEB_ALLOWED_HOSTS` in `wrangler.jsonc` if using the CLI as the source of truth, or retain them as dashboard runtime variables with `keep_vars` enabled.
