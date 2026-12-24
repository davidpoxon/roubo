import request from "supertest";
import { expect, it, vi } from "vitest";

// Docker is another program, so its client is a stand-in.
const listContainers = vi.hoisted(() => vi.fn());
vi.mock("dockerode", () => ({
  default: class {
    listContainers = listContainers;
  },
}));

import router from "./containers.js";
import { appWith } from "../test/app.js";

const app = appWith("/", router);

it("GET / lists the database containers of Docker", async () => {
  listContainers.mockResolvedValue([
    {
      Id: "0123456789abcdef",
      Names: ["/db-1"],
      Image: "postgres:16",
      State: "running",
      Ports: [{ PrivatePort: 5432, PublicPort: 15432 }],
    },
    { Id: "fedcba9876543210", Names: ["/web"], Image: "nginx:1", State: "running", Ports: [] },
  ]);
  const res = await request(app).get("/").expect(200);
  expect(res.body).toEqual([
    { id: "0123456789ab", name: "db-1", image: "postgres:16", port: 15432, status: "running" },
  ]);
});

it("GET / gives an empty list when Docker does not run", async () => {
  listContainers.mockRejectedValue(new Error("connect ENOENT /var/run/docker.sock"));
  const res = await request(app).get("/").expect(200);
  expect(res.body).toEqual([]);
});
