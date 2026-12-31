import type { z } from "zod";

/** The first reason that content does not match its schema: its place and the message. */
export function firstSchemaIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "the file does not match its schema";
  const where = issue.path.map(String).join(".");
  return where === "" ? issue.message : `${where}: ${issue.message}`;
}
