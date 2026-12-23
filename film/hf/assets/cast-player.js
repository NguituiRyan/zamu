// Shows a real terminal recording as text. window.CASTS[name] = { cols, rows, title, frames: [{ t, lines }] }, made by casts/cut.mjs.
// mountCast(el, name, segments) returns { at(filmSeconds), speed(filmSeconds) }. at() paints the screen of that moment, so any frame can be drawn alone.
// segments: [[filmFrom, filmTo, castFrom, castTo], ...] in order; between two segments the picture holds.
(function () {
  window.CASTS = window.CASTS || {};
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  // Tirion was recorded without colour. Only its own status marks are tinted, so that the eye finds them; no text is changed.
  const tint = (text) => (/^\s*× Failed/.test(text) ? "bad" : /^\s*√ /.test(text) ? "good" : "");
  const paint = (lines) => lines.map((runs) => "<div class='cl " + tint(runs.map((r) => r[0]).join("")) + "'>" + (runs.map(([s, fg, bg, bold, dim]) =>
    fg || bg || bold || dim ? "<span style='" + (fg ? "color:" + fg + ";" : "") + (bg ? "background:" + bg + ";" : "") + (bold ? "font-weight:700;" : "") + (dim ? "opacity:.7;" : "") + "'>" + esc(s) + "</span>" : esc(s)).join("") || " ") + "</div>").join("");
  window.mountCast = function (el, name, segments) {
    const cast = window.CASTS[name]; let shown = -1;
    if (!cast) { el.textContent = "SLOT  recording " + name; return { at() {}, speed: () => 1, missing: true }; }
    const castTime = (t) => { let c = segments[0][2]; for (const [a, b, ca, cb] of segments) { if (t < a) return c; if (t < b) return ca + ((t - a) / (b - a)) * (cb - ca); c = cb; } return c; };
    const speed = (t) => { let v = 1; for (const [a, b, ca, cb] of segments) if (t >= a) v = (cb - ca) / (b - a); return v; };
    function at(t) {
      const c = castTime(t); let lo = 0, hi = cast.frames.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cast.frames[m].t <= c + 1e-6) lo = m; else hi = m - 1; }
      if (lo !== shown) { shown = lo; el.innerHTML = paint(cast.frames[lo].lines); }
    }
    at(segments[0][0]);
    return { at, speed, castTime, lines: (c) => { let k = 0; cast.frames.forEach((f, i) => { if (f.t <= c + 1e-6) k = i; }); return cast.frames[k].lines.map((r) => r.map((x) => x[0]).join("")); } };
  };
})();
