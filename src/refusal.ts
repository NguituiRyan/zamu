// A model call the provider refused, for example because the account hit its spending limit. The
// crew waits for it to answer again rather than treating the ticket as failed.
export const REFUSAL_PREFIX = 'provider request failed';

// Tirion failed before its first model call: the computer, not the ticket, is at fault.
export const STARTUP_PREFIX = 'Tirion did not start';

export function isRefusal(text: string): boolean {
  return text.includes(REFUSAL_PREFIX) || text.includes(STARTUP_PREFIX);
}

const PROVIDER_STATUS = /Model provider \S+ failed: (\d{3})\b/;
const WAITABLE_STATUSES = new Set([401, 403, 429, 529]);
const USAGE_LIMITS = /usage limits/i;
const NO_CONNECTION = /fetch failed/;

function statusOf(error: unknown, message: string): number | undefined {
  const own = (error as { status?: unknown } | null | undefined)?.status;
  if (typeof own === 'number') return own;
  const match = PROVIDER_STATUS.exec(message);
  return match ? Number(match[1]) : undefined;
}

// A model call that waiting cures: an account over its usage limits (400), 401, 403, 429, an overloaded model
// (529), or no connection at all. Omega throws these as a ModelProviderHttpError with a status or as a plain
// TypeError, and a workflow may flatten them into text. Any other 400 is a real error.
export function isModelWait(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const status = statusOf(error, message);
  if (status === undefined) return NO_CONNECTION.test(message);
  return WAITABLE_STATUSES.has(status) || (status === 400 && USAGE_LIMITS.test(message));
}
