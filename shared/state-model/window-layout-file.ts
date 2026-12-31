import { z } from "zod";

export const WindowBoundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type WindowBounds = z.infer<typeof WindowBoundsSchema>;

/** `window-layout.json`, in the data folder of the desktop app. */
export const WindowLayoutSchema = z.object({
  version: z.literal(1),
  windows: z.array(z.object({ key: z.string(), bounds: WindowBoundsSchema })),
  /** The split tree of each bench, by `<projectId>:<benchId>`. Only the page reads a tree. */
  splits: z.record(z.string(), z.unknown()),
});
export type WindowLayout = z.infer<typeof WindowLayoutSchema>;
