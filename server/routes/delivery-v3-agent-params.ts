// The model and the effort of a Spec Bench's main delivery session
// (DCB-WU-008), mounted under /api/projects beside the delivery routes.
//
// Base: /api/projects/:projectId/benches/:id/delivery
//
//   PUT /agent-params
//     body {model?, effort?}
//     -> 200 {agentParams}: the bench keeps the body as its deliveryAgentParams,
//            and each later launch, resume or launch again of its main session
//            hands them to the agent as per-launch settings. A key that is
//            absent leaves the setting of the project or of Roubo in effect, so
//            `{}` clears the choice.
//        400 INVALID_BODY + field: the body is not an object of these keys, or
//            a value is not a non-empty string
//        400 INVALID_AGENT_PARAMS + field: the delivery agent of the bench does
//            not declare the value in its configSchema, or declares no choice
//            for the field (see checkDeliveryAgentParams in
//            services/delivery-agent-params.ts). The choice probes of the
//            agent run first; a field whose probe fails takes any non-empty
//            string.
//        404 NOT_FOUND: no such bench. 404 NOT_SPEC_BENCH: not a Spec Bench
//
// The delivery agent of a bench is the agent plugin chosen at set-up, or the
// default agent plugin, resolved as a launch resolves it.
import { Router } from "express";
import rateLimit from "express-rate-limit";
import * as benchManager from "../services/bench-manager.js";
import * as stateService from "../services/state.js";
import {
  checkDeliveryAgentParams,
  deliveryAgentIdOf,
  freshenDeliveryAgentChoices,
} from "../services/delivery-agent-params.js";
import { specBenchOf } from "./delivery-v3.js";

export {
  checkDeliveryAgentParams,
  declaredAgentParamChoices,
  deliveryAgentIdOf,
  type DeliveryAgentParamsCheck,
} from "../services/delivery-agent-params.js";

const router = Router();

// A write changes the bench and saves state.json (CodeQL
// js/missing-rate-limiting). The set-up dialog writes once for each choice.
const agentParamsRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

router.put(
  "/:projectId/benches/:id/delivery/agent-params",
  agentParamsRateLimiter,
  async (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const agentId = deliveryAgentIdOf(bench.deliveryAgentPluginId);
    const fresh = await freshenDeliveryAgentChoices(agentId);
    const checked = checkDeliveryAgentParams(req.body, agentId, fresh);
    if (!checked.ok) {
      res.status(400).json({ error: checked.error, code: checked.code, field: checked.field });
      return;
    }
    bench.deliveryAgentParams = checked.params;
    if (benchManager.isBenchLive(bench.projectId, bench.id)) {
      stateService.updateBench(stateService.toPersistedBench(bench));
    }
    res.json({ agentParams: checked.params });
  },
);

export default router;
