import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type APIRequestContext } from "@playwright/test";
import {
  parseDeliveryV3Record,
  type DeliveryV3Layer,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import { DELIVERY_RECORD_FILE, type DeliveryLaunchDescriptor } from "@roubo/shared/delivery-bench";
import { registerFixtureProject } from "./scenario.js";
import { TC_006_PLAN } from "./testbench-plan.js";

// A scripted stand-in for the delivery core (DCB-TC-025, DCB-TC-028,
// DCB-TC-032): it writes the record file of contract 3 into the spec folder of
// a Spec Bench's workspace, as the kernel does. The bench reads each fact of
// its Delivery tab from that file, so the record is all a journey of the
// board needs. The kernel can also take the token of the delivery from the
// bench, read the controls and send events, as far as a journey needs. It is
// not a copy of the kernel.
//
// The bench is a real Spec Bench of a real fixture project: the project's repo
// is `git init`-ed with a spec folder, and the bench attaches to the delivery,
// so no session launches. Each record is checked against the v3 reader before
// it is written, so a script that writes a record the bench cannot read fails
// here, not on the screen.

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE_RECORD = path.resolve(
  here,
  "../../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);

export const KERNEL_SPEC_SLUG = TC_006_PLAN.specSlug;

// The screen fixtures (DCB-WU-028): with ROUBO_E2E=1 the server registers the
// project `demo` with the bench `fixture`, whose Delivery tab shows the fixture
// file of the screen that `delivery-state` names, with no kernel and no bench
// workspace. The record of a fixture is the record that the kernel would write.
const SCREEN_FIXTURES = path.resolve(here, "../../../shared/delivery-v3/fixtures/screens");

/** The path of the client that opens the Delivery tab on the fixture of `screen`. */
export function screenFixturePath(screen: string): string {
  return `/projects/demo/benches/fixture?delivery-state=${encodeURIComponent(screen)}`;
}

/** The record of the fixture of `screen`, or null for a screen with no record. */
export function screenFixtureRecord(screen: string): Record<string, unknown> | null {
  const file = path.join(SCREEN_FIXTURES, `${screen}.json`);
  const fixture = JSON.parse(fs.readFileSync(file, "utf8")) as {
    record: Record<string, unknown> | null;
  };
  return fixture.record;
}

/** The cases of the test plan in the fixture of `screen`: none when the file holds none. */
export function screenFixtureCases(screen: string): Array<{ id: string; title: string }> {
  const file = path.join(SCREEN_FIXTURES, `${screen}.json`);
  const fixture = JSON.parse(fs.readFileSync(file, "utf8")) as {
    cases?: Array<{ id: string; title: string }>;
  };
  return fixture.cases ?? [];
}

/** A layer with no PR, no wait and no obligation, on `base`. */
export function scriptedLayer(
  unit: string,
  state: DeliveryV3Layer["state"],
  extra: Partial<DeliveryV3Layer> = {},
): DeliveryV3Layer {
  return {
    unit,
    base: null,
    state,
    pr: null,
    head: null,
    checks: "none",
    wait: null,
    forge: null,
    owed: null,
    ...extra,
  };
}

/** A wait that began `minutes` ago. */
export function waitSince(
  reason: string,
  minutes: number,
  on: string[] = [],
): NonNullable<DeliveryV3Layer["wait"]> {
  return { reason, since: new Date(Date.now() - minutes * 60_000).toISOString(), on };
}

export interface ScriptedStack {
  id: string;
  layers: DeliveryV3Layer[];
}

/** One stack: `lower`, and the open layer of the unit `upper` on it. */
export function stackOfTwo(lower: DeliveryV3Layer, upper: string): ScriptedStack[] {
  return [{ id: "s1", layers: [lower, scriptedLayer(upper, "open", { base: lower.unit })] }];
}

/**
 * `stacks` stacks of `perStack` layers (DCB-TC-031, DCB-TC-036): 50 units in
 * 10 stacks by default. In each stack the first layer is merged or ready on
 * the trunk, the second is published, and each other layer is planned.
 */
export function stacksOfSize(stacks = 10, perStack = 5): ScriptedStack[] {
  const id = (index: number) => `WU-${String(index).padStart(3, "0")}`;
  return Array.from({ length: stacks }, (_, stack) => ({
    id: `s${stack + 1}`,
    layers: Array.from({ length: perStack }, (_, index) => {
      const number = 400 + stack * perStack + index;
      const unit = id(stack * perStack + index + 1);
      const pr = { number, url: `https://github.com/demo/roubo/pull/${number}` };
      if (index === 0) {
        return stack % 2 === 0
          ? scriptedLayer(unit, "merged")
          : scriptedLayer(unit, "ready", { pr, checks: "passed" });
      }
      if (index === 1) return scriptedLayer(unit, "published", { pr, checks: "pending" });
      return scriptedLayer(unit, "planned", { base: id(stack * perStack + index) });
    }),
  }));
}

export interface ScriptedBench {
  projectId: string;
  benchId: number;
  recordPath: string;
}

/**
 * Registers a fixture project with a spec folder, creates a Spec Bench that
 * attaches to its delivery, and waits until the workspace holds the spec
 * folder, where the kernel writes the record.
 */
export async function createScriptedBench(
  request: APIRequestContext,
  projectId: string,
): Promise<ScriptedBench> {
  await registerFixtureProject(request, {
    projectId,
    gitInit: true,
    seedSpecs: [{ slug: KERNEL_SPEC_SLUG, testCases: TC_006_PLAN }],
  });
  const created = await request.post(`/api/projects/${projectId}/benches`, {
    data: {
      variant: "specbench",
      focusedSpecPath: `.specifications/${KERNEL_SPEC_SLUG}`,
      delivery: { mode: "attach" },
    },
  });
  expect(created.status(), "create the Spec Bench").toBe(201);
  const bench = (await created.json()) as { id: number; workspacePath: string };
  const specFolder = path.join(bench.workspacePath, ".specifications", KERNEL_SPEC_SLUG);
  await expect
    .poll(() => fs.existsSync(specFolder), {
      message: "the bench workspace holds the spec folder",
      timeout: 20_000,
    })
    .toBe(true);
  return {
    projectId,
    benchId: bench.id,
    recordPath: path.join(specFolder, DELIVERY_RECORD_FILE),
  };
}

/** What a read of the controls answers: the controls above `after`. */
export interface ScriptedControlRead {
  controls: Array<Record<string, unknown>>;
  latestSeq: number;
}

/**
 * The kernel of one bench. It writes the record (`write`, `writeStacks`), and,
 * once it has attached to the bench with the token the bench hands out, it
 * reads the controls (`readControls`) and sends events (`sendEvents`) as the
 * session of a delivery does.
 */
export class ScriptedKernel {
  private seq = 0;
  private descriptor: DeliveryLaunchDescriptor | undefined;
  // Each delivery has its own id, as the server keeps the events of a delivery
  // under it. A repeat of a test on the same server starts another delivery.
  private readonly deliveryId = `scripted-${randomUUID()}`;

  constructor(
    private readonly bench: ScriptedBench,
    private readonly request: APIRequestContext,
  ) {}

  /** Takes the token of the delivery from the bench, once. */
  async attach(): Promise<DeliveryLaunchDescriptor> {
    if (this.descriptor !== undefined) return this.descriptor;
    const res = await this.request.post(
      `/api/projects/${this.bench.projectId}/benches/${this.bench.benchId}/delivery/attach`,
    );
    expect(res.status(), "the bench hands out the token of the delivery").toBe(201);
    this.descriptor = (await res.json()) as DeliveryLaunchDescriptor;
    return this.descriptor;
  }

  /** Reads the controls of the bench above `after`, with no wait. */
  async readControls(after = 0): Promise<ScriptedControlRead> {
    const { controlsUrl, token } = await this.attach();
    const url = new URL(controlsUrl);
    url.searchParams.set("after", String(after));
    const res = await this.request.get(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status(), "the bench answers the read of the controls").toBe(200);
    return (await res.json()) as ScriptedControlRead;
  }

  /** Sends a batch of events, and answers the status and body of the reply. */
  async sendEvents(events: unknown[]): Promise<{ status: number; body: unknown }> {
    const { eventUrl, token } = await this.attach();
    const res = await this.request.post(eventUrl, {
      headers: { Authorization: `Bearer ${token}` },
      data: { events },
    });
    return { status: res.status(), body: (await res.json()) as unknown };
  }

  /** The record of the next `seq` with these stacks, from the record fixture. */
  recordOf(
    stacks: ScriptedStack[],
    patch: Partial<DeliveryV3Record> = {},
    titles: Record<string, string> = {},
  ): DeliveryV3Record {
    const base = JSON.parse(fs.readFileSync(BASE_RECORD, "utf8")) as DeliveryV3Record;
    const now = new Date().toISOString();
    const layers = stacks.flatMap((stack) => stack.layers.map((layer) => ({ stack, layer })));
    const open = layers.filter(
      ({ layer }) => layer.state !== "planned" && layer.state !== "merged",
    );
    this.seq += 1;
    return {
      ...base,
      delivery_id: this.deliveryId,
      spec_slug: KERNEL_SPEC_SLUG,
      seq: this.seq,
      updated_at: now,
      host: { ...base.host, run_seen_at: now },
      plan: {
        ...base.plan,
        units: layers.map(({ stack, layer }) => ({
          id: layer.unit,
          title: titles[layer.unit] ?? `Unit ${layer.unit}`,
          kind: "code" as const,
          repo: "roubo",
          stack: stack.id,
          depends_on: layer.base === null ? [] : [layer.base],
          role: "coder",
          model: "model-a",
          effort: "medium",
          est_cost_usd: 1,
          est_minutes: 10,
        })),
      },
      stacks: stacks.map((stack) => ({
        id: stack.id,
        repo: "roubo",
        status: stack.layers.every((layer) => layer.state === "merged") ? "merged" : "open",
        layers: stack.layers,
      })),
      open: {
        count: open.length,
        cap: 0,
        units: open.map(({ layer }) => layer.unit),
        ready_units: open
          .filter(({ layer }) => layer.state === "ready")
          .map(({ layer }) => layer.unit),
      },
      units: layers.map(({ layer }) => ({
        id: layer.unit,
        status:
          layer.state === "merged"
            ? ("merged" as const)
            : layer.state === "planned"
              ? ("planned" as const)
              : layer.state === "open"
                ? ("started" as const)
                : ("done" as const),
        attempt: 1,
        rounds: layer.owed?.round ?? 0,
        head: layer.head,
        pr: layer.pr,
        checks: layer.checks,
        wait: null,
        cost_usd: 0,
        phase_times: { agent: 0, checks: 0, operator_merge: 0, kernel: 0, other_wait: 0 },
      })),
      decisions: [],
      gates: [],
      ...patch,
    };
  }

  /**
   * Writes a record as the kernel does: a whole file put in place, so the
   * bench never reads half of one.
   */
  write(record: DeliveryV3Record): void {
    const read = parseDeliveryV3Record(record);
    expect(read.ok, read.ok ? "" : read.errors.join("; ")).toBe(true);
    const temp = `${this.bench.recordPath}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
    fs.renameSync(temp, this.bench.recordPath);
  }

  /** Writes the record of these stacks, and answers it. */
  writeStacks(
    stacks: ScriptedStack[],
    patch: Partial<DeliveryV3Record> = {},
    titles: Record<string, string> = {},
  ): DeliveryV3Record {
    const record = this.recordOf(stacks, patch, titles);
    this.write(record);
    return record;
  }
}
