import { DurableObject } from "cloudflare:workers";
import {
  containerEnvironment,
  environmentFingerprint,
  missingEnvironment,
  requestHost,
} from "./environment.mjs";

const APPLICATION_PORT = 10000;
const INACTIVITY_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const SHUTDOWN_GRACE_MS = 20 * 1000;
const DERIVED_HOST_KEY = "derived-public-host";

export class CareerOpsContainer extends DurableObject {
  starting;

  constructor(ctx, env) {
    super(ctx, env);
    if (!ctx.container) throw new Error("No container is configured for Career Ops");
    if (ctx.container.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
    }
  }

  async fetch(request) {
    // A cold start is shared by every concurrent request to this one named object.
    this.starting ??= this.prepare(request).finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    // The container listens on plain HTTP, but Career Ops' proxy must still see
    // the real public Host for its same-origin and public-host checks.
    // getTcpPort derives the HTTP Host header from the request URL's host, so
    // keep the public hostname in url.host rather than a placeholder host.
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = requestHost(request);
    const forwarded = new Request(url, request);
    forwarded.headers.set("host", requestHost(request));
    forwarded.headers.set("x-forwarded-host", requestHost(request));
    return this.ctx.container.getTcpPort(APPLICATION_PORT).fetch(forwarded);
  }

  async prepare(request) {
    const container = this.ctx.container;
    const allowedHosts = await this.allowedHosts(request);
    const env = containerEnvironment(this.env, allowedHosts);
    const fingerprint = await environmentFingerprint(env);
    const desiredImage = container.images.base;

    if (container.running) {
      const current = await container.inspect();
      const imageChanged = current?.image && current.image !== desiredImage;
      const configurationChanged = current && current.labels?.config !== fingerprint;
      if (imageChanged || configurationChanged) {
        await this.stopForReplacement(container);
      }
    }

    if (!container.running) {
      container.start({
        image: desiredImage,
        instance: "standard-1",
        enableInternet: true,
        env,
        labels: { config: fingerprint },
      });
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    await this.waitForHealth(container);
  }

  async allowedHosts(request) {
    const configured = this.env.CAREER_OPS_WEB_ALLOWED_HOSTS?.trim();
    if (configured) return configured;

    // workers.dev subdomains are assigned by Cloudflare. Pin the first real
    // public hostname so the app's existing Host allowlist remains enforced.
    // Additional/custom hostnames must be configured explicitly.
    const derived = await this.ctx.storage.get(DERIVED_HOST_KEY);
    if (derived) return derived;
    const host = requestHost(request);
    await this.ctx.storage.put(DERIVED_HOST_KEY, host);
    return host;
  }

  async stopForReplacement(container) {
    container.signal(15);
    const stopped = container.monitor().catch(() => undefined);
    await Promise.race([stopped, scheduler.wait(SHUTDOWN_GRACE_MS)]);
    if (container.running) {
      await container.destroy("Replacing the Career Ops image or runtime configuration");
    }
  }

  async waitForHealth(container) {
    const port = container.getTcpPort(APPLICATION_PORT);
    let lastError;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const response = await port.fetch("http://container/api/health", {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error(`Health check returned ${response.status}`);
        return;
      } catch (error) {
        lastError = error;
        await scheduler.wait(200);
      }
    }
    throw new Error("Career Ops did not become ready on port 10000", { cause: lastError });
  }
}

export default {
  async fetch(request, env) {
    const missing = missingEnvironment(env);
    if (missing.length > 0) {
      return Response.json(
        {
          error: "Career Ops is not configured yet. Add the required Worker variables and secrets.",
          missing,
        },
        { status: 503 },
      );
    }

    try {
      return await env.CAREER_OPS_CONTAINER.getByName("production").fetch(request);
    } catch (error) {
      console.error("Career Ops container request failed", error instanceof Error ? error.message : String(error));
      return Response.json(
        { error: "Career Ops is starting or temporarily unavailable. Retry shortly." },
        { status: 503, headers: { "Retry-After": "5" } },
      );
    }
  },
};
