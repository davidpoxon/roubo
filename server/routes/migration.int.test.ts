import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { MigrationBanner } from "@roubo/shared";
import router from "./migration.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";

const app = appWith("/", router);
const AT = "2026-05-01T00:00:00.000Z";
const LATER = "2026-05-02T00:00:00.000Z";

/** Leave the record of a migration, as a start of the server that migrated does. */
function migrated(at: string, status: MigrationBanner["status"] = "success"): void {
  state.saveState({
    ...state.loadState(),
    migration: { status, at, migratedProjectIds: ["project-1"] },
  });
}

const banner = async () => (await request(app).get("/status").expect(200)).body.banner;
const dismiss = (body: object) => request(app).post("/banner/dismiss").send(body);

beforeEach(() => {
  state.saveState({ benches: [] });
});

describe("GET /status", () => {
  it.each(["success", "rolled-back"] as const)("gives the banner of a %s", async (status) => {
    migrated(AT, status);
    expect(await banner()).toEqual({ status, at: AT });
  });

  it("gives null when no migration ran", async () => {
    expect(await banner()).toBeNull();
  });
});

describe("POST /banner/dismiss", () => {
  it("hides the banner, and not the banner of a later migration", async () => {
    migrated(AT);
    await dismiss({ at: AT }).expect(204);
    expect(await banner()).toBeNull();

    migrated(LATER);
    expect(await banner()).toEqual({ status: "success", at: LATER });
  });

  it("answers 409 when the key is not the current banner", async () => {
    migrated(LATER);
    const res = await dismiss({ at: AT }).expect(409);
    expect(res.body.code).toBe("stale-banner");
    expect(await banner()).toEqual({ status: "success", at: LATER });
  });

  it.each([{}, { at: "" }, { at: 7 }])("answers 400 for the body %j", async (body) => {
    migrated(AT);
    const res = await dismiss(body).expect(400);
    expect(res.body.code).toBe("invalid-input");
    expect(await banner()).toEqual({ status: "success", at: AT });
  });
});
