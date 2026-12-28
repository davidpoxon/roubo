// The delivery domain's host for the Spec Bench variant (SB-FR-001, SB-FR-004).
// It answers the three VariantHostRegistry ports for a `specbench` bench:
//
//   - componentRoot: the bench workspace.
//   - verifyVariantState: the focused spec folder must still be on disk.
//   - beforeTeardown: Clear bench revokes the delivery token and drops the
//     events, the controls and the operator's last view of the delivery held for
//     the bench; the bench manager removes the workspace after that (SB-TC-005).
//
// The session writes the delivery record to `.specifications/<slug>/` inside the
// bench workspace, and the record goes with the workspace when Clear bench or
// Cleanup & Retry removes it; the client warns the operator and asks for a
// confirmation first. Nothing here ever reads, writes or removes the focused
// spec folder in the project checkout for the record: test-results.json in it
// belongs to the checkout and outlives the bench.
import fs from "node:fs";
import type { Bench } from "@roubo/shared";
import {
  registerVariantHost,
  type VariantHost,
  type VariantStateResult,
} from "../services/variant-host-registry.js";
import { revokeDeliveryToken } from "../services/delivery-token-registry.js";
import { forgetV3EventLog } from "../services/delivery-v3/event-log.js";
import { forgetBenchDeliveryRecord } from "../services/delivery-v3/record-service.js";
import { forgetV3Controls } from "../services/delivery-v3/control-store.js";

export const specbenchVariantHost: VariantHost = {
  teardownLabel: "Releasing the delivery session",

  componentRoot(bench: Bench): string {
    return bench.workspacePath;
  },

  async verifyVariantState(bench: Bench): Promise<VariantStateResult> {
    if (!bench.focusedSpecPath || !fs.existsSync(bench.focusedSpecPath)) {
      return {
        ok: false,
        error: `Spec folder not found: ${bench.focusedSpecPath ?? "(none)"}`,
      };
    }
    return { ok: true };
  },

  async beforeTeardown(bench: Bench): Promise<void> {
    // The delivery token (SB-FR-003), the events, the watch of the record file,
    // the operator's last view of the delivery (SB-FR-012) and the controls. The
    // bench manager persists the bench right after this step, so the revoked
    // hash, the empty store and the cleared last view are written down before
    // the workspace goes.
    revokeDeliveryToken(bench);
    forgetV3EventLog(bench.projectId, bench.id);
    forgetBenchDeliveryRecord(bench.projectId, bench.id);
    bench.deliveryLastViewedSeq = undefined;
    bench.deliveryLastViewedDeliveryId = undefined;
    forgetV3Controls(bench);
  },
};

/** Registers the Spec Bench host. Called once at server startup. */
export function registerSpecbenchVariantHost(): void {
  registerVariantHost("specbench", specbenchVariantHost);
}
