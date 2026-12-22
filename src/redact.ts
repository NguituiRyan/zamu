// Replaces each known secret with [hidden]. Empty secrets are ignored.
export function hideSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce((current, secret) => (secret === '' ? current : current.split(secret).join('[hidden]')), text);
}
