import http from "node:http";
import type { AddressInfo } from "node:net";

// A local fake of the three GitHub addresses of the OAuth device flow, for a
// journey that signs in through the app (IP-TC-156). A server under ROUBO_E2E=1
// sends its GitHub requests here when ROUBO_E2E_GITHUB_ORIGIN names this origin
// (server/services/github-oauth.ts). The server accepts only the ports of
// FAKE_PORTS, so the fake listens on the first of them that is free.
//
//   POST /login/device/code         a device code and a user code
//   GET  /login/device              the page where the user enters the code
//   POST /login/device              the user approves the sign-in
//   POST /login/oauth/access_token  pending, then the token
//   GET  /user                      the account of the token

export const FAKE_USER_CODE = "WDJB-MJHT";
export const FAKE_LOGIN = "octo-e2e";
const DEVICE_CODE = "fake-device-code";
const TOKEN = "gho_fake_e2e_token";
const GRANTED_SCOPES = "repo,read:org,read:project,security_events";
// Keep in step with E2E_FAKE_ORIGINS in server/services/github-oauth.ts.
const FAKE_PORTS = [23817, 23818, 23819, 23820];

export interface FakeGitHub {
  origin: string;
  /** The bodies of the requests for a device code. */
  deviceCodeRequests: Array<Record<string, string>>;
  /** The bodies of the polls for the token. */
  tokenRequests: Array<Record<string, string>>;
  /** The Authorization header of each request for the account. */
  userRequests: string[];
  stop(): Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function sendPage(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><html lang="en"><title>Device activation</title><body>${body}</body></html>`,
  );
}

const DEVICE_PAGE = `
  <h1>Device activation</h1>
  <form method="post" action="/login/device">
    <label>Code <input name="user_code" autocomplete="off" /></label>
    <button type="submit">Authorize</button>
  </form>`;

/** Listen on `port` of the loopback interface. False when the port is in use. */
function listenOn(server: http.Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException): void => {
      if (err.code === "EADDRINUSE") resolve(false);
      else reject(err);
    };
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve(true);
    });
  });
}

export async function startFakeGitHub(): Promise<FakeGitHub> {
  let origin = "";
  let approved = false;
  const deviceCodeRequests: Array<Record<string, string>> = [];
  const tokenRequests: Array<Record<string, string>> = [];
  const userRequests: string[] = [];

  const server = http.createServer((req, res) => {
    void (async () => {
      const route = `${req.method} ${req.url}`;
      if (route === "POST /login/device/code") {
        deviceCodeRequests.push(JSON.parse(await readBody(req)) as Record<string, string>);
        sendJson(res, 200, {
          device_code: DEVICE_CODE,
          user_code: FAKE_USER_CODE,
          verification_uri: `${origin}/login/device`,
          expires_in: 900,
          interval: 1,
        });
      } else if (route === "GET /login/device") {
        sendPage(res, 200, DEVICE_PAGE);
      } else if (route === "POST /login/device") {
        const entered = new URLSearchParams(await readBody(req)).get("user_code");
        approved = entered === FAKE_USER_CODE;
        sendPage(
          res,
          approved ? 200 : 400,
          approved ? "<h1>Your device is now connected.</h1>" : "<h1>That code is not right.</h1>",
        );
      } else if (route === "POST /login/oauth/access_token") {
        const body = JSON.parse(await readBody(req)) as Record<string, string>;
        tokenRequests.push(body);
        if (body.device_code !== DEVICE_CODE) sendJson(res, 200, { error: "expired_token" });
        else if (!approved) sendJson(res, 200, { error: "authorization_pending" });
        else
          sendJson(res, 200, { access_token: TOKEN, scope: GRANTED_SCOPES, token_type: "bearer" });
      } else if (route === "GET /user") {
        const authorization = req.headers.authorization ?? "";
        userRequests.push(authorization);
        if (authorization === `Bearer ${TOKEN}`) sendJson(res, 200, { login: FAKE_LOGIN });
        else sendJson(res, 401, { message: "Bad credentials" });
      } else {
        sendJson(res, 404, { message: "Not Found" });
      }
    })().catch((err: unknown) => sendJson(res, 500, { message: String(err) }));
  });

  let listening = false;
  for (const port of FAKE_PORTS) {
    listening = await listenOn(server, port);
    if (listening) break;
  }
  if (!listening) {
    throw new Error(`The fake of GitHub found no free port among ${FAKE_PORTS.join(", ")}`);
  }
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    deviceCodeRequests,
    tokenRequests,
    userRequests,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
