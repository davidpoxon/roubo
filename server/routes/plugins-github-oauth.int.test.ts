// The sign-in to GitHub over the real device flow, the real plugin manager and a
// plugin that asks the host for its token. GitHub and the keychain are the only
// stand-ins: the one is another machine, the other belongs to the user.
import { keychain } from "../test/live-keychain.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import router from "./plugins-github-oauth.js";
import * as pluginManager from "../services/plugin-manager.js";
import { appWith } from "../test/app.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { makePermissions } from "../../shared/test/plugins.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

const TOKEN = "ghp_secret";
const DEVICE_CODE = "device-code-of-github";
const USER_CODE = "ABCD-1234";
const SCOPES = ["repo", "read:org", "read:project", "security_events"];

const app = appWith("/", router);

const plugin = useLiveTracker("github-com", {
  permissions: makePermissions({
    credentials: { slots: [{ slot: "github-token", scope: "read", description: "Sign-in" }] },
  }),
});

type Reply = { status?: number; body: unknown };
/** What GitHub answers to each of the three requests of a sign-in. */
let github: { deviceCode: Reply; accessToken: Reply; user: Reply };
let lines: string[];

beforeEach(() => {
  github = {
    // With no interval the first poll goes to GitHub at once.
    deviceCode: {
      body: {
        device_code: DEVICE_CODE,
        user_code: USER_CODE,
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 0,
      },
    },
    accessToken: { body: { error: "authorization_pending" } },
    user: { body: { login: "octocat" } },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const reply = {
      "https://github.com/login/device/code": github.deviceCode,
      "https://github.com/login/oauth/access_token": github.accessToken,
      "https://api.github.com/user": github.user,
    }[url];
    if (!reply) throw new Error(`no such address of GitHub: ${url}`);
    const { authorization } = Object.fromEntries(new Headers(init.headers));
    if (reply === github.user && authorization !== `Bearer ${TOKEN}`) {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }
    return Response.json(reply.body, { status: reply.status ?? 200 });
  });
  plugin.acceptToken("github-token", TOKEN);
  plugin.answer("setActiveConfig", { ok: true });
  // The structured lines of the sign-in, and each change of the connection.
  lines = allowConsole("info", /^\{"(kind":"oauth-|event":"plugin\.connection-state\.)/);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The structured log lines of this kind. */
const logged = (kind: string) =>
  lines.map((line) => JSON.parse(line) as { kind?: string }).filter((line) => line.kind === kind);

/** The state of the connection, as the plugin page asks for it. */
const connection = async () => (await pluginManager.getConnectionStatus("github-com", {})).state;

/** Start a sign-in, let GitHub answer its next poll with `reply`, and poll. */
async function signIn(reply: Reply) {
  const { body } = await request(app).post("/device").expect(200);
  github.accessToken = reply;
  return request(app).post("/device/poll").send({ flowId: body.flowId });
}

const approvedWith = (scopes: string[]): Reply => ({
  body: { access_token: TOKEN, scope: scopes.join(","), token_type: "bearer" },
});

describe("POST /device", () => {
  it("answers with the code to enter, keeps the device code, and logs the scopes only", async () => {
    const res = await request(app).post("/device");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      flowId: expect.stringMatching(/^[0-9a-f]{64}$/),
      userCode: USER_CODE,
      verificationUri: "https://github.com/login/device",
      expiresIn: 900,
      interval: 0,
    });
    expect(res.text).not.toContain(DEVICE_CODE);
    // The user code approves the sign-in for whoever holds it, and the flowId is
    // the handle to the device code: neither may be in a log.
    expect(lines).toEqual([JSON.stringify({ kind: "oauth-authorize", scopesRequested: SCOPES })]);
    // The rate limit of the sign-in routes is on.
    expect(res.headers["ratelimit-policy"]).toBe("30;w=60");
  });

  it("answers 500 with the reason when GitHub refuses the device flow", async () => {
    github.deviceCode = { status: 400, body: { error: "device_flow_disabled" } };

    const res = await request(app).post("/device");

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/device flow is not enabled/);
  });
});

