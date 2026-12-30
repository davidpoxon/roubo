import type { ProjectIntegrationState } from "@roubo/shared";
import type { SortSelection } from "../components/CutListSortControl";

/**
 * Where the user is in the cut list. The sort and the cursors are one value, because a cursor
 * is valid only for the sort and the filters that it was issued for (CLI-FR-008).
 */
export interface CutListPaging {
  /**
   * The integration that the sort and the cursors belong to, from `integrationKey`. It is null
   * until the integration of the project is known.
   */
  integration: string | null;
  /** Null is the natural order of the plugin (CLI-FR-010). */
  sort: SortSelection | null;
  /** The cursor that loads each page so far. The one of the first page is null. */
  cursorStack: (string | null)[];
  /** The page that shows, as an index of `cursorStack`. */
  pageIndex: number;
}

/** The integration of a project with its sources, as one text to compare. */
export const integrationKey = (state: ProjectIntegrationState | undefined): string | null =>
  state ? JSON.stringify(state.effective) : null;

/** The first page of the cut list, with this sort. */
export const createFirstPage = (
  integration: string | null,
  sort: SortSelection | null = null,
): CutListPaging => ({
  integration,
  sort,
  cursorStack: [null],
  pageIndex: 0,
});

/** The keys of the collapsed groups, by project and dimension. */
export type CollapsedGroups = ReadonlyMap<string, ReadonlySet<string>>;
