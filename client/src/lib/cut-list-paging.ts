import type { SortSelection } from "../components/CutListSortControl";

/**
 * Where the user is in the cut list. The sort and the cursors are one value, because a cursor
 * is valid only for the sort and the filters that it was issued for (CLI-FR-008).
 */
export interface CutListPaging {
  /** Null is the natural order of the plugin (CLI-FR-010). */
  sort: SortSelection | null;
  /** The cursor that loads each page so far. The one of the first page is null. */
  cursorStack: (string | null)[];
  /** The page that shows, as an index of `cursorStack`. */
  pageIndex: number;
}

/** The first page of the cut list, with this sort. */
export const createFirstPage = (sort: SortSelection | null = null): CutListPaging => ({
  sort,
  cursorStack: [null],
  pageIndex: 0,
});

/** The keys of the collapsed groups, by project and dimension. */
export type CollapsedGroups = ReadonlyMap<string, ReadonlySet<string>>;
