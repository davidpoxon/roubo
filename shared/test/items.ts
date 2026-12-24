/** The item at `index`, which the test knows is there. */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

/** `value`, which the test knows is there. `label` names it in the failure. */
export function need<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`expected ${label} to be there`);
  return value;
}

/** The item with this id, which the test knows is there. */
export function withId<T extends { id: string }>(items: readonly T[], id: string): T {
  return need(
    items.find((item) => item.id === id),
    id,
  );
}
