import { z } from "zod";
import { AgentPostureSchema } from "../agent-launch-descriptor-schema.js";

/**
 * The one per-project agent permissions model (AP-FR-016), and the content of
 * `permissions/<projectId>.json`. Two axes: a universal
 * `posture` every agent plugin maps to its own native mechanism, and the
 * fine-grained allow/ask/deny rule strings only plugins declaring the rules
 * capability honour. Core stores and unions the rule strings; it never parses
 * their vocabulary, so no agent-specific wire type reaches these shared types.
 *
 * All three rule tiers are stored for every project. Which of them a given agent
 * can actually carry is a separate question, answered per agent by
 * `AgentPermissionsCapabilities.ruleTiers`, so switching a project's agent never
 * discards a rule the previous one honoured.
 */
export const ProjectPermissionsSchema = z.object({
  allow: z.array(z.string()).default([]),
  deny: z.array(z.string()).default([]),
  // A file from before the ask rules has none.
  ask: z.array(z.string()).default([]),
  // optional for legacy state files written before the posture axis was added
  posture: AgentPostureSchema.optional(),
});
type StoredPermissions = z.infer<typeof ProjectPermissionsSchema>;
/** The permissions of a request, which can leave out the ask rules. */
export type ProjectPermissions = Omit<StoredPermissions, "ask"> &
  Partial<Pick<StoredPermissions, "ask">>;
