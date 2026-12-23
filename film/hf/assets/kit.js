// Tools shared by the scenes. Everything here is a pure function of time: a scene builds its parts once, then K.scene(id, draw) calls draw(t, film)
// for every seek, with t = seconds in the scene and film = seconds in the film. No layout is measured while the film plays.
(function () {
  const K = (window.KIT = {}), F = window.FILM;
  const clamp = (K.clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))), mix = (K.mix = (a, b, k) => a + (b - a) * k);
  const hash = (K.hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); });
  const ease = (K.ease = { out: (k) => 1 - Math.pow(1 - k, 4), expo: (k) => (k >= 1 ? 1 : 1 - Math.pow(2, -10 * k)), in: (k) => k * k * k, inOut: (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2), soft: (k) => k * k * (3 - 2 * k), line: (k) => k });
  const to = (K.to = (t, a, b, e = "out") => ease[e](clamp((t - a) / (b - a || 1e-6))));
  K.num = (v, d = 0) => (v === null || v === undefined || Number.isNaN(v) ? "??" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
  K.clock = (h) => { const m = Math.floor((((h % 24) + 24) % 24) * 60 + 1e-6); return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
  // Second in the scene at which a word is spoken. nth: 0 is the first time it is said. fallback: used while the line has no voice yet.
  K.say = (line, word, nth = 0, fallback = 0) => { const v = F.voice[line], w = (window.WORDS || {})[line], clean = (s) => s.toLowerCase().replace(/[^a-z0-9']/g, ""); if (!v || !w) return fallback; const hit = w.words.filter((x) => clean(x[0]) === word)[nth]; return hit ? v[1] + hit[1] : fallback; };
  K.scene = (id, draw) => {
    const [start, len] = F.scenes[id], tl = gsap.timeline({ paused: true }); let now = 0;
    const s = { get t() { return now; }, set t(v) { now = v; draw(v, start + v); } };
    tl.fromTo(s, { t: 0 }, { t: len, duration: len, ease: "none" }, 0); draw(0, start); window.__timelines[id] = tl;
  };
  const css = (el, o) => { for (const k in o) if (k[0] === "-") el.style.setProperty(k, o[k]); else el.style[k] = o[k]; }; K.css = css;
  K.el = (parent, cls, text) => { const e = document.createElement("div"); e.className = cls; if (text !== undefined) e.textContent = text; parent.appendChild(e); return e; };

  // ---- Titles. Letters keep the width of their final weight (an unseen copy holds the place), so a title never shifts while its weight moves.
  K.split = (el, mask) => { const lines = el.textContent.trim().split("\n").map((l) => l.trim().split(/\s+/)), words = lines.flat(), ends = new Set(lines.map(((n) => (l) => (n += l.length) - 1)(0))), out = []; el.textContent = ""; words.forEach((w, i) => { const box = document.createElement("span"); box.className = "k-w" + (mask ? " k-mask" : ""); const inner = document.createElement("span"); inner.style.display = "inline-block"; const letters = [...w].map((c) => { const l = document.createElement("span"); l.className = "k-l"; l.innerHTML = '<i class="k-g" aria-hidden="true"></i><b class="k-c"></b>'; l.children[0].textContent = l.children[1].textContent = c; inner.appendChild(l); return l.children[1]; }); box.appendChild(inner); el.appendChild(box); if (i < words.length - 1) el.appendChild(ends.has(i) ? document.createElement("br") : document.createTextNode(" ")); out.push({ inner, letters }); }); return out; };
  const leave = (t, out, d = 0.2) => (out === undefined ? 0 : to(t, out, out + d, "in"));
  // kinds: "lights" letters switch on like windows; "roll" words come up from behind an edge; "swell" the word grows from thin and narrow to full weight; "cut" it is simply there.
  K.title = (el, { kind = "roll", at = 0, each, out, spread = 0.55, glow = "255,190,105", seed = 1, exit = 0.2, from = 260, off }) => {
    const words = K.split(el, kind === "roll"), letters = words.flatMap((w) => w.letters), starts = words.map((_, i) => (each ? each[Math.min(i, each.length - 1)] : at + i * 0.09)), order = letters.map((_, i) => hash(seed * 31 + i * 7.7)), rank = order.map((v) => order.filter((x) => x < v).length / Math.max(1, letters.length - 1));
    return (t) => {
      const gone = leave(t, out, exit), first = Math.min(...starts, at || starts[0]); el.style.visibility = t < first - 0.4 || gone >= 1 ? "hidden" : "visible"; if (el.style.visibility === "hidden") return;
      css(el, { opacity: 1 - gone, filter: gone > 0 ? `blur(${(gone * 14).toFixed(2)}px)` : "none" });
      if (kind === "lights") letters.forEach((l, i) => { if (off !== undefined && t >= off + rank[i] * 0.3) { const d = (t - off - rank[i] * 0.3) * 30, lit = d < 1 ? 0.35 : d < 2.5 ? 0.9 : d < 4 ? 0.12 : d < 5 ? 0.5 : 0; css(l, { opacity: lit || 0.16, color: lit ? "" : "#8b93a5", textShadow: "none" }); return; } const s = at + rank[i] * spread, f = (t - s) * 30, on = f < 0 ? 0 : f < 1 ? 0.9 : f < 2.5 ? 0.18 : f < 3.5 ? 1 : f < 4.5 ? 0.55 : 1, k = to(t, s, s + 0.55, "expo"), g = f < 0 ? 0 : Math.exp(-(t - s) * 2.6); css(l, { "font-weight": Math.round(mix(300, 800, k)), opacity: f < 0 ? 0.13 * to(t, at - 0.35, at - 0.05) : on, color: f < 0 ? "#8b93a5" : "", textShadow: g > 0.02 ? `0 0 ${Math.round(18 + 46 * g)}px rgba(${glow},${(0.85 * g).toFixed(3)})` : "none" }); });
      else words.forEach((w, i) => { const s = starts[i], k = to(t, s, s + (kind === "swell" ? 0.6 : 0.7), "expo");
        if (kind === "roll") { css(w.inner, { transform: `translateY(${((1 - k) * 112).toFixed(2)}%)` }); w.letters.forEach((l, j) => css(l, { "font-weight": Math.round(mix(from, 800, to(t, s + j * 0.012, s + 0.6 + j * 0.012, "expo"))) })); }
        else if (kind === "swell") w.letters.forEach((l, j) => { const q = to(t, s + j * 0.018, s + 0.5 + j * 0.018, "expo"); css(l, { "font-weight": Math.round(mix(200, 800, q)), "font-stretch": Math.round(mix(75, 100, q)) + "%", opacity: clamp((t - s - j * 0.018) / 0.07) }); });
        else w.letters.forEach((l) => (l.style.opacity = t >= s ? 1 : 0)); });
    };
  };
  // Fixed-width figures, so that a running clock or counter stands still. Returns set(text).
  K.figures = (el, n, w = 0.6) => { el.textContent = ""; const cells = Array.from({ length: n }, () => { const c = document.createElement("span"); css(c, { display: "inline-block", textAlign: "center", width: w + "em" }); el.appendChild(c); return c; }); let last; return (text) => { if (text === last) return; last = text; const s = text.padStart(n, "\u2007"); cells.forEach((c, i) => { const ch = s[i]; c.textContent = ch === "\u2007" ? "" : ch; c.style.width = ch === "\u2007" ? "0" : ":.,".includes(ch) ? w * 0.52 + "em" : w + "em"; }); }; };

  // ---- Things that stick to the 3D world.
  K.point = (name, film) => { const p = window.FILM3D?.project?.(name, film); return p && Number.isFinite(p[0]) ? p : [960, 540, false]; };
  const NS = "http://www.w3.org/2000/svg"; K.svg = (parent) => { const s = document.createElementNS(NS, "svg"); s.setAttribute("class", "k-lines"); s.setAttribute("viewBox", "0 0 1920 1080"); s.setAttribute("data-layout-ignore", ""); parent.appendChild(s); return s; };
  K.path = (svg, o = {}) => { const p = document.createElementNS(NS, "path"); for (const [k, v] of Object.entries({ fill: "none", stroke: "#f7efdd", "stroke-width": 2, pathLength: 1, "stroke-dasharray": "1 1", "stroke-dashoffset": 1, ...o })) p.setAttribute(k, v); svg.appendChild(p); return p; };
  // A label tied to a point by a thin line: it comes out of the thing, bends once and carries the text. dx, dy: from the point to the text's near corner.
  K.pin = (parent, svg, { point, text, dx = 60, dy = -80, at, out, color = "#f7efdd", size = 28, right = dx >= 0, cls = "k-mono", weight = 500, plate = false }) => {
    const line = K.path(svg, { stroke: color, "stroke-width": 2 }), dot = document.createElementNS(NS, "rect"); for (const [k, v] of Object.entries({ width: 9, height: 9, fill: color })) dot.setAttribute(k, v); svg.appendChild(dot);
    const wide = text.length * size * (cls === "k-mono" ? 0.6 : 0.52) + (plate ? 28 : 0), tag = K.el(parent, "k-pin " + cls, text); // about how wide it is, so that it never leaves the frame
    css(tag, { color, fontSize: size + "px", lineHeight: Math.round(size * 1.3) + "px", fontWeight: weight }); if (!right) css(tag, { left: "auto", right: "1920px" }); if (plate) css(tag, { background: plate === "lit" ? color : "rgba(4,7,12,.84)", color: plate === "lit" ? "#0c121b" : color, fontWeight: plate === "lit" ? 700 : weight, padding: "4px 14px 6px", textShadow: "none" }); // lit: a name plate in the colour of its light
    return (t, film, override) => { const p = override || K.point(typeof point === "function" ? point(t, film) : point, film), gone = leave(t, out, 0.16), k = to(t, at, at + 0.35, "expo"), show = t >= at && gone < 1 && p[2] !== false; tag.style.visibility = show ? "visible" : "hidden"; line.style.opacity = dot.style.opacity = show ? 1 - gone : 0; if (!show) return;
      const x = p[0], y = p[1], ex = right ? Math.min(x + dx, 1868 - wide) : Math.max(x + dx, 32 + wide), ey = Math.max(y + dy, size); line.setAttribute("d", `M${x.toFixed(1)} ${y.toFixed(1)} L${(x + (ex - x) * 0.55).toFixed(1)} ${ey.toFixed(1)} L${ex.toFixed(1)} ${ey.toFixed(1)}`); line.setAttribute("stroke-dashoffset", (1 - k).toFixed(4)); dot.setAttribute("x", (x - 4.5).toFixed(1)); dot.setAttribute("y", (y - 4.5).toFixed(1));
      const w = to(t, at + 0.14, at + 0.5, "expo"); css(tag, { opacity: 1 - gone, transform: `translate(${(ex + (right ? 12 : -12)).toFixed(1)}px,${(ey - size * 0.68).toFixed(1)}px)`, clipPath: right ? `inset(-10% ${((1 - w) * 100).toFixed(2)}% -10% -2%)` : `inset(-10% -2% -10% ${((1 - w) * 100).toFixed(2)}%)` }); }; };

  // ---- Sheets: real screens and pages, 1920 px wide at scale 1.
  // Puts a flat 1920x1080 element on four corners (top left, top right, bottom right, bottom left): the picture on the monitor before the match cut.
  K.warp = (el, q, w = 1920, h = 1080) => { const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q, dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3, d = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / d, i = (dx1 * sy - sx * dy1) / d; const a = x1 - x0 + g * x1, b = x3 - x0 + i * x3, c = y1 - y0 + g * y1, e = y3 - y0 + i * y3; css(el, { transformOrigin: "0 0", transform: `matrix3d(${[a / w, c / w, 0, g / w, b / h, e / h, 0, i / h, 0, 0, 1, 0, x0, y0, 0, 1].map((v) => +v.toFixed(9)).join(",")})` }); };
  // A camera over a flat sheet. keys: { t, x, y, s, fx, fy, ease, from, go }: at second t the sheet's point (x, y) stands at the frame's point (fx, fy) at scale s; `ease` is for the way to this key, which begins at `from` (or when the key before is left, at its `go`).
  K.camera = (keys) => (t) => { let a = keys[0], b = keys[0], k = 0; for (let i = 1; i < keys.length; i++) { if (t >= keys[i - 1].t) { a = keys[i - 1]; b = keys[i]; k = to(t, b.from ?? a.go ?? a.t, b.t, b.ease || "inOut"); } } const f = (n, d) => mix(a[n] ?? d, b[n] ?? d, k), s = Math.exp(mix(Math.log(a.s), Math.log(b.s), k)); return { s, x: f("fx", 960) - f("x", 960) * s, y: f("fy", 540) - f("y", 540) * s }; };
  // A full-frame stage lies on the booth's monitor until second `full` of the scene; on that frame the monitor is the frame (match cut).
  K.onMonitor = (el, t, film, full) => { if (t < full && window.FILM3D?.rect) K.warp(el, FILM3D.rect("monitor", film)); else el.style.transform = "none"; };
  K.place = (el, c) => css(el, { transformOrigin: "0 0", transform: `translate(${c.x.toFixed(2)}px,${c.y.toFixed(2)}px) scale(${c.s.toFixed(5)})` });
  K.on = (c, x, y) => [c.x + x * c.s, c.y + y * c.s];

  // A real page photographed by shots/capture.mjs, or a marked slot while the picture does not exist. Page units are the page's own CSS pixels.
  K.page = (parent, name, say) => { const s = (window.SHOTS || {})[name], sheet = K.el(parent, "k-sheet"); if (!s) { css(sheet, { width: "1360px", height: "820px" }); const slot = K.el(sheet, "k-slot"); K.el(slot, "k-mono", `SLOT  ${name}\n${say || ""}`); return { sheet, shot: { w: 1360, h: 820, marks: {}, text: {} }, empty: true, lift: () => () => {} }; }
    css(sheet, { width: s.w + "px", height: s.h + "px" }); const img = (p) => { const i = document.createElement("img"); i.src = s.src; i.alt = ""; css(i, { position: "absolute", left: "0", top: "0", width: s.w + "px", height: s.h + "px" }); p.appendChild(i); return i; }; img(sheet); const shade = K.el(sheet, ""); css(shade, { position: "absolute", inset: "0", background: s.light ? s.bg : "#04070d", opacity: 0 }); // a light page fades into its own paper, a dark one into the night
    // The part being spoken about comes forward: the same picture again, cut to that part, over the darkened page.
    const lift = (box, { at, out, zoom = 1.06, dark = 0.72, radius = 8 }) => { const w = K.el(sheet, ""); css(w, { position: "absolute", left: box[0] + "px", top: box[1] + "px", width: box[2] + "px", height: box[3] + "px", overflow: "hidden", borderRadius: radius + "px", transformOrigin: "50% 50%" }); const i = img(w); css(i, { left: -box[0] + "px", top: -box[1] + "px" }); return (t) => { const k = to(t, at, at + 0.45, "out") * (1 - leave(t, out, 0.25)); css(w, { opacity: k > 0 ? 1 : 0, transform: `scale(${mix(1, zoom, k).toFixed(4)})`, boxShadow: `0 ${(18 * k).toFixed(1)}px ${(46 * k).toFixed(1)}px rgba(${s.light ? "17,24,39" : "0,0,0"},${((s.light ? 0.26 : 0.65) * k).toFixed(3)})` }); return k * dark; }; };
    return { sheet, shot: s, light: !!s.light, bg: s.bg, shade, lift, dim: (v) => (shade.style.opacity = v.toFixed(3)) }; };

  // Room for type on a page: its lower part fades into the page's own paper (light) or into the night (dark). Belongs to the page, so it opens and closes with it. Returns set(0..1).
  K.paper = (parent, page, height = 640, solid = 30) => { const e = K.el(parent, ""), c = page.light ? page.bg : "rgba(4,7,13,.95)", end = page.light ? page.bg.replace(/rgb\(([^)]+)\)/, "rgba($1, 0)") : "rgba(4,7,13,0)"; e.setAttribute("data-layout-ignore", ""); css(e, { position: "absolute", left: "0", right: "0", bottom: "0", height: height + "px", background: `linear-gradient(0deg, ${c} ${solid}%, ${end})`, opacity: 0 }); if (page.light) parent.style.background = page.bg; return (v) => (e.style.opacity = v.toFixed(3)); };

  // A real recording as a full-frame sheet. focus(name) gives the place of a line on the sheet, light(t, list) dims the other lines and underlines the words.
  K.cell = { w: 15.6, h: 31, left: 24, top: 13 };
  K.recording = (parent, name) => { const cast = (window.CASTS || {})[name], sheet = K.el(parent, "k-sheet"); css(sheet, { width: "1920px", height: "1080px" }); const term = K.el(sheet, "k-term"); css(term, { position: "absolute", left: K.cell.left + "px", top: K.cell.top + "px", width: "1880px", height: "1054px" }); term.setAttribute("data-layout-allow-overflow", "");
    const player = window.mountCast(term, name, cast ? cast.segments : [[0, 1, 0, 1]]), box = (f) => { const q = cast?.focus?.[f]; return q ? [K.cell.left + q.from * K.cell.w, K.cell.top + q.row * K.cell.h, (q.to - q.from) * K.cell.w, K.cell.h] : [24, 500, 600, 31]; };
    const light = (t, list) => { let row = -1, k = 0; for (const f of list) if (t >= f.at) { const v = to(t, f.at, f.at + 0.25) * (1 - leave(t, f.out, 0.2)); if (v > 0) { row = cast?.focus?.[f.name]?.row ?? -1; k = v; } } for (let i = 0; i < term.children.length; i++) term.children[i].style.opacity = i === row ? 1 : mix(1, 0.2, k).toFixed(3); };
    return { sheet, term, cast, player, box, light }; };
  // A window with a title bar that shows a real recording: one row for each line of the log, newest at the bottom; the date at the left edge is cut off,
  // and a line that the terminal wrapped shows its first row and "…". at(film seconds in the scene); rows() = the lines on the screen; place(row, column) in frame units.
  K.terminal = (parent, name, { left, top, width, rows, scale = 1.13, title, note, cut = 11 }) => {
    const BAR = 58, LH = K.cell.h * scale, box = K.el(parent, "k-mono"), body = K.el(box, ""), bar = K.el(box, ""), head = K.el(bar, "", title), side = K.el(bar, "", note), lamp = K.el(bar, ""), rec = K.recording(body, name), wide = Math.floor((width - 40) / (K.cell.w * scale)); let all = [], shown = [];
    box.setAttribute("data-layout-allow-overflow", ""); box.setAttribute("data-layout-allow-overlap", ""); body.setAttribute("data-layout-allow-overflow", "");
    css(box, { position: "absolute", left: left + "px", top: top + "px", width: width + "px", height: BAR + rows * LH + 24 + "px", background: "rgba(7,11,17,.96)", border: "2px solid #46536a", boxShadow: "0 30px 90px rgba(0,0,0,.7)", overflow: "hidden" });
    css(bar, { position: "absolute", left: "0", right: "0", top: "0", height: BAR + "px", background: "#1a2230" }); css(body, { position: "absolute", left: "20px", top: BAR + "px", width: width - 20 + "px", height: rows * LH + 24 + "px", overflow: "hidden" });
    css(lamp, { position: "absolute", left: "24px", top: "21px", width: "16px", height: "16px", borderRadius: "50%", background: "#46e08a" }); css(head, { position: "absolute", left: "58px", top: "0", fontSize: "34px", lineHeight: "56px", fontWeight: "700", color: "#f7efdd", whiteSpace: "pre" }); css(side, { position: "absolute", right: "26px", top: "0", fontSize: "28px", lineHeight: "56px", color: "#b9b2a2" });
    const x0 = -(K.cell.left + cut * K.cell.w) * scale, y0 = 12 - K.cell.top * scale; let last = -1;
    const at = (t) => {
      rec.player.at(t); const kids = [...rec.term.children]; if (kids.length !== last || kids.some((e) => e.style.display === "" && !e.dataset.seen)) {
        const text = kids.map((e) => e.textContent), starts = (i) => /^20\d\d-\d\d-\d\dT/.test(text[i] || ""); shown = [];
        kids.forEach((e, i) => { e.dataset.seen = "1"; if (!starts(i)) return void (e.style.display = "none"); const more = text[i + 1] !== undefined && text[i + 1].trim() && !starts(i + 1), full = text[i].trimEnd(); if (more || full.length > cut + wide) e.textContent = full.slice(0, cut + wide - 1) + "\u2026"; shown.push(e.textContent); }); kids.filter((e) => e.style.display !== "none").slice(0, -rows).forEach((e) => (e.style.display = "none")); last = kids.length; all = shown;
      }
      K.place(rec.sheet, { x: x0, y: y0, s: scale }); return shown;
    };
    const row = (i) => i - Math.max(0, shown.length - rows), place = (i, column) => [left + 2 + 20 + (column - cut) * K.cell.w * scale, top + 2 + BAR + 12 + (row(i) + 1) * LH];
    return { box, body, head, side, lamp, rec, at, place, rows: () => all, height: BAR + rows * LH + 28 };
  };
  // A line drawn under words on a sheet, in frame units, and a big word tied to it.
  K.underline = (svg, color = "#ffb35c", width = 6) => { const p = K.path(svg, { stroke: color, "stroke-width": width, "stroke-linecap": "butt" }); return (t, at, out, a, b) => { const k = to(t, at, at + 0.32, "out"), g = leave(t, out, 0.14); p.style.opacity = t >= at ? 1 - g : 0; p.setAttribute("d", `M${a[0].toFixed(1)} ${a[1].toFixed(1)} L${b[0].toFixed(1)} ${b[1].toFixed(1)}`); p.setAttribute("stroke-dashoffset", (1 - k).toFixed(4)); }; };
  // An opening that grows out of a lamp: the page is seen through a circle around a point of the frame.
  K.iris = (el, p, k, soft = 0) => { const far = Math.hypot(Math.max(p[0], 1920 - p[0]), Math.max(p[1], 1080 - p[1])); css(el, { visibility: k <= 0 ? "hidden" : "visible", clipPath: k >= 1 ? "none" : `circle(${(k * far).toFixed(1)}px at ${p[0].toFixed(1)}px ${p[1].toFixed(1)}px)` }); };
  K.night = window.NIGHT || { files: [], tickets: [], log: [], restarts: [] };
})();
