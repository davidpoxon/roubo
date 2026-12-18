import type { BenchResults, Case, CaseStatus } from "@roubo/shared/testbench-contracts";
import { useTestbenchPlan } from "../../hooks/useTestbenchPlan";
import { ApiError } from "../../lib/api";
import { STATUS_DOT_CLASSES, type StatusTone } from "../ui/styles";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The cases view of the v3 Delivery tab (DCB-WU-003, DCB-TC-017): each case
// of the test plan of the workspace with its result, as the TestBench reads
// them today (GET .../testbench/plan). The record of contract 3 names no case,
// so the plan and the results of the workspace are the whole source. A case
// that the plan retired or superseded is left out. A result that the plan no
// longer holds current (its case changed since it was judged) shows as stale.
//
// The view holds no control: a result is written by the TestBench and by the
// verification, not here.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

const STATUS_TONE: Record<CaseStatus, StatusTone> = {
  passed: "active",
  failed: "error",
  blocked: "error",
  in_progress: "preparing",
  not_started: "idle",
};

const STATUS_LABEL: Record<CaseStatus, string> = {
  passed: "passed",
  failed: "failed",
  blocked: "blocked",
  in_progress: "in progress",
  not_started: "not run",
};

interface CaseRow {
  id: string;
  title: string;
  status: CaseStatus;
  stale: boolean;
}

function rowsOf(
  cases: readonly Case[],
  results: BenchResults | null,
  currentCaseIds: readonly string[] | undefined,
): CaseRow[] {
  const current = currentCaseIds === undefined ? null : new Set(currentCaseIds);
  return cases
    .filter((planCase) => planCase.lifecycle === undefined)
    .map((planCase) => {
      const result = results?.caseResults[planCase.id];
      const recorded = result !== undefined && result.orphaned !== true;
      return {
        id: planCase.id,
        title: planCase.title,
        status: recorded ? (result.statusOverride?.status ?? result.derivedStatus) : "not_started",
        stale: recorded && current !== null && !current.has(planCase.id),
      };
    });
}

// `12 of 28 passed`, then each other result that a case has: `1 failed`.
function countsText(rows: readonly CaseRow[]): string {
  const count = (status: CaseStatus) => rows.filter((row) => row.status === status).length;
  const others = (["failed", "blocked", "in_progress"] as const)
    .map((status) => ({ status, n: count(status) }))
    .filter((part) => part.n > 0)
    .map((part) => `${String(part.n)} ${STATUS_LABEL[part.status]}`);
  return [`${String(count("passed"))} of ${String(rows.length)} passed`, ...others].join(" · ");
}

export default function V3CasesView({
  projectId,
  benchId,
}: {
  projectId: string;
  benchId: number;
}) {
  const plan = useTestbenchPlan(projectId, benchId);
  const rows =
    plan.data === undefined
      ? []
      : rowsOf(plan.data.plan.cases, plan.data.results, plan.data.currentCaseIds);

  return (
    <section data-testid="v3-cases" aria-labelledby="v3-cases-title" className={RAIL_PANEL}>
      <header className={`${RAIL_PANEL_HEADER} justify-between`}>
        <h3 id="v3-cases-title" className={EYEBROW}>
          Cases
        </h3>
        {plan.data !== undefined && (
          <span data-testid="v3-cases-counts" className="font-mono text-12 text-text-secondary">
            {countsText(rows)}
          </span>
        )}
      </header>
      <div className={RAIL_PANEL_BODY}>
        {plan.isPending && (
          <p role="status" className="text-13 text-text-secondary">
            Reading the test plan...
          </p>
        )}
        {plan.isError && (
          <p data-testid="v3-cases-unread" className="text-13 text-text-secondary">
            {plan.error instanceof ApiError && plan.error.status === 404
              ? "The workspace has no test plan to read."
              : "The test plan of the workspace cannot be read now."}
          </p>
        )}
        {plan.data !== undefined && rows.length === 0 && (
          <p className="text-13 text-text-secondary">The test plan has no case.</p>
        )}
        {rows.length > 0 && (
          <ul aria-label="Cases" className="flex flex-col divide-y divide-border">
            {rows.map((row) => (
              <li
                key={row.id}
                data-testid={`v3-case-${row.id}`}
                data-status={row.status}
                className="flex min-w-0 items-baseline gap-2 py-1.5 text-13"
              >
                <span
                  aria-hidden="true"
                  className={`inline-block h-2 w-2 shrink-0 self-center rounded-full ${STATUS_DOT_CLASSES[STATUS_TONE[row.status]]}`}
                />
                <span className="shrink-0 font-mono text-12 text-text-secondary">{row.id}</span>
                <span
                  data-testid="v3-case-title"
                  className="min-w-0 flex-1 break-words text-text-body"
                >
                  {row.title}
                </span>
                <span data-testid="v3-case-status" className="shrink-0 text-12 text-text-secondary">
                  {row.stale ? `${STATUS_LABEL[row.status]}, stale` : STATUS_LABEL[row.status]}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
