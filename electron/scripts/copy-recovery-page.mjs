import { copyRecoveryPage } from "../dist/packaging/copy-resources.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const electronRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
await copyRecoveryPage({ repoRoot: path.dirname(electronRoot), electronRoot });
