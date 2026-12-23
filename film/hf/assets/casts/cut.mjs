// node film/assets/casts/cut.mjs [name ...]   cuts the real recordings for the film and writes casts.js. THE TABLE below is the only thing to change.
// Replayed screens are kept in video/out/frames, so a second run is quick. No text of a recording is changed, except that the path of my home folder is shortened to ~.
import { execFileSync } from "node:child_process"; import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"; import { dirname, join } from "node:path"; import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url)), video = join(here, "../../.."), root = join(video, ".."), cache = join(video, "out/frames");
const TABLE = {
  // cast: file in ../casts without .cast. play: [film second in the scene, first cast second, last cast second, speed]; the picture holds until the next one. Cast seconds below 0 count from the end.
  // focus: the words the voice is talking about; `find` is looked up on the screen at cast second `at`, so a new recording needs no row numbers.
  build: { cast: "02a-r1", play: [[0, 17.2, 38, 8], [4.5, 58.2, 62.2, 8], [5.72, 340, 343, 8], [6.72, 379.7, 381.3, 8], [7.32, 397.0, 399.0, 8]],
    focus: { brief: { at: 38, find: "docs/BRIEF.md, docs/prompts/02-tools.md" }, code: { at: 62.2, find: "src\\exec.ts · +128 −0" }, tests: { at: 343, find: "All 15 guard tests pass." }, broke: { at: 381.3, find: "npm.cmd run typecheck · exit 2" }, fixed: { at: 399, find: "src/exec.ts · +3 −1" } } },
  // Tonight: the recording that ends with the kill, and the one that begins with the restart.
  kill: { cast: "night-a", play: [[0.02, -15, -0.0, 20]], focus: { last: { at: -0.0, find: "T-002 | prepare: branch" } } },
  back: { cast: "night-b", play: [[0, 15.3, 15.5, 1], [3.9, 15.5, 66.6, 40], [5.7, 160.8, 174.6, 12]], focus: { picked: { at: 15.5, find: "picked up T-" } } },
};
mkdirSync(cache, { recursive: true }); const only = process.argv.slice(2), file = join(here, "casts.js");
const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8").replace(/^window\.CASTS = /, "").replace(/;\s*$/, "")) : {};
for (const [name, row] of Object.entries(TABLE)) {
  if (only.length && !only.includes(name)) continue;
  const src = join(root, "casts", `${row.cast}.cast`), out = join(cache, `${row.cast}.json`); if (!existsSync(src)) { console.log("no recording:", src); continue; }
  if (!existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs) console.log(execFileSync(process.execPath, [join(root, "tools/frames.mjs"), src, out, "0.1"], { cwd: join(root, "tools"), encoding: "utf8" }).trim());
  const c = JSON.parse(readFileSync(out, "utf8")), head = JSON.parse(readFileSync(src, "utf8").split("\n", 1)[0]), abs = (t) => (Object.is(t, -0) || t < 0 ? c.end + t : t), upTo = (t) => c.frames.filter((f) => f.t <= t + 1e-6).at(-1) ?? c.frames[0];
  const text = (l) => l.map((r) => r[0]).join(""), short = (s) => s.replace(/[A-Z]:\\Users\\[^\s"]*?\\zamu/g, "~\\zamu"), plain = ([raw, fg, bg, bold, dim], _i, _l, s = short(raw)) => (fg || bg || bold || dim ? [s, fg, bg, bold, dim] : [s]);
  const segments = row.play.map(([film, a, b, speed]) => [film, +(film + (abs(b) - abs(a)) / speed).toFixed(3), +abs(a).toFixed(2), +abs(b).toFixed(2)]);
  segments.forEach((s, i) => { if (segments[i + 1] && s[1] > segments[i + 1][0]) console.log(`  ${name}: stretch ${i} runs into the next one by ${(s[1] - segments[i + 1][0]).toFixed(2)} s`); });
  const keep = new Set(); for (const [, , a, b] of segments) { keep.add(upTo(a)); for (const f of c.frames) if (f.t >= a && f.t <= b) keep.add(f); }
  const focus = {}; for (const [k, f] of Object.entries(row.focus)) { const lines = upTo(abs(f.at)).lines.map(text); let r = f.last ? lines.findLastIndex((l) => l.trim()) : lines.findLastIndex((l) => l.includes(f.find)); if (r < 0) { console.log(`  ${name}: "${f.find}" is not on the screen at ${f.at} s`); continue; }
    const from = f.last ? 0 : lines[r].indexOf(f.find), to = f.last ? lines[r].trimEnd().length : from + f.find.length; focus[k] = { row: r, from, to, text: lines[r].slice(from, to) }; }
  const frames = [...keep].sort((a, b) => a.t - b.t).map((f) => { const lines = f.lines.map((l) => { const a = l.map(plain); while (a.length && !a.at(-1)[0].trim() && !a.at(-1)[2]) a.pop(); return a; }); while (lines.length && !lines.at(-1).length) lines.pop(); return { t: f.t, lines }; });
  all[name] = { cast: row.cast, command: `node ${head.title}`, recorded: new Date(head.timestamp * 1000).toISOString(), cols: c.cols, rows: c.rows, segments, focus, frames };
  console.log(name, frames.length, "screens,", segments.map((s, i) => `${row.play[i][3]}x`).join(" "), Object.entries(focus).map(([k, f]) => `${k}: row ${f.row} "${f.text}"`).join(" | "));
}
writeFileSync(file, `window.CASTS = ${JSON.stringify(all)};\n`); console.log("casts.js", (statSync(file).size / 1e3).toFixed(0), "kB");
