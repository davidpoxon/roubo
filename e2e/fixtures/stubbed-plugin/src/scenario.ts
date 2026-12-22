import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ConnectionStatus,
  CurrentUser,
  FilterFacet,
  FilterFacetOption,
  IssueTypeOption,
  ListIssuesWarning,
  NormalizedComment,
  NormalizedIssue,
  ProbeAlertCategoriesResult,
  SortField,
  SourceCandidateItem,
  SourceCandidatesResponse,
} from "@roubo/plugin-sdk";

export interface ScenarioFacetOptions {
  [facetId: string]: FilterFacetOption[];
}

// JSS-WU-007 (JSS-TC-019..JSS-TC-029): one selectable option backing the searchable
// project-first picker. Extends the host-visible `SourceCandidateItem` with an
// internal `project` key so the stub can honor `scope.project` for the scoped
// categories (board / filter / epic); `project` is stripped before the item is
// returned from `getSourceOptions`.
export interface ScenarioSourceOption extends SourceCandidateItem {
  project?: string;
}

export type ScenarioSourceOptions = Partial<
  Record<"project" | "board" | "filter" | "epic", ScenarioSourceOption[]>
>;

// JSS-TC-024/JSS-TC-025 (#436): a fixture-only status category attached to a
// scenario issue so the stub's `listIssues` can mirror the real plugin's
// in-query status-category exclusion (JSS-FR-009/JSS-FR-010). The host-visible
// `NormalizedIssue` carries no category because the production plugin excludes
// server-side in JQL; `statusCategory` is stripped before an issue is returned
// from the contract.
export interface ScenarioIssue extends NormalizedIssue {
  statusCategory?: string;
}

export interface Scenario {
  pluginId: string;
  currentUser: CurrentUser;
  connectionStatus: ConnectionStatus;
  // IP-WU-064: when present, `getConnectionStatus` returns the i-th entry on the
  // i-th call (and clamps to the last entry thereafter). Lets IP-TC-169 model
  // "connected on first call, auth-problem on next call" without restarting
  // the stub process.
  connectionStatusSequence?: ConnectionStatus[];
  // IP-TC-156: when present, the connection of the stub follows a credential
  // of the host. `getConnectionStatus` reads this slot: with no value it
  // reports `auth-problem`, and with a value it reports `connectionStatus` (or
  // the sequence). So a journey can sign in through the app and see the plugin
  // take the token. The manifest that the stub runs under must declare the
  // slot, or the host refuses the read.
  connectionCredentialSlot?: string;
  sourceCandidates: SourceCandidatesResponse;
  issues: ScenarioIssue[];
  // IP-WU-069: per-call warnings returned alongside the static `issues` page.
  // When `listIssuesSequence` is set, this field is ignored.
  listIssuesWarnings?: ListIssuesWarning[];
  // IP-WU-069: when present, each `listIssues` call walks the i-th entry and
  // clamps at the last. Mirrors the connection-status pattern so IP-TC-180 can
  // model "401 warning on first pull, Dependabot rows on the next" without
  // restarting the stub process.
  listIssuesSequence?: Array<{
    items: NormalizedIssue[];
    warnings?: ListIssuesWarning[];
  }>;
  // IP-TC-167: each `probeAlertCategories` call walks the i-th entry and clamps
  // at the last. Mirrors the listIssues / connection-status pattern so a
  // single scenario can model "scope-missing on first Test connection, ok on
  // the next" without restarting the stub. When omitted, the stub returns an
  // empty `reports` array so the host's "missing report for an enabled
  // category" branch surfaces a deterministic error row.
  probeAlertCategoriesSequence?: ProbeAlertCategoriesResult[];
  commentsByExternalId: Record<string, NormalizedComment[]>;
  issueTypes: IssueTypeOption[];
  labels: string[];
  facets: FilterFacet[];
  facetOptions: ScenarioFacetOptions;
  // CLI-FR-009 (#632): the sort fields the stub declares via `getSortFields`.
  // When present and non-empty the contract exposes the method (the host
  // renders a sort picker) and `listIssues` orders the kept set source-side by
  // the requested field (`title` / `updated`). When omitted or empty the method
  // is left off the contract, so the host sees MethodNotFound and renders no
  // picker (CLI-FR-011). Existing scenarios omit it and are unaffected.
  sortFields?: SortField[];
  // IP-WU-067 (IP-TC-175): when true, the contract omits `filterFacets` and
  // `getFacetOptions` so the host's RPC layer rejects with MethodNotFound,
  // which `plugin-filter-facets.ts` maps to `COMMON_FACET_FALLBACK`. Models a
  // plugin built against host-API 1.0.0.
  omitFilterFacets?: boolean;
  // IP-WU-066 (IP-TC-172): when true, the stub exits non-zero before opening the
  // RPC channel so plugin-manager.spawnPlugin() surfaces an `rpc-init-failed`
  // entry. Drives the "plugin refuses to start" arm of the Enable-prompt
  // failure spec.
  failOnStart?: boolean;
  // JSS-WU-007 (JSS-TC-019..JSS-TC-029): the result set the stub's `getSourceOptions`
  // pages through, keyed by searchable category. Present only on scenarios
  // that declare the `searchable-categorized` shape; the synthetic `mine`
  // category is inline (no search) so it has no entry here.
  sourceOptions?: ScenarioSourceOptions;
}

const SCENARIOS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scenarios");

export function loadScenario(name: string): Scenario {
  const file = path.join(SCENARIOS_DIR, `${name}.json`);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Unknown scenario "${name}": ${file} not found.`, { cause: err });
    }
    throw err;
  }
  const parsed = JSON.parse(raw) as Scenario;
  return Object.freeze(parsed);
}
