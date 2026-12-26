// The image route of a visual case (DCP-WU-020), over a bench workspace on disk.
import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DeliveryV3Decision } from "@roubo/shared/delivery-v3/contract";
import { deliveryV3Record } from "../../shared/test/delivery.js";
import { v3Decision } from "../../shared/test/delivery-v3.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import { writeDeliveryRecord } from "../test/delivery-workspace.js";
import { useLiveProjects } from "../test/live-projects.js";
import deliveryImagesRouter from "./delivery-images.js";

const STATE = '{"secret":"state of the kernel"}';
const BUILT = Buffer.from("the built screen");
const PROTOTYPE = Buffer.from("the prototype");

const DELIVERY_ID = "demo-delivery-1";

const live = useLiveProjects();
let specFolder: string;
let deliveryFolder: string;
let app: express.Express;

function decision(id: string, built: string | null, prototype: string | null = null) {
  const images: DeliveryV3Decision["images"] = { built, prototype, reason: null };
  return v3Decision({ id, kind: "gate_case", case: "TC-013", class: "visual", images });
}

function getImage(decisionId: string, side: string) {
  return request(app).get(
    `/api/projects/demo/benches/1/delivery/v3/decisions/${decisionId}/images/${side}`,
  );
}

async function expectNoImage(decisionId: string, side: string): Promise<void> {
  const res = await getImage(decisionId, side);
  expect(res.status, `${decisionId} ${side}`).toBe(404);
  expect(res.body).toEqual({ error: "Image not found", code: "NOT_FOUND" });
}

function writeRecord(deliveryId: string): void {
  writeDeliveryRecord(
    specFolder,
    deliveryV3Record({
      delivery_id: deliveryId,
      decisions: [
        decision("D1", "images/built.png", "images/prototype.png"),
        decision("D2", "images/../state.json", "images/../state.png"),
        decision("D3", "images/link.png", "images/state.png"),
        decision("D4", path.join(deliveryFolder, "state.png"), "images/page.svg"),
        decision("D5", "images/gone.png", "images"),
        decision("D6", null),
        decision("D7", "../demo-delivery-0/images/built.png"),
      ],
    }),
  );
}

beforeEach(() => {
  specFolder = path.join(live.dir, ".specifications", "demo-spec");
  deliveryFolder = path.join(specFolder, "delivery", DELIVERY_ID);
  fs.mkdirSync(path.join(deliveryFolder, "images"), { recursive: true });
  // An image file beside the state, so only the folder makes the route refuse it.
  fs.writeFileSync(path.join(deliveryFolder, "state.json"), STATE);
  fs.writeFileSync(path.join(deliveryFolder, "state.png"), STATE);
  fs.writeFileSync(path.join(deliveryFolder, "images", "built.png"), BUILT);
  fs.writeFileSync(path.join(deliveryFolder, "images", "prototype.png"), PROTOTYPE);
  live.addBench({
    projectId: "demo",
    workspacePath: live.dir,
    variant: "specbench",
    focusedSpecPath: specFolder,
  });
  writeRecord(DELIVERY_ID);
  _resetRecordServiceForTest();
  app = express();
  app.use("/api/projects", deliveryImagesRouter);
});

afterEach(() => {
  _resetRecordServiceForTest();
});

describe("GET .../decisions/:decisionId/images/:side", () => {
  it("DCP-TC-058 serves an image of a decision only from the images folder of its delivery", async () => {
    const built = await getImage("D1", "built");
    expect(built.status).toBe(200);
    expect(built.headers["content-type"]).toBe("image/png");
    expect(built.body).toEqual(BUILT);
    const prototype = await getImage("D1", "prototype");
    expect(prototype.body).toEqual(PROTOTYPE);

    await expectNoImage("D1", "other");
    await expectNoImage("D2", "built");
    await expectNoImage("D2", "prototype");
    await expectNoImage("D9", "built");
  });

  it("serves no file through a link out of the folder", async () => {
    const images = path.join(deliveryFolder, "images");
    const outside = path.join(live.dir, "outside.png");
    fs.writeFileSync(outside, "outside");
    fs.symlinkSync(outside, path.join(images, "link.png"));
    await expectNoImage("D3", "built");

    // The folder itself is a link to the folder of the state.
    fs.rmSync(images, { recursive: true });
    fs.symlinkSync(deliveryFolder, images);
    await expectNoImage("D3", "prototype");

    // The folder of the delivery is a link to the one of another delivery.
    const other = path.join(path.dirname(deliveryFolder), "demo-delivery-0");
    fs.mkdirSync(path.join(other, "images"), { recursive: true });
    fs.writeFileSync(path.join(other, "images", "built.png"), BUILT);
    fs.rmSync(deliveryFolder, { recursive: true });
    fs.symlinkSync(other, deliveryFolder);
    await expectNoImage("D1", "built");

    // The folder of the delivery is a link out of the spec folder.
    const elsewhere = path.join(live.dir, "elsewhere");
    const linked = path.join(elsewhere, DELIVERY_ID);
    fs.mkdirSync(path.join(linked, "images"), { recursive: true });
    fs.writeFileSync(path.join(linked, "images", "built.png"), BUILT);
    fs.rmSync(deliveryFolder, { recursive: true });
    fs.symlinkSync(linked, deliveryFolder);
    await expectNoImage("D1", "built");

    // The folder above it is one.
    const deliveries = path.dirname(deliveryFolder);
    fs.rmSync(deliveries, { recursive: true });
    fs.symlinkSync(elsewhere, deliveries);
    await expectNoImage("D1", "built");
  });

  it("serves no image of another delivery, and none for an id that is not the name of a folder", async () => {
    const deliveries = path.dirname(deliveryFolder);
    for (const folder of [deliveries, path.join(deliveries, "demo-delivery-0")]) {
      fs.mkdirSync(path.join(folder, "images"), { recursive: true });
      fs.writeFileSync(path.join(folder, "images", "built.png"), BUILT);
    }
    await expectNoImage("D7", "built");
    for (const id of [".", "..", `${DELIVERY_ID}/../demo-delivery-0/images/..`, "a/../../b"]) {
      writeRecord(id);
      _resetRecordServiceForTest();
      await expectNoImage("D1", "built");
    }
  });

  it("serves no absolute path out of the folder, no SVG, no missing file and no folder", async () => {
    fs.writeFileSync(path.join(deliveryFolder, "images", "page.svg"), "<svg/>");
    await expectNoImage("D4", "built");
    await expectNoImage("D4", "prototype");
    await expectNoImage("D5", "built");
    await expectNoImage("D5", "prototype");
    // A side with no image in the record.
    await expectNoImage("D6", "built");
  });
});
