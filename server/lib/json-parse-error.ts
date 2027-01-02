/**
 * The parse error of `raw` as a sentence clause, or null when it parses. Only
 * the place of the error is kept: a JSON.parse message can quote the input,
 * and no message may carry the content of a state file.
 */
export function jsonParseError(raw: string): string | null {
  try {
    JSON.parse(raw);
    return null;
  } catch (err) {
    const message = (err as Error).message;
    const at = /line (\d+) column (\d+)/.exec(message);
    if (at) return `invalid JSON at line ${at[1]} column ${at[2]}`;
    if (/unexpected end/i.test(message)) return "invalid JSON: unexpected end of input";
    const position = /position (\d+)/.exec(message);
    if (position) return `invalid JSON at position ${position[1]}`;
    return "invalid JSON";
  }
}
