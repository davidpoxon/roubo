// The steps of a journey test. A step that fails names itself, what it expected
// and the parts of the feature that own it.

/**
 * Make the `step` of one journey: it runs `body`, and a failure says which step
 * of `caseId` it was. `owners` names the owners of a step that gives none. `note`
 * gives more text for a failure, read when the step fails.
 */
export function stepsOf(caseId: string, owners: string, note: () => string = () => "") {
  return async function step<T>(
    label: string,
    expectation: string,
    body: () => T | Promise<T>,
    stepOwners = owners,
  ): Promise<T> {
    try {
      return await body();
    } catch (cause) {
      const actual = cause instanceof Error ? cause.message : String(cause);
      throw new Error(
        `${caseId} step diverged: "${label}"\n` +
          `  expected: ${expectation}\n` +
          `  actual:   ${actual}\n` +
          `  owning slice(s): ${stepOwners}${note()}`,
        { cause },
      );
    }
  };
}

/**
 * `step`, and it notes the label of each step that passed in `executed`, for a
 * journey that asserts the order of its steps.
 */
export function trackedSteps(step: ReturnType<typeof stepsOf>, executed: string[]) {
  return async function track<T>(...args: [string, string, () => T | Promise<T>, string?]) {
    const result = await step<T>(...args);
    executed.push(args[0]);
    return result;
  };
}

/**
 * Make the `expectStep` of one journey, for a case whose steps have ids: a
 * failure names the step, both values and the owners of the step.
 */
export function stepAssertionsOf(caseId: string, owners: Record<string, string[]>) {
  return function expectStep(
    stepId: string,
    what: string,
    assertion: () => void,
    context?: { expected?: unknown; actual?: unknown },
  ): void {
    try {
      assertion();
    } catch (cause) {
      const lines = [`${caseId} drift at e2e_flow step ${stepId}: ${what}`];
      if (context && "expected" in context) {
        lines.push(`  expected: ${JSON.stringify(context.expected)}`);
      }
      if (context && "actual" in context) {
        lines.push(`  actual:   ${JSON.stringify(context.actual)}`);
      }
      lines.push(
        `  owning slice(s): ${(owners[stepId] ?? []).join(", ")}`,
        `  underlying assertion: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      throw new Error(lines.join("\n"), { cause });
    }
  };
}
