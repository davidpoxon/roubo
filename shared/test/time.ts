/** The time `seconds` after `from`, or before it when `seconds` is negative. */
export function secondsAfter(from: string, seconds: number): string {
  return new Date(Date.parse(from) + seconds * 1000).toISOString();
}
