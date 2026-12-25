import crypto from "node:crypto";
import * as credentialStore from "./credential-store.js";
import { readEnvValue } from "./env.js";

// Plugin-scoped OAuth helper for the first-party github-com integration plugin.
// The plugin reads its token from credentialStore.get("github-com",
// "github-token"); this module is the only writer in the host process.
//
// Sign-in uses GitHub's OAuth device flow, which needs the client ID only. A
// packaged desktop app cannot keep a client secret, so it has none: the device
// flow must be enabled on the OAuth App (see docs/integrations.md).

export const GITHUB_PLUGIN_ID = "github-com";
export const GITHUB_TOKEN_SLOT = "github-token";

/** The client id of Roubo's own OAuth App, used when GITHUB_CLIENT_ID is unset. */
export const DEFAULT_GITHUB_CLIENT_ID = "Ov23li8FytWzZPHmc7fm";

/**
 * The OAuth client id, read per call rather than at module load (HR-FR-011):
 * GITHUB_CLIENT_ID from the environment or from $ROUBO_DIR/.env as the file
 * holds it now, so an edit of .env reaches the next sign-in with no relaunch.
 */
export function githubClientId(): string {
  return readEnvValue("GITHUB_CLIENT_ID") || DEFAULT_GITHUB_CLIENT_ID;
}
// IP-WU-036: exported so the host route can log `scopesRequested` when a flow
// starts without duplicating the scope set. Architecture addendum line 952.
export const REQUIRED_SCOPES = ["repo", "read:org", "read:project", "security_events"] as const;
const SCOPES = REQUIRED_SCOPES.join(" ");

const GITHUB_WEB_ORIGIN = "https://github.com";
const GITHUB_API_ORIGIN = "https://api.github.com";
const DEVICE_CODE_PATH = "/login/device/code";
const ACCESS_TOKEN_PATH = "/login/oauth/access_token";
const E2E_ORIGIN_ENV = "ROUBO_E2E_GITHUB_ORIGIN";
/**
 * The only addresses where an e2e harness can serve its fake of GitHub. The
 * fake (e2e/e2e-flow/_support/fake-github.ts) listens on the first of these
 * ports that is free.
 */
const E2E_FAKE_ORIGINS = [
  "http://127.0.0.1:23817",
  "http://127.0.0.1:23818",
  "http://127.0.0.1:23819",
  "http://127.0.0.1:23820",
] as const;

/**
 * The origins that this module sends its GitHub requests to.
 *
 * A server that the e2e harness owns (ROUBO_E2E=1, which never runs on
 * production state: see server/index.ts) can name a local fake of GitHub in
 * ROUBO_E2E_GITHUB_ORIGIN. A browser journey then runs the whole device flow
 * through this module with no request to GitHub. The setting is read under
 * ROUBO_E2E=1 only, and it only picks one of E2E_FAKE_ORIGINS: the last
 * request of a sign-in carries the token, so no part of a request address
 * comes from the environment.
 */
function githubOrigins(): { web: string; api: string } {
  const named = process.env.ROUBO_E2E === "1" ? process.env[E2E_ORIGIN_ENV] : undefined;
  if (!named) return { web: GITHUB_WEB_ORIGIN, api: GITHUB_API_ORIGIN };
  const origin = E2E_FAKE_ORIGINS.find((candidate) => candidate === named);
  if (!origin) {
    throw new Error(`${E2E_ORIGIN_ENV} must be one of: ${E2E_FAKE_ORIGINS.join(", ")}`);
  }
  return { web: origin, api: origin };
}

const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

// GitHub's documented minimum poll interval, and the increment RFC 8628
// prescribes when the server answers `slow_down` without a new interval.
const DEFAULT_INTERVAL_S = 5;
const SLOW_DOWN_INCREMENT_S = 5;

interface PendingFlow {
  // The device code is a bearer for the token GitHub issues once the user
  // approves. It never leaves this process: the renderer polls by flowId.
  deviceCode: string;
  // The client id the flow started with. GitHub issues a device code to one
  // client, so each poll sends this one even after GITHUB_CLIENT_ID changes.
  clientId: string;
  intervalS: number;
  expiresAt: number;
  nextPollAt: number;
}

// In-memory flow map. Lost on server restart, which reports any in-flight flow
// as expired on its next poll, so the user starts again with a fresh code.
const pendingFlows = new Map<string, PendingFlow>();

function pruneExpiredFlows(now: number): void {
  for (const [flowId, flow] of pendingFlows) {
    if (now >= flow.expiresAt) pendingFlows.delete(flowId);
  }
}

class GitHubHttpError extends Error {
  constructor(readonly status: number) {
    super(`GitHub request failed: ${status}`);
  }
}

// GitHub reports OAuth errors as a JSON body with an `error` field, and the
// status varies by endpoint: the device-code endpoint answers 4xx (for example
// 400 for `device_flow_disabled`), the token endpoint answers 200. Return any
// such body whatever its status, so callers can map the error by name.
async function postGitHub(url: string, body: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await res.json().catch(() => null);
  if (data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string") {
    return data;
  }
  if (!res.ok || data === null) {
    throw new GitHubHttpError(res.status);
  }
  return data;
}

interface DeviceCodeResponse {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  expires_in?: number;
  interval?: number;
  error?: string;
  error_description?: string;
}

