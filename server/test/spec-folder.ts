import fs from "node:fs";
import path from "node:path";

/** The folder of the spec `slug` in `repo`, which it makes when it is not there. */
export function specDir(repo: string, slug: string): string {
  const dir = path.join(repo, ".specifications", slug);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write the manifest of a spec, and give its path. A string goes in as it is. */
export function writeManifest(repo: string, slug: string, manifest: unknown): string {
  const target = path.join(specDir(repo, slug), "manifest.json");
  fs.writeFileSync(
    target,
    typeof manifest === "string" ? manifest : `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return target;
}
