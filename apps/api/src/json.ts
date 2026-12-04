/** JSON.stringify that survives bigints: they are written as decimal strings, so no precision is lost. */
export function stringifyJson(value: unknown, space?: number): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v), space);
}