export interface DeviceFlowStart {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

// IP-WU-031 / NFR (logs): the user code is a short-lived approval secret.
// Do NOT log the result or pass it to any plugin-process log surface. The
// renderer receives it directly from the route and shows it to the user.
export async function startDeviceFlow(): Promise<DeviceFlowStart> {
  const clientId = githubClientId();
  const data = (await postGitHub(`${githubOrigins().web}${DEVICE_CODE_PATH}`, {
    client_id: clientId,
    scope: SCOPES,
  })) as DeviceCodeResponse;

  if (data.error === "device_flow_disabled") {
    throw new Error(
      "GitHub sign-in is unavailable: the device flow is not enabled on the OAuth App",
    );
  }
  if (data.error) {
    throw new Error(`GitHub sign-in failed: ${data.error_description ?? data.error}`);
  }
  if (!data.device_code || !data.user_code || !data.verification_uri || !data.expires_in) {
    throw new Error("GitHub sign-in failed: incomplete device code response");
  }

  const now = Date.now();
  pruneExpiredFlows(now);
  const intervalS = data.interval ?? DEFAULT_INTERVAL_S;
  const flowId = crypto.randomBytes(32).toString("hex");
  pendingFlows.set(flowId, {
    deviceCode: data.device_code,
    clientId,
    intervalS,
    expiresAt: now + data.expires_in * 1000,
    nextPollAt: now + intervalS * 1000,
  });

  return {
    flowId,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in,
    interval: intervalS,
  };
}

interface AccessTokenResponse {
  access_token?: string;
  scope?: string;
  token_type?: string;
  interval?: number;
  error?: string;
  error_description?: string;
}

export type DeviceFlowPoll =
  | { status: "pending"; interval: number }
  | { status: "expired" }
  | { status: "denied" }
  | { status: "complete"; token: string; scopes: string[] };

export async function pollDeviceFlow(flowId: string): Promise<DeviceFlowPoll> {
  const now = Date.now();
  const flow = pendingFlows.get(flowId);
  if (!flow || now >= flow.expiresAt) {
    pendingFlows.delete(flowId);
    return { status: "expired" };
  }
  // A poll that arrives early is answered locally, so a caller that ignores
  // the interval cannot earn a `slow_down` from GitHub for the whole flow.
  if (now < flow.nextPollAt) {
    return { status: "pending", interval: flow.intervalS };
  }

  let data: AccessTokenResponse;
  try {
    data = (await postGitHub(`${githubOrigins().web}${ACCESS_TOKEN_PATH}`, {
      client_id: flow.clientId,
      device_code: flow.deviceCode,
      grant_type: DEVICE_GRANT_TYPE,
    })) as AccessTokenResponse;
  } catch (err) {
    // A network failure or a GitHub 5xx is transient: the device code is still
    // valid, so keep the flow and let the caller poll again rather than make a
    // user who already entered the code start over. Expiry still bounds it.
    if (!(err instanceof GitHubHttpError) || err.status >= 500) {
      flow.nextPollAt = Date.now() + flow.intervalS * 1000;
      return { status: "pending", interval: flow.intervalS };
    }
    pendingFlows.delete(flowId);
    throw err;
  }

  if (data.access_token) {
    pendingFlows.delete(flowId);
    const scopes = data.scope ? data.scope.split(",").map((s) => s.trim()) : [];
    return { status: "complete", token: data.access_token, scopes };
  }

  switch (data.error) {
    case "authorization_pending":
      flow.nextPollAt = Date.now() + flow.intervalS * 1000;
      return { status: "pending", interval: flow.intervalS };
    case "slow_down":
      flow.intervalS = data.interval ?? flow.intervalS + SLOW_DOWN_INCREMENT_S;
      flow.nextPollAt = Date.now() + flow.intervalS * 1000;
      return { status: "pending", interval: flow.intervalS };
    case "expired_token":
      pendingFlows.delete(flowId);
      return { status: "expired" };
    case "access_denied":
      pendingFlows.delete(flowId);
      return { status: "denied" };
    default:
      pendingFlows.delete(flowId);
      throw new Error(
        `GitHub sign-in failed: ${data.error_description ?? data.error ?? "no access_token returned"}`,
      );
  }
}

export async function fetchGitHubUsername(token: string): Promise<string> {
  const res = await fetch(`${githubOrigins().api}/user`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
  });
  if (!res.ok) {
    throw new Error(`GitHub user fetch failed: ${res.status}`);
  }
  const data = (await res.json()) as { login: string };
  return data.login;
}

export async function saveToken(token: string): Promise<void> {
  await credentialStore.set(GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT, token);
}

// Test-only helpers so vitest's module isolation can clear and inspect flows.
export const __test = {
  reset(): void {
    pendingFlows.clear();
  },
  seedFlow(flowId: string, flow: Partial<PendingFlow> = {}): void {
    const now = Date.now();
    pendingFlows.set(flowId, {
      deviceCode: "device-code",
      clientId: DEFAULT_GITHUB_CLIENT_ID,
      intervalS: DEFAULT_INTERVAL_S,
      expiresAt: now + 15 * 60 * 1000,
      nextPollAt: now,
      ...flow,
    });
  },
  getFlow(flowId: string): PendingFlow | undefined {
    return pendingFlows.get(flowId);
  },
};
