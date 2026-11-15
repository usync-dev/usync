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
 */
export function xmlText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}
