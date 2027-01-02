/**
 * The text for a failed load or save of the permissions: the words of the server
 * when they say what to do, else `fallback`.
 */
export function permissionsErrorText(error: unknown, fallback: string): string {
  return error instanceof Error && /rejected because|^The permissions file /.test(error.message)
    ? error.message
    : fallback;
}
