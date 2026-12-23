import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  containerEnvironment,
  environmentFingerprint,
  missingEnvironment,
  requestHost,
} from "../cloudflare/environment.mjs";

const completeEnvironment = {
  R2_ACCOUNT_ID: "account-id",
  R2_BUCKET_NAME: "career-ops-data",
  AWS_ACCESS_KEY_ID: "access-key",
  AWS_SECRET_ACCESS_KEY: "secret-key",
  CAREER_OPS_AUTH_USERNAME: "glenn",
  CAREER_OPS_AUTH_PASSWORD: "production-password",
};

test("Cloudflare startup requires authentication and read-write R2 credentials", () => {
  assert.deepEqual(missingEnvironment({}), [
    "R2_ACCOUNT_ID",
    "R2_BUCKET_NAME",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "CAREER_OPS_AUTH_USERNAME",
    "CAREER_OPS_AUTH_PASSWORD",
  ]);
  assert.deepEqual(missingEnvironment(completeEnvironment), []);
  assert.deepEqual(missingEnvironment({ ...completeEnvironment, CAREER_OPS_AUTH_PASSWORD: "  " }), [
    "CAREER_OPS_AUTH_PASSWORD",
  ]);
});

test("container environment preserves safeguards and forwards only supported optional settings", () => {
  const env = containerEnvironment(
    {
      ...completeEnvironment,
      OPENROUTER_API_KEY: "provider-key",
      CAREER_OPS_WEB_TRUST_REQUEST_HOST: "1",
      CAREER_OPS_ROOT: "/unsafe/override",
    },
    "career-ops.example.workers.dev",
  );
  assert.equal(env.CAREER_OPS_DATA_DIR, "/mnt/r2/career-ops");
  assert.equal(env.CAREER_OPS_WEB_ALLOWED_HOSTS, "career-ops.example.workers.dev");
  assert.equal(env.OPENROUTER_API_KEY, "provider-key");
  assert.equal(env.CAREER_OPS_WEB_TRUST_REQUEST_HOST, undefined);
  assert.equal(env.CAREER_OPS_ROOT, undefined);
  assert.equal(requestHost(new Request("https://career-ops.example.workers.dev/pipeline")), "career-ops.example.workers.dev");
});

test("configuration fingerprint is stable and changes when runtime settings rotate", async () => {
  const first = containerEnvironment(completeEnvironment, "career-ops.example.workers.dev");
  const reordered = Object.fromEntries(Object.entries(first).reverse());
  assert.equal(await environmentFingerprint(first), await environmentFingerprint(reordered));
  assert.notEqual(
    await environmentFingerprint(first),
    await environmentFingerprint({ ...first, CAREER_OPS_AUTH_PASSWORD: "rotated-password" }),
  );
  assert.equal((await environmentFingerprint(first)).length, 64);
});

test("Cloudflare configuration keeps one production container and preserves runtime variables", async () => {
  const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, ""));
  assert.equal(config.main, "cloudflare/worker.js");
  assert.equal(config.keep_vars, true);
  assert.equal(config.containers[0].images.base.dockerfile, "./Dockerfile.cloudflare");
  assert.equal(config.containers[0].scheduling_policy, "durable_object");
  assert.equal(config.exports.CareerOpsContainer.storage, "sqlite");

  const worker = await readFile(new URL("../cloudflare/worker.js", import.meta.url), "utf8");
  assert.match(worker, /getByName\("production"\)/);
  assert.match(worker, /http:\/\/container\/api\/health/);
  assert.match(worker, /url\.protocol = "http:"/);
  assert.match(worker, /forwarded\.headers\.set\("host", requestHost\(request\)\)/);
  assert.match(worker, /getTcpPort\(APPLICATION_PORT\)\.fetch\(forwarded\)/);
  assert.doesNotMatch(worker, /headers\.delete\("host"\)/);
});

test("R2 startup is read-write and checks atomic file operations before launch", async () => {
  const script = await readFile(new URL("../cloudflare/container-start", import.meta.url), "utf8");
  assert.doesNotMatch(script, /-o ro/);
  assert.match(script, /mountpoint -q/);
  assert.match(script, /mv "\$probe_tmp" "\$probe_base"/);
  assert.match(script, /mkdir "\$probe_lock"/);
  assert.match(script, /fusermount -u/);
  assert.match(script, /node web\/server\.mjs start/);

  const dockerignore = await readFile(new URL("../.dockerignore", import.meta.url), "utf8");
  assert.match(dockerignore, /^\.dev\.vars$/m);
  assert.match(dockerignore, /^\.wrangler$/m);
});
