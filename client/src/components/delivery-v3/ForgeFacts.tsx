import type { ReactNode } from "react";
import type {
  ForgeContext,
  ForgeFacts as ForgeFactsModel,
} from "@roubo/shared/delivery-v3/selectors/can-merge";

// The forge facts of a layer (DCB-WU-029, DCB-TC-125): its pull request, the
// merge state, the draft flag, the short head and each required context with
// its result, from `layers[].forge` of the record.
//
// `ForgeFactRows` gives them as rows of a list of facts (a `dl` of two
// columns): the unit view and the merge view hold them. `ForgeSummary` gives
// them in two short lines, for the layer of the board. Each result reads as
// text, so the facts read the same with each color set to gray.

/** One row of a list of facts: its label and its value. */
export function FactRow({
  label,
  testId,
  children,
}: {
  label: string;
  testId?: string | undefined;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-text-secondary">{label}</dt>
      <dd data-testid={testId} className="min-w-0 break-words text-text-body">
        {children}
      </dd>
    </>
  );
}

function resultClass(result: string): string {
  if (result === "passed") return "text-success-text";
  if (result === "failed") return "text-danger-text";
  return "text-text-secondary";
}

function resultMark(result: string): string {
  if (result === "passed") return "✓";
  if (result === "failed") return "✗";
  return "·";
}

function ContextItem({ context }: { context: ForgeContext }) {
  return (
    <li
      data-testid="forge-context"
      data-context={context.name}
      data-result={context.result}
      className={resultClass(context.result)}
    >
      <span aria-hidden="true">{resultMark(context.result)} </span>
      <span className="font-mono">{context.name}</span> {context.result}
    </li>
  );
}

/**
 * The forge facts as rows of a list of facts. `prText` takes the place of the
 * number of the PR, such as the text of a URL that fails its check.
 */
export function ForgeFactRows({ facts, prText }: { facts: ForgeFactsModel; prText?: ReactNode }) {
  return (
    <>
      <FactRow label="Pull request" testId="forge-pr">
        {prText ??
          (facts.pr === null ? "no pull request" : <span className="font-mono">#{facts.pr}</span>)}
      </FactRow>
      <FactRow label="Merge state" testId="forge-merge-state">
        {facts.mergeState ?? "not in the record"}
      </FactRow>
      <FactRow label="Draft" testId="forge-draft">
        {facts.draft ?? "not in the record"}
      </FactRow>
      <FactRow label="Head" testId="forge-head">
        {facts.head === null ? "no head" : <span className="font-mono">{facts.head}</span>}
      </FactRow>
      <FactRow label="Required checks" testId="forge-required">
        {facts.required.length === 0 ? (
          "none in the record"
        ) : (
          <ul className="flex flex-col">
            {facts.required.map((context) => (
              <ContextItem key={`${context.source}:${context.name}`} context={context} />
            ))}
          </ul>
        )}
      </FactRow>
    </>
  );
}

/**
 * The forge facts in two short lines, for the layer of the board: the pull
 * request, the merge state, the draft flag, the count of the required checks
 * that passed and the head, then each required check by its name.
 */
export function ForgeSummary({ facts }: { facts: ForgeFactsModel }) {
  const parts: { key: string; text: string; mono: boolean }[] = [];
  if (facts.pr !== null) parts.push({ key: "pr", text: `#${facts.pr}`, mono: true });
  if (facts.mergeState !== null) parts.push({ key: "state", text: facts.mergeState, mono: false });
  if (facts.draft === "yes") parts.push({ key: "draft", text: "draft", mono: false });
  if (facts.required.length > 0) {
    parts.push({
      key: "required",
      text: `${facts.passed} of ${facts.required.length} required passed`,
      mono: false,
    });
  }
  if (facts.head !== null) parts.push({ key: "head", text: facts.head, mono: true });
  return (
    <div
      data-testid="layer-forge"
      data-draft={facts.draft ?? ""}
      className="flex min-w-0 flex-col gap-0.5 text-12 text-text-secondary"
    >
      {parts.length > 0 && (
        <span className="flex min-w-0 flex-wrap gap-x-2">
          {parts.map((part) => (
            <span
              key={part.key}
              data-testid={`layer-forge-${part.key}`}
              className={part.mono ? "font-mono" : undefined}
            >
              {part.text}
            </span>
          ))}
          {facts.draft === "no" && <span className="sr-only">no draft</span>}
        </span>
      )}
      {facts.required.length > 0 && (
        <ul aria-label="Required checks" className="flex min-w-0 flex-wrap gap-x-2 text-11">
          {facts.required.map((context) => (
            <ContextItem key={`${context.source}:${context.name}`} context={context} />
          ))}
        </ul>
      )}
    </div>
  );
}
