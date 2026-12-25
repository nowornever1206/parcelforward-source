// The current time, replaceable in tests (lock expiry and similar rules are tested with a fake clock).
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

export function setClock(fn: (() => Date) | null): void {
  override = fn;
}
