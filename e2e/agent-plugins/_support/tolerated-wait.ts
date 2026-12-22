/**
 * Wait until `settled` answers true, for at most `timeoutMs`.
 *
 * This is a tolerated wait: it asserts nothing and never fails. A journey uses
 * it to let the page settle before it reads a value, and the observation after
 * it reports what the page then shows, with the step and its owning slice. A
 * wait written as `expect(...).catch(() => {})` reads as an assertion and is
 * none, which the lint rule on conditional assertions refuses (#1845).
 */
export async function waitUntil(settled: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const done = await settled().catch(() => false);
    if (done || Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
