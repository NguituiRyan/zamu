// Plain string helpers. They replace regular expressions that take quadratic time on long input.

// Removes every trailing copy of one character.
export function stripTrailing(text: string, character: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === character) end -= 1;
  return text.slice(0, end);
}

// Removes the dashes at both ends of a slug.
export function trimEdgeDashes(text: string): string {
  let start = 0;
  while (start < text.length && text[start] === '-') start += 1;
  return stripTrailing(text.slice(start), '-');
}

// Joins the lines of a text with single spaces: each line is trimmed, blank lines are dropped.
export function oneLine(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
}
