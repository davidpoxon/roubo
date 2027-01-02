import { describe, expect, it } from "vitest";
import { jsonParseError } from "./json-parse-error.js";

describe("jsonParseError", () => {
  it("names the place of a JSON parse error and never the input", () => {
    expect(jsonParseError('{"a":1}')).toBeNull();
    expect(jsonParseError("{")).toBe("invalid JSON at line 1 column 2");
    const quoted = jsonParseError("secret-token-value");
    expect(quoted).toMatch(/^invalid JSON/);
    expect(quoted).not.toContain("secret");
  });
});
