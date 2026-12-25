// The marketplace routes over the real catalogs, source registry and installer,
// with one plugin installed. The internet and the keychain are the stand-ins.
import { keychain } from "../test/live-keychain.js";
import { putOnline, requests } from "../test/fake-network.js";
import { addCatalog, goOffline, publish, unsignedCatalog } from "../test/live-catalogs.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { FIRST_PARTY_SOURCE_ID } from "@roubo/shared";
import type { MarketplaceCatalogEntry } from "@roubo/shared";
import router from "./marketplace.js";
import { prefetch } from "../services/catalog-client.js";
import { FIRST_PARTY_URL } from "../services/marketplace-sources-state.js";
import * as pluginInstaller from "../services/plugin-installer.js";
import { invalidateSourceClient } from "../services/marketplace.js";
import { getRouboDir } from "../services/state.js";
import { appWith } from "../test/app.js";
import { catalogEntry } from "../test/catalog.js";
import { manifestYaml, useLivePlugins } from "../test/live-plugins.js";
import {
  buildArtifact,
  releaseEntry,
  whileStagingFails,
  type Artifact,
} from "../test/marketplace-install.js";
import { whileWriteFails } from "../test/write-fails.js";
import { expectConsole } from "../../shared/test/console.js";

const app = appWith("/", router);
const ACME = "https://acme.example/catalog.json";
const isoTime = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/);
const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);

// `redis` is installed and has a newer release. `valkey` is not installed.
useLivePlugins("echo", [{ id: "redis", kind: "component", version: "1.2.0" }]);
const releases: Record<string, Artifact> = {};
beforeAll(async () => {
  for (const id of ["redis", "valkey"]) {
    releases[id] = await buildArtifact(
      id,
      "1.3.0",
      manifestYaml({ id, kind: "component", version: "1.3.0" }),
    );
  }
});

/** The entry of a plugin whose release is online on this host. */
function released(
  id: string,
  overrides: Partial<MarketplaceCatalogEntry> = {},
  host = "releases.example",
): MarketplaceCatalogEntry {
  const assetUrl = `https://${host}/${id}.tgz`;
  putOnline(assetUrl, fs.readFileSync(releases[id].tgz));
  return releaseEntry(assetUrl, {
    id,
    name: id,
    kind: "component",
    version: "1.3.0",
    integrity: releases[id].digest,
    ...overrides,
  });
}

