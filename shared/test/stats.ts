/** The value that `fraction` of `values` do not exceed, and 0 for none. */
export function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index] ?? 0;
}

/** The 95th percentile of `values`, and 0 for none. For the budget of a perf test. */
export const p95 = (values: number[]): number => percentile(values, 0.95);
