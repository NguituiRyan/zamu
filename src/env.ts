type Env = Readonly<Record<string, string | undefined>>;

// What a target command (install, checks, coverage) may see of Zamu's environment: what node, npm, git and OpenSSL need to run.
export const TARGET_ENV: readonly string[] = [
  'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
  'USERNAME', 'USER', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'CI', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
];

// Zamu's secrets: no command other than Zamu's own model and SonarQube calls may see them.
export const SECRET_ENV: readonly string[] = ['ANTHROPIC_API_KEY', 'SONAR_TOKEN'];

// Names match without regard to case on Windows, as inheritedEnv in src/tirion.ts does.
function sameName(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toUpperCase() === b.toUpperCase() : a === b;
}

// The variables of env whose names are in names.
export function pickEnv(env: Env, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && names.some((allowed) => sameName(allowed, name))) out[name] = value;
  }
  return out;
}

// Every variable of env except those whose names are in names.
export function dropEnv(env: Env, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && !names.some((hidden) => sameName(hidden, name))) out[name] = value;
  }
  return out;
}
