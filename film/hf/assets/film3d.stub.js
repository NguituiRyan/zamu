// Stand-in for film3d.js while the 3D is being made: old stills behind the scenes and the same camera sums, so labels land where they should. Never in the final film.
(function () {
  const V = { hero: [[-9, 2.1, 21], [2, 6.2, -10], 40], dusk: [[-9, 2.1, 21], [2, 6.2, -10], 40], gate: [[-2, 1.7, 7.5], [6, 2.1, -4], 38], bench: [[-3.4, 1.9, 4.2], [-7.2, 1.35, -1.7], 34], booth: [[10.4, 1.9, 3.4], [11, 1.45, -3], 36], book: [[10.86, 1.62, -1.56], [10.88, 1.03, -2.12], 40] };
  const WHEN = [[0, "dusk"], [4.5, "booth"], [6.6, "book"], [12.4, "hero"], [24.2, "hero"], [26.2, "bench"], [31.6, "gate"], [33.7, "booth"], [35.4, "hero"], [38, "booth"], [57, "bench"], [64.6, "gate"], [73, "hero"], [78, "hero"], [92, "hero"], [108, "booth"], [117.4, "hero"]];
  const win = (i) => [((i % 11) - 5) * 3.1, 2.15 + (4 - Math.floor(i / 11)) * 3, -13], NAMED = { gateLamp: [2.6, 3.9, -3.0], gate: [4.2, 1.3, -2.6], bench: [-7.2, 1.2, -1.7], parcel: [-7, 1.2, -1.5], book: [10.65, 1.05, -2.15], monitor: [11.42, 1.72, -3.4], deskLamp: [10.32, 1.62, -2.36] };
  const view = (t) => { let v = "hero"; for (const [a, n] of WHEN) if (t >= a) v = n; return v; }, sub = (a, b) => a.map((x, i) => x - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const pics = {}; let last = 0; for (const n in V) { const i = (pics[n] = new Image()); i.onload = () => api.draw(last); i.src = `assets/shots/stub/${n}.jpg`; }
  const api = (window.FILM3D = {
    stub: true,
    draw(t) { last = t; const c = document.getElementById("world"); if (!c) return; const g = c.getContext("2d"), i = pics[view(t)]; g.fillStyle = "#070b12"; g.fillRect(0, 0, 1920, 1080); if (i.complete && i.naturalWidth) g.drawImage(i, 0, 0, 1920, 1080); if (t > 81.4 && t < 85.2) { g.fillStyle = "rgba(2,3,6,.86)"; g.fillRect(0, 0, 1920, 1080); } },
    covered: (t) => FILM.full.some(([a, b]) => t >= a && t < b),
    project(p, t) { if (typeof p === "string") p = p.startsWith("window:") ? win(+p.slice(7)) : NAMED[p] || [0, 0, -13]; const [eye, look, fov] = V[view(t)], f = unit(sub(look, eye)), r = unit(cross(f, [0, 1, 0])), u = cross(r, f), d = sub(p, eye), z = dot(d, f), k = 540 / Math.tan((fov * Math.PI) / 360) / z; return [960 + dot(d, r) * k, 540 - dot(d, u) * k, z > 0]; },
    rect(name, t) { const k = FILM.scenes.build[0], v = Math.min(1, Math.max(0, (t - k) / 2)), e = v * v * (3 - 2 * v), q = [[886, 368], [1216, 368], [1216, 566], [886, 566]], full = [[0, 0], [1920, 0], [1920, 1080], [0, 1080]]; return q.map((p, i) => p.map((x, j) => x + (full[i][j] - x) * e)); },
  });
})();
