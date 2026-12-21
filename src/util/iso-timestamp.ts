const ISO_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:[0-5]\d)$/;

/** Parse a timezone-qualified ISO date and time without accepting calendar rollovers. */
export function parseIsoTimestamp(value: string): number | undefined {
  const date = ISO_TIMESTAMP.exec(value)?.[1];
  if (date === undefined) return undefined;

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;

  // Date.parse can roll dates such as February 30 into the following month.
  const midnight = new Date(`${date}T00:00:00Z`);
  if (!midnight.toISOString().startsWith(date)) return undefined;

  return timestamp;
}
