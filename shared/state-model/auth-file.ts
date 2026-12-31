import { z } from "zod";

/**
 * `auth.json`: the GitHub token of an install that is older than the plugins, or
 * one that the user put there by hand. The app reads the file and never writes it.
 */
export const PersistedAuthSchema = z.object({
  githubToken: z.string().min(1),
  // The build that wrote this file also stored these. Nothing reads them now.
  username: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  authorizedAt: z.string().optional(),
});
export type PersistedAuth = z.infer<typeof PersistedAuthSchema>;