describe("POST /device/poll", () => {
  it("refuses a request with no flowId", async () => {
    const res = await request(app).post("/device/poll").send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/missing/i);
  });

  it.each([
    ["authorization_pending", { status: "pending", interval: 0 }],
    ["expired_token", { status: "expired" }],
    ["access_denied", { status: "denied" }],
  ])("answers %s of GitHub with its status, and saves no token", async (error, answer) => {
    const res = await signIn({ body: { error } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(answer);
    expect(keychain.secret("github-com", "github-token")).toBeUndefined();
  });

  it("saves the token on approval, so that the plugin is connected at once", async () => {
    pluginManager.invalidateConnectionStatus("github-com");
    expect(await connection()).toBe("auth-problem");

    const res = await signIn(approvedWith(SCOPES));

    expect(res.status).toBe(200);
    // The token itself never goes back to the client.
    expect(res.body).toEqual({ status: "complete", username: "octocat" });
    expect(keychain.secret("github-com", "github-token")).toBe(TOKEN);
    expect(await connection()).toBe("connected");
    // The plugin drops the client that it made with the token before this one.
    expect(plugin.callsOf("setActiveConfig")).toEqual([{ config: {} }]);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it.each([
    [SCOPES, ["code-scanning", "secret-scanning", "dependabot"]],
    [["repo", "read:org", "read:project"], []],
  ])("logs the granted scopes %j and the alerts that they unlock", async (scopes, categories) => {
    await signIn(approvedWith(scopes));

    expect(logged("oauth-exchange")).toEqual([
      { kind: "oauth-exchange", scopesGranted: scopes, reconsentForCategories: categories },
    ]);
  });

  it("completes the sign-in when the plugin does not take the reset", async () => {
    plugin.refuse("setActiveConfig", "the plugin is busy");
    const lines = expectConsole("warn", '"kind":"oauth-plugin-reset-failed"');

    const res = await signIn(approvedWith(["repo"]));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "complete", username: "octocat" });
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      expect.objectContaining({
        pluginId: "github-com",
        error: expect.stringContaining("the plugin is busy"),
      }),
    ]);
  });

  it.each([
    ["the poll", { status: 404, body: null }, 200, "GitHub request failed: 404"],
    ["the read of the user", approvedWith(["repo"]), 503, "GitHub user fetch failed: 503"],
  ])("answers 500 and saves no token when %s fails", async (_what, reply, userStatus, error) => {
    github.user = { status: userStatus, body: {} };

    const res = await signIn(reply);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error });
    expect(keychain.secret("github-com", "github-token")).toBeUndefined();
    expect(logged("oauth-exchange")).toEqual([]);
  });
});

describe("POST /disconnect", () => {
  it("deletes the token, so that the plugin is not connected any more, and can run twice", async () => {
    keychain.hold("github-com", "github-token", TOKEN);
    pluginManager.invalidateConnectionStatus("github-com");
    expect(await connection()).toBe("connected");

    const res = await request(app).post("/disconnect");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(keychain.secret("github-com", "github-token")).toBeUndefined();
    expect(await connection()).toBe("auth-problem");
    expect(plugin.callsOf("setActiveConfig")).toEqual([{ config: {} }]);
    expect(logged("oauth-disconnect")).toEqual([
      { kind: "oauth-disconnect", pluginId: "github-com" },
    ]);
    await request(app).post("/disconnect").expect(200);
  });

  it("answers 500 when the keychain is locked, and does not reset the plugin", async () => {
    keychain.refuse("keychain locked");

    const res = await request(app).post("/disconnect");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "keychain locked" });
    expect(plugin.callsOf("setActiveConfig")).toEqual([]);
  });
});
