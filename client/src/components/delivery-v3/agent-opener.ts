/**
 * The name of the control of the panel "Agents" that opens the view of a unit.
 * The tab gives the focus back to it when that view closes (see `data-opens`).
 */
export function agentOpener(unit: string): string {
  return `agent:${unit}`;
}
