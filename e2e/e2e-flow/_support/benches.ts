// The benches of a project and their terminal sessions, as the API answers them.
import { expect, type APIRequestContext } from "@playwright/test";
import type { Bench, TerminalSession } from "@roubo/shared";

/** One bench of a project. */
export interface BenchRef {
  projectId: string;
  benchId: number;
}

/** Each bench of the project. */
export async function readBenches(request: APIRequestContext, projectId: string): Promise<Bench[]> {
  const res = await request.get(`/api/projects/${projectId}/benches`);
  expect(res.status(), `GET /api/projects/${projectId}/benches`).toBe(200);
  return (await res.json()) as Bench[];
}

/** The Spec Bench of the project, once it exists. */
export async function findSpecBench(
  request: APIRequestContext,
  projectId: string,
): Promise<Bench | undefined> {
  return (await readBenches(request, projectId)).find((bench) => bench.variant === "specbench");
}

/** The terminal sessions of the bench. The route answers with a bare array. */
export async function listSessions(
  request: APIRequestContext,
  { projectId, benchId }: BenchRef,
): Promise<TerminalSession[]> {
  const res = await request.get(`/api/projects/${projectId}/benches/${benchId}/terminals`);
  expect(res.status(), `GET the terminals of bench ${benchId} of ${projectId}`).toBe(200);
  return (await res.json()) as TerminalSession[];
}

/** The sessions of the bench that run. */
export const liveSessions = async (request: APIRequestContext, bench: BenchRef) =>
  (await listSessions(request, bench)).filter((session) => session.status === "live");

/** End each session of the bench. The sessions of a bench outlive a reset of the server. */
export async function destroyAllSessions(
  request: APIRequestContext,
  bench: BenchRef,
): Promise<void> {
  const route = `/api/projects/${bench.projectId}/benches/${bench.benchId}/terminals`;
  for (const { id } of await listSessions(request, bench)) await request.delete(`${route}/${id}`);
}
