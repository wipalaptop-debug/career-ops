export const REQUIRED_ENVIRONMENT = [
  "R2_ACCOUNT_ID",
  "R2_BUCKET_NAME",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "CAREER_OPS_AUTH_USERNAME",
  "CAREER_OPS_AUTH_PASSWORD",
];

const OPTIONAL_ENVIRONMENT = [
  "CAREER_OPS_ALLOWED_ORIGINS",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
];

export function missingEnvironment(env) {
  return REQUIRED_ENVIRONMENT.filter((name) => {
    const value = env[name];
    return typeof value !== "string" || value.trim().length === 0;
  });
}

export function requestHost(request) {
  const host = new URL(request.url).host;
  if (!host) throw new Error("The incoming request has no public hostname");
  return host;
}

export function containerEnvironment(env, allowedHosts) {
  const containerEnv = {
    NODE_ENV: "production",
    PORT: "10000",
    CAREER_OPS_DATA_DIR: "/mnt/r2/career-ops",
    CAREER_OPS_WEB_ALLOWED_HOSTS: allowedHosts,
    CAREER_OPS_AUTH_USERNAME: env.CAREER_OPS_AUTH_USERNAME,
    CAREER_OPS_AUTH_PASSWORD: env.CAREER_OPS_AUTH_PASSWORD,
    R2_ACCOUNT_ID: env.R2_ACCOUNT_ID.trim(),
    R2_BUCKET_NAME: env.R2_BUCKET_NAME.trim(),
    AWS_ACCESS_KEY_ID: env.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: env.AWS_SECRET_ACCESS_KEY,
  };

  for (const name of OPTIONAL_ENVIRONMENT) {
    if (typeof env[name] === "string" && env[name].length > 0) {
      containerEnv[name] = env[name];
    }
  }
  return containerEnv;
}

export async function environmentFingerprint(containerEnv) {
  const entries = Object.entries(containerEnv).sort(([left], [right]) => left.localeCompare(right));
  const bytes = new TextEncoder().encode(JSON.stringify(entries));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
