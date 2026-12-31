// What the agents of a v3 delivery do right now (DCB-FR-085).
//
// The record changes with the ledger and with each beat of the host, so between
// two changes it cannot show that an agent works. The kernel follows each
// agent and keeps the answer in a file beside the record, in the folder of the
// delivery. It writes the file again when an activity changes, and every
// 15 seconds else.
//
// The file is a view only. It is not part of the observation contract: a kernel
// before this file writes none, and the tab then shows the facts of the record
// alone. It holds no command and no path of a tool call. What an agent says is
// its own text.

import { z } from "zod";

/** The activity file, in the folder of the delivery. */
export const DELIVERY_ACTIVITY_FILE = "activity.jsonl";

const AgentActivitySchema = z.object({
  // The dispatch of the agent, as `host.agents[].dispatch` of the record.
  dispatch: z.string().min(1),
  // The kind of the work, such as `test`. A later kernel can add a kind.
  kind: z.string().min(1),
  // What the agent calls the work, `Run the delivery tests`, or null.
  label: z.string().nullable(),
  since: z.string().min(1),
  // The start of its last message, or null.
  said: z.string().nullable(),
});

export const DeliveryV3ActivitySchema = z.object({
  // When the kernel last looked at the agents.
  at: z.string().min(1),
  agents: z.array(AgentActivitySchema),
});

export type AgentActivity = z.infer<typeof AgentActivitySchema>;
export type DeliveryV3Activity = z.infer<typeof DeliveryV3ActivitySchema>;

/** The answer of GET .../delivery/v3/activity: null while no file tells an activity. */
export interface DeliveryV3ActivityResponse {
  activity: DeliveryV3Activity | null;
}
