// A model call the provider refused, for example because the account hit its spending limit. The
// crew waits for it to answer again rather than treating the ticket as failed.
export const REFUSAL_PREFIX = 'provider request failed';

export function isRefusal(text: string): boolean {
  return text.includes(REFUSAL_PREFIX);
}
