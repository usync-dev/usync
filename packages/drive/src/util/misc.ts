export function delay(time: number) {
  return new Promise((resolve) => setTimeout(resolve, time));
}

export function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}
