export function delay(time: number) {
  return new Promise((resolve) => setTimeout(resolve, time));
}

export function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Normalizes an XML leaf value to a string. Parsers may return text as a string,
 * coerce numeric-looking text to a number, or yield `{}` for an empty element.
 * An element with attributes is an object holding its text under `#text`, e.g.
 * lighttpd's `<D:getlastmodified ns0:dt="dateTime.rfc1123">...</D:getlastmodified>`.
 */
export function xmlText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object" && "#text" in value) {
    return xmlText((value as { "#text": unknown })["#text"]);
  }
  return "";
}