describe("GET /plugins", () => {
  const list = async (query = "") => (await request(app).get(`/plugins${query}`).expect(200)).body;
  const idsOf = (body: { listings: { id: string }[] }) => body.listings.map(({ id }) => id);

  it("lists the catalog of Roubo, with what is installed and the time of the fetch", async () => {
    const entry = released("redis");
    await publish([entry]);
    expect(await list()).toEqual({
      curated: true,
      listings: [
        expect.objectContaining({
          ...entry,
          installed: true,
          installedVersion: "1.2.0",
          updateAvailable: true,
          sourceId: FIRST_PARTY_SOURCE_ID,
        }),
      ],
      source: "network",
      fetchedAt: isoTime,
      sources: [
        {
          id: FIRST_PARTY_SOURCE_ID,
          url: expect.stringContaining("/catalog.json"),
          label: expect.any(String),
          source: "network",
          fetchedAt: isoTime,
          unavailable: false,
        },
      ],
    });
  });

  // CPHM-TC-043 (#851): the client shows from when an offline listing is.
  it("lists the last catalog that it read, with its time, while the marketplace is offline", async () => {
    await publish([released("redis")]);
    const online = await list();
    const lines = expectConsole("warn", "catalog fetch failed");
    await goOffline();
    expect(await list()).toMatchObject({
      listings: [{ id: "redis" }],
      source: "cache",
      fetchedAt: online.fetchedAt,
    });
    expect(lines).toHaveLength(1);
  });

  // CPHM-TC-049 (#2083): the client says that the marketplace answered.
  it("lists the last catalog, and names the refused one, when the marketplace sends an unsigned one", async () => {
    await publish([released("redis")]);
    expectConsole("warn", "failed verification");
    putOnline(FIRST_PARTY_URL, unsignedCatalog([released("valkey")]));
    await prefetch();
    expect(await list()).toMatchObject({
      listings: [{ id: "redis" }],
      source: "cache",
      sources: [{ id: FIRST_PARTY_SOURCE_ID, refused: ["network"] }],
    });
  });

  // CPHM-FR-009 (#993): the app has no catalog of its own to fall back on.
  it("lists nothing, with no time, while it is offline and never read a catalog", async () => {
    expectConsole("warn", "catalog fetch failed");
    fs.rmSync(path.join(getRouboDir(), "marketplace"), { recursive: true, force: true });
    await goOffline();
    expect(await list()).toMatchObject({ listings: [], source: "cache", fetchedAt: null });
  });

  it("finds plugins by a word and a kind", async () => {
    await publish([
      catalogEntry("redis", { kind: "component" }),
      catalogEntry("red-agent", { kind: "agent" }),
      catalogEntry("mysql", { kind: "component" }),
    ]);
    expect(idsOf(await list("?q=red&kind=component"))).toEqual(["redis"]);
  });

  // AP-FR-022 (#1112): a kind that the route does not know gives no error and
  // the whole catalog, so each kind of the filter has a row here.
  it.each([
    ["component", ["a-component"]],
    ["integration", ["an-integration"]],
    ["agent", ["an-agent"]],
    ["bogus", ["a-component", "an-integration", "an-agent"]],
  ])("lists for the kind %s: %j", async (kind, ids) => {
    await publish([
      catalogEntry("a-component", { kind: "component" }),
      catalogEntry("an-integration", { kind: "integration" }),
      catalogEntry("an-agent", { kind: "agent" }),
    ]);
    expect(idsOf(await list(`?kind=${kind}`))).toEqual(ids);
  });

  // #962: the client has one filter chip for each source.
  it("lists the plugins of each source, or of the one that the request names", async () => {
    await publish([catalogEntry("mysql")]);
    const acme = await addCatalog([catalogEntry("redis")]);
    const all = await list();
    expect(all.listings).toMatchObject([
      { id: "mysql", sourceId: FIRST_PARTY_SOURCE_ID },
      { id: "redis", sourceId: acme },
    ]);
    expect(idsOf(await list(`?sourceId=${acme}`))).toEqual(["redis"]);
  });

  it("names the source that cannot be read, and lists the other ones", async () => {
    await publish([catalogEntry("mysql")]);
    const { body: dead } = await request(app).post("/sources").send({ url: ACME }).expect(201);
    expectConsole("warn", `source ${dead.id} fetch failed`);
    expectConsole("warn", `source ${dead.id} has no reachable catalog and no usable cache`);
    expect(await list()).toMatchObject({
      listings: [{ id: "mysql" }],
      source: "network",
      sources: [
        { id: FIRST_PARTY_SOURCE_ID, unavailable: false },
        { id: dead.id, url: ACME, label: "acme.example", source: "cache", unavailable: true },
      ],
    });
  });

  it.each<[string, unknown]>([
    ["is null", null],
    ["is no object", "redis"],
    ["has no field", {}],
    ["has an id only", { id: "broken" }],
  ])("skips an entry of another source that %s, and lists the rest (#2005)", async (_, broken) => {
    await publish([catalogEntry("mysql")]);
    const acme = await addCatalog([broken as MarketplaceCatalogEntry, catalogEntry("redis")]);
    const logged = expectConsole("warn", /malformed entries, not listed: 1 \(the first is entry 1/);
    const online = await list();
    expect(idsOf(online)).toEqual(["mysql", "redis"]);
    expect(online.sources).toEqual([
      expect.not.objectContaining({ skippedEntries: expect.anything() }),
      expect.objectContaining({ id: acme, unavailable: false, skippedEntries: 1 }),
    ]);
    expect(logged[0]).toContain(`source ${acme}`);

    // The saved copy of the catalog has the same entry.
    invalidateSourceClient(acme);
    expectConsole("warn", "catalog fetch failed");
    expectConsole("warn", `source ${acme} fetch failed`);
    await goOffline();
    const offline = await list();
    expect(idsOf(offline)).toEqual(["mysql", "redis"]);
    expect(offline.sources[1]).toMatchObject({ source: "cache", skippedEntries: 1 });
  });
});

describe.each([
  ["install", "valkey"],
  ["update", "redis"],
])("POST /plugins/:id/%s", (action, id) => {
  const post = (body?: object, plugin = id) =>
    request(app).post(`/plugins/${plugin}/${action}`).send(body);

  it("gets the release ready and answers what the user must confirm", async () => {
    const entry = released(id);
    await publish([entry]);
    const { body } = await post().expect(200);
    expect(body).toEqual({
      stagingToken: uuid,
      manifest: expect.objectContaining({ id, version: "1.3.0" }),
      source: { type: "release", assetUrl: `https://releases.example/${id}.tgz` },
    });
    expect(pluginInstaller.isStagedUpdate(body.stagingToken)).toBe(action === "update");
  });

  it("answers 400 for an id that no plugin can have", async () => {
    const { body } = await post({}, "Bad_Id").expect(400);
    expect(body).toEqual({ error: "Invalid plugin id", code: "invalid-input" });
  });

  it("answers 404 for a plugin that no catalog has", async () => {
    const { body } = await post({}, "ghost").expect(404);
    expect(body).toEqual({ error: "Unknown catalog plugin: ghost", code: "invalid-input" });
  });

  // CP-TC-107, CP-TC-108, CP-TC-109 and CP-TC-112 have their tests in the
  // installer and in the marketplace service.
  it.each<[string, number, string, Partial<MarketplaceCatalogEntry>, (string | Uint8Array)?]>([
    ["has another digest", 422, "integrity-failed", { integrity: `sha256-${"0".repeat(64)}` }],
    ["is no archive", 400, "download-failed", {}, "<html>Sign in</html>"],
    ["is a broken archive", 422, "unpack-failed", {}, Uint8Array.of(0x1f, 0x8b, 8, 0, 1, 2, 3)],
    ["is withdrawn", 410, "revoked", { revoked: true }],
    ["is for another Roubo", 400, "incompatible-host", { roubo: "^99.0.0" }],
  ])("refuses a release that %s with %i %s", async (_what, status, code, entry, bytes) => {
    await publish([released(id, entry)]);
    if (bytes) putOnline(`https://releases.example/${id}.tgz`, bytes);
    const { body } = await post().expect(status);
    expect(body).toEqual({ error: expect.any(String), code });
  });

  // CPHMTP-TC-051 (#961)
  it("refuses a plugin of another source that has no digest, and fetches nothing", async () => {
    await addCatalog([released(id, { integrity: "" }, "acme.example")]);
    const { body } = await post().expect(422);
    expect(body.code).toBe("missing-integrity");
    expect(requests).not.toContain(`https://acme.example/${id}.tgz`);
  });

  // CPHM-TC-045, CPHM-TC-050 and CPHM-TC-051
  it("refuses with 503 while the marketplace is offline", async () => {
    await publish([released(id)]);
    expectConsole("warn", "catalog fetch failed");
    await goOffline();
    const { body } = await post().expect(503);
    expect(body.code).toBe("marketplace-unreachable");
  });

  it("refuses with 502 while the marketplace sends a catalog that is not signed (#2083)", async () => {
    await publish([released(id)]);
    expectConsole("warn", "failed verification");
    putOnline(FIRST_PARTY_URL, unsignedCatalog([released(id)]));
    await prefetch();
    const { body } = await post().expect(502);
    expect(body).toEqual({
      error: expect.stringContaining("sent a catalog that Roubo could not verify"),
      code: "catalog-unverified",
    });
  });

  it("answers 500 when it has no place for the release", async () => {
    await publish([released(id)]);
    await whileStagingFails(async () => {
      const { body } = await post().expect(500);
      expect(body).toEqual({ error: expect.stringContaining("EEXIST"), code: "internal" });
    });
  });

  // CPHMTP-FR-005 (#966): the client offers one choice for each source.
  it.each([undefined, { sourceId: 42 }])(
    "names the sources when two have the plugin and the body is %j",
    async (body) => {
      await publish([released(id)]);
      const acme = await addCatalog([released(id, {}, "acme.example")]);
      const res = await post(body).expect(409);
      expect(res.body).toEqual({
        error: expect.stringContaining(id),
        code: "ambiguous-source",
        sourceIds: [FIRST_PARTY_SOURCE_ID, acme],
      });
    },
  );

  it("takes the plugin from the source that the request names", async () => {
    await publish([released(id)]);
    const sourceId = await addCatalog([released(id, {}, "acme.example")]);
    const { body } = await post({ sourceId }).expect(200);
    expect(body.source.assetUrl).toBe(`https://acme.example/${id}.tgz`);
  });
});

it("installs no plugin that is there, and updates none that is not", async () => {
  await publish([released("redis"), released("valkey")]);
  const there = await request(app).post("/plugins/redis/install").expect(409);
  expect(there.body.code).toBe("duplicate-id");
  const missing = await request(app).post("/plugins/valkey/update").expect(404);
  expect(missing.body.code).toBe("update-target-missing");
});

describe("/sources", () => {
  const add = (body: object) =>
    request(app)
      .post("/sources")
      .send({ url: ACME, ...body });
  const remove = (id: string) => request(app).delete(`/sources/${id}`);
  const sources = async () => (await request(app).get("/sources").expect(200)).body.sources;
  const stateFile = () => path.join(getRouboDir(), "marketplace-sources.json");
  const listed = async () =>
    (await request(app).get("/plugins").expect(200)).body.listings.map(
      (listing: { id: string }) => listing.id,
    );

  it("has the source of Roubo, and each one that the user added", async () => {
    const { body: added } = await add({}).expect(201);
    expect(added).toEqual({
      id: expect.stringMatching(/^acme-example-/),
      url: ACME,
      hasCredential: false,
      registeredAt: isoTime,
    });
    expect(await sources()).toEqual([
      expect.objectContaining({ id: FIRST_PARTY_SOURCE_ID, hasCredential: false }),
      added,
    ]);
  });

  // CPHMTP-NFR-002 and CPHMTP-NFR-003
  it("saves the credential in the keychain only, and sends no request", async () => {
    const { body } = await add({ credential: "tok-secret" }).expect(201);
    expect(body.hasCredential).toBe(true);
    expect(keychain.secret(`source:${body.id}`, "token")).toBe("tok-secret");
    expect(JSON.stringify([body, await sources()])).not.toContain("tok-secret");
    expect(fs.readFileSync(stateFile(), "utf8")).not.toContain("tok-secret");
    expect(requests).toEqual([]);
  });

  it.each([{ url: "not a url" }, { url: "http://acme.example/catalog.json" }, { url: 7 }])(
    "refuses %j",
    async (body) => {
      const res = await add(body).expect(400);
      expect(res.body).toEqual({ error: "Invalid source URL", code: "invalid-url" });
      expect(await sources()).toHaveLength(1);
    },
  );

  it("takes a source over http only when the user allows it", async () => {
    const res = await add({ url: "http://acme.example/catalog.json", allowHttp: true }).expect(201);
    expect(res.body.url).toBe("http://acme.example/catalog.json");
  });

  // #962: the app keeps the client of a source, with the credential that it had.
  it("reads a source with its new credential after the user adds it again", async () => {
    putOnline(ACME, unsignedCatalog([catalogEntry("redis")]), "new");
    const { body: first } = await add({ credential: "old" }).expect(201);
    expectConsole("warn", `source ${first.id} fetch failed`);
    expectConsole("warn", `source ${first.id} has no reachable catalog and no usable cache`);
    expect(await listed()).toEqual([]);

    const again = await add({ credential: "new" }).expect(409);

    expect(again.body).toEqual(first);
    expect(await sources()).toHaveLength(2);
    expect(await listed()).toEqual(["redis"]);
  });

  it("adds no source when the keychain refuses its credential", async () => {
    keychain.refuse("the keychain is locked");
    const res = await add({ credential: "tok" }).expect(500);
    expect(res.body).toEqual({ error: "the keychain is locked", code: "internal" });
    expect(await sources()).toHaveLength(1);
  });

  it("removes a source, and reads its catalog again when the user adds it again", async () => {
    const id = await addCatalog([catalogEntry("redis")]);
    expect(await listed()).toEqual(["redis"]);

    await remove(id).expect(204);

    expect(await sources()).toHaveLength(1);
    expect(await listed()).toEqual([]);
    await addCatalog([catalogEntry("mysql")]);
    expect(await listed()).toEqual(["mysql"]);
  });

  it("reads the catalog again when the user adds a source that they removed by hand", async () => {
    await addCatalog([catalogEntry("redis")]);
    expect(await listed()).toEqual(["redis"]);
    fs.rmSync(stateFile());
    putOnline(ACME, unsignedCatalog([catalogEntry("mysql")]));

    await add({}).expect(201);

    expect(await listed()).toEqual(["mysql"]);
  });

  it("does not remove the source of Roubo, or one that is not there", async () => {
    const roubo = await remove(FIRST_PARTY_SOURCE_ID).expect(403);
    expect(roubo.body.code).toBe("forbidden");
    const missing = await remove("ghost-00000000").expect(404);
    expect(missing.body).toEqual({ error: "Unknown source: ghost-00000000", code: "not-found" });
  });

  it("keeps a source when the removal cannot be saved", async () => {
    const { body } = await add({}).expect(201);
    const res = await whileWriteFails(stateFile(), async () => remove(body.id));
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("internal");
    expect(await sources()).toHaveLength(2);
  });
});
