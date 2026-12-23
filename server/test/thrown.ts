/**
 * What `run` throws, or what its promise rejects with. It throws when `run`
 * does neither, so the test fails.
 *
 * It keeps the assertions on an error out of a `catch` block, where they run
 * only when the code under test throws (#1845).
 */
export async function thrownBy(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error("expected a throw, and nothing was thrown");
}
