import { describe, expect, it } from "vitest";
import type { Response } from "express";
import { sendPluginRpcError } from "./plugin-rpc-error.js";

/** The status and the body of the answer for this error. */
function answerFor(err: unknown): { status?: number; body?: unknown } {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: unknown) {
      sent.body = body;
      return res;
    },
  };
  sendPluginRpcError(res as unknown as Response, err);
  return sent;
}

const errorWith = (fields: object) => Object.assign(new Error("no answer"), fields);

describe("sendPluginRpcError", () => {
  it.each([
    ["plugin-not-enabled", 503],
    ["unknown-plugin", 503],
    ["timeout", 504],
    ["rpc-error", 502],
    ["MethodNotFound", 502],
  ])("answers an error with the code %s with %i", (code, status) => {
    expect(answerFor(errorWith({ code }))).toEqual({
      status,
      body: { error: "no answer", code, params: {} },
    });
  });

  it("takes an error with no code for an error of the plugin", () => {
    expect(answerFor(new Error("no answer"))).toEqual({
      status: 502,
      body: { error: "no answer", code: "rpc-error", params: {} },
    });
  });

  // #1874: the client gives other advice for a plugin that has an error than
  // for one that is turned off.
  it("sends the status of a plugin that does not run", () => {
    const err = errorWith({ code: "plugin-not-enabled", pluginStatus: "errored" });

    expect(answerFor(err).body).toMatchObject({ params: { pluginStatus: "errored" } });
  });
});
