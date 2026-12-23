import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../services/migrate.js");

import router from "./migration.js";
import * as migrate from "../services/migrate.js";

const app = express();
app.use(express.json());
app.use("/", router);

const AT = "2026-05-01T00:00:00.000Z";

beforeEach(() => {
  vi.resetAllMocks();
});

describe("GET /status", () => {
  it("gives the banner of the migration", async () => {
    vi.mocked(migrate.getBanner).mockReturnValue({ status: "success", at: AT });

    const res = await request(app).get("/status");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ banner: { status: "success", at: AT } });
  });

  it("gives null when there is no banner to show", async () => {
    vi.mocked(migrate.getBanner).mockReturnValue(null);

    const res = await request(app).get("/status");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ banner: null });
  });
});

describe("POST /banner/dismiss", () => {
  it("dismisses the banner with the given key", async () => {
    vi.mocked(migrate.dismissBanner).mockReturnValue(true);

    const res = await request(app).post("/banner/dismiss").send({ at: AT });

    expect(res.status).toBe(204);
    expect(migrate.dismissBanner).toHaveBeenCalledExactlyOnceWith(AT);
  });

  it("answers 409 when the key is not the current banner", async () => {
    vi.mocked(migrate.dismissBanner).mockReturnValue(false);

    const res = await request(app).post("/banner/dismiss").send({ at: AT });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("stale-banner");
  });

  it.each([{}, { at: "" }, { at: 7 }])("answers 400 for the body %j", async (body) => {
    const res = await request(app).post("/banner/dismiss").send(body);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid-input");
    expect(migrate.dismissBanner).not.toHaveBeenCalled();
  });
});
