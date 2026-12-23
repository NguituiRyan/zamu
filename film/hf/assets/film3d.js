// The whole film in 3D: where the camera is and what the world does at every second. Loaded after night.js, shots.js and world.js.
//   FILM3D.draw(t)            draws film second t into <canvas id="world">; does nothing while a full-screen page hides it
//   FILM3D.covered(t)         true while a page fills the frame
//   FILM3D.project(p, t)      [x, y, in front] in 1920x1080; p = [x,y,z] or a name: window:<file index>, gate, gateLamp, bench, parcel, monitor, book, deskLamp
//   FILM3D.rect("monitor", t) its four corners on screen, clockwise from top left; exactly the full frame when the push-in ends
//   FILM3D.hour(t)            the clock of the time-lapse (hours, 22.5 = half past ten)
// Everything is a pure function of t. Times are offsets into the scene table (window.FILM), so a moved scene takes its camera with it.
(function () {
  const Z = window.ZamuWorld, FILM = window.FILM || { total: 125, scenes: { book: [0, 12.4], backlog: [12.4, 9.6], crew: [22, 16], build: [38, 9], "own-gate": [47, 10], ticket: [57, 21], plug: [78, 5.6], back: [83.6, 8.4], night: [92, 16], morning: [108, 9.4], end: [117.4, 7.6] }, full: [[40, 47], [47, 57], [61.75, 64.55], [68.75, 71.75], [73.1, 75], [78, 81.35], [109.5, 117.4]], cover: { build: [2, 9], "ticket-diff": [4.75, 7.55], "ticket-gate": [11.75, 14.75], "ticket-merged": [16.1, 18], plug: [0, 3.35], morning: [1.5, 9.4] }, black: [82.9333, 83.6] };
  const N0 = window.NIGHT || {}, { smooth, clamp, lerp, path, hash, slotAt, SLOTS, COLS, LAMP, LAMP_GREEN, BX, BZ, BOOTH, SCREEN } = Z;
  // The ticket of the ticket scene is the one whose pull request was photographed (the same rule as in ticket.html).
  const shot = /in (\S+)/.exec(window.SHOTS?.pr?.text?.title || "")?.[1], chosen = (N0.tickets || []).find((x) => x.path === shot && x.status === "landed"), N = { files: [], tickets: [], log: [], restarts: [], ...N0, hero: N0.hero ?? chosen?.id };
  const plan = Z.layOut(N), at = (scene, x) => FILM.scenes[scene][0] + x, on = (t, a, b) => smooth(a, b, t), B = (x) => x, K = (x) => at("backlog", x), R = (x) => at("crew", x), D = (x) => at("build", x), T = (x) => at("ticket", x), P = (x) => at("plug", x), A = (x) => at("back", x), G = (x) => at("night", x), M = (x) => at("morning", x), E = (x) => at("end", x);
  const slotOf = (i) => plan.slotOf[i] ?? -1, spot = (i) => { const s = slotOf(i); return slotAt(s < 0 ? 0 : s).toArray(); }, heroSlot = plan.hero ? slotOf(plan.hero.window) : -1, W18 = spot(18), HW = heroSlot >= 0 ? slotAt(heroSlot).toArray() : [7.75, 8.17, -13];
  const start = N.start ?? 15, end = N.end ?? 22, landed = (N.tickets || []).filter((x) => x.status === "landed" && slotOf(x.window) >= 0), parked = (N.tickets || []).filter((x) => x.status === "parked" && slotOf(x.window) >= 0), evening = (h) => (h >= 18.6 ? h : null);
  const FLAT = D(FILM.cover.build[0]), DEAD = P(FILM.cover.plug[1]) + 0.05, FOV1 = 30, MON = [BOOTH.x + SCREEN.x, BOOTH.y + SCREEN.y, BOOTH.z + SCREEN.z], MEYE = MON[2] + SCREEN.h / 2 / Math.tan((FOV1 * Math.PI) / 360);

  // ---- camera: [time, eye, look, field of view] ----
  const move = (keys, o) => { const f = path(keys.map(([t, e, l, v, s]) => [t, [...e, ...l, v], s]), o); return (t) => { const p = f(t); return { eye: p.slice(0, 3), look: p.slice(3, 6), fov: p[6] }; }; };
  const add = (a, b) => a.map((x, i) => x + b[i]);
  const near = (w, dx, dz) => [w[0] + dx, Math.max(w[1] - 1.4, 5.0), w[2] + dz];
  const CAM = [
    // Down from the street, past the red lamp, through the hatch, on to the page; out again into the dark; along the four lights; into the monitor.
    [0, move([
      [B(0), [-13.6, 4.9, 26.5], [3.2, 3.5, -10], 40], [B(2.1), [-12.2, 4.6, 24.6], [3.4, 3.4, -10], 40], [B(4.3), [-1.2, 3.1, 12.5], [6.4, 2.7, -6], 39], [B(6.0), [8.9, 2.05, 3.0], [10.8, 1.3, -3], 39], [B(7.3), [10.84, 1.5, -1.76], [10.87, 1.04, -2.27], 37], [B(11.2), [10.85, 1.45, -1.83], [10.88, 1.04, -2.28], 36],
      [K(0), [10.3, 1.8, 2.6], [10.5, 1.4, -3], 42], [K(2.4), [-2.2, 4.4, 20.4], [-0.5, 2.2, -13], 51], [K(8.2), [1.6, 4.2, 18.9], [0.7, 2.2, -13], 51],
      [R(2.5), near(W18, -2.6, 13.4), add(W18, [-0.6, -1.3, 0]), 27], [R(3.5), near(W18, -2.1, 12.6), add(W18, [-0.6, -1.2, 0]), 27], [R(5.4), [-5.0, 1.85, 1.75], [-7.0, 0.72, -1.7], 35], [R(9.75), [-5.5, 1.7, 1.2], [-7.05, 0.8, -1.7], 34],
      [R(10.95), [0.1, 2.0, 3.4], [2.2, 2.55, -4], 38], [R(11.45), [0.45, 2.05, 3.1], [2.3, 2.6, -4], 38], [R(12.7), [9.1, 1.95, 1.9], [10.6, 0.95, -2.5], 38], [R(13.1), [8.9, 2.0, 2.3], [10.4, 1.0, -2.6], 39], [R(15.1), [1.2, 3.5, 14.6], [1.7, 1.3, -8], 54],
      [FLAT - 1.05, [9.6, 2.1, 5.4], [11.0, 1.7, -3.4], 40], [FLAT, [MON[0], MON[1], MEYE], [MON[0], MON[1], MON[2]], FOV1]])],
    // With the parcel: folded, tied, checked, wheeled to the gate, let in, up to its window.
    [T(0) - 0.6, move([
      [T(0), [-5.75, 1.95, 1.2], [-7.15, 0.82, -1.6], 34], [T(2.9), [-6.15, 1.78, 0.8], [-7.1, 0.88, -1.6], 33], [T(4.6), [-5.35, 1.72, 0.85], [-6.35, 1.0, -1.65], 34], [T(7.6), [-4.9, 1.78, 1.7], [-6.1, 0.98, -1.55], 36], [T(8.5), [-2.4, 1.75, 4.9], [-3.6, 0.95, -0.4], 38], [T(9.8), [1.0, 1.75, 6.6], [3.2, 2.1, -3.4], 40], [T(11.6), [1.7, 1.95, 5.4], [3.3, 2.45, -3.6], 38],
      [T(14.7), [1.9, 2.05, 5.0], [3.6, 2.45, -3.6], 38], [T(17.1), [2.35, 2.2, 4.1], [4.3, 2.6, -4], 38], [T(18.3), add(HW, [-3.6, -2.6, 13.6]), add(HW, [0.9, -0.5, 0]), 34], [T(18.9), add(HW, [-3.9, -2.6, 13.9]), add(HW, [0.8, -0.5, 0]), 34], [T(21.4), add(HW, [-9.5, -3.2, 25.5]), add(HW, [-2.6, -1.6, 0]), 40]])],
    // One wide place for the cut of the power and for its return.
    [P(0), move([[P(2.9), [-6.6, 2.7, 21.5], [1.8, 5.9, -11], 45], [A(0.6), [-7.4, 2.9, 21.7], [1.8, 6.5, -11], 45], [A(8.4), [-10.4, 3.4, 22.6], [2.8, 5.0, -11], 43]], { from: 0.5, to: 0.6 })],
    // The same place seven hours earlier, in daylight; then up and back while the hours run.
    [G(0), move([[G(0), [-10.4, 3.4, 22.6], [2.8, 5.0, -11], 43], [G(3.2), [-11.8, 4.6, 25.2], [5.6, 2.2, -11], 45], [G(15.2), [-14.6, 8.6, 29.0], [7.2, 1.4, -11], 45], [M(1.5), [-14.4, 8.2, 28.2], [7.0, 1.6, -11], 44]], { from: 0.5 })],
    [E(0) - 0.6, move([[E(-0.4), [-9.6, 5.8, 24.4], [6.0, 5.2, -12], 42], [E(7.6), [-13.4, 11.2, 32.5], [7.4, 6.1, -12], 41]], { from: 0.35, to: 0.25 })],
  ];
  const cam = (t) => { let c = CAM[0][1]; for (const [a, f] of CAM) if (t >= a - 1e-6) c = f; return c(t); };

  // ---- the clock ----
  const begin = (N.tickets || []).find((x) => x.id === N.restarts?.[0]?.ticket)?.end ?? start, [L0, L1] = N.lapse || [G(0.5), G(14.8)], lapse = path([[L0, begin], [L1, end]].map(([a, b]) => [a, b]), { from: 1, to: 1 }), whenAt = (h) => (h <= begin + 1e-6 ? -1 : end > begin ? L0 + ((h - begin) / (end - begin)) * (L1 - L0) : L0), cutHour = N.restarts?.[0]?.at ?? null, darkHour = evening(cutHour ?? 0) ?? 20.4, ticketHour = evening(plan.hero?.end ?? 0) ?? 19.6;
  // The film opens at ten at night, at the bad moment; while the page fills the frame the clock goes back to dusk, where the shift begins.
  const TEN = evening(end) ? 22 : 18.78;
  // Before sunrise the sky is the evening's played backwards: 06:24 is this film's 18:32.
  const dawn = (t) => (end > 18.7 ? lerp(end, 18.62, on(t, M(-0.3), M(1.6))) : end), hour = (t) => (t < T(-1) ? lerp(TEN, lerp(18.78, 19.35, on(t, B(10.2), K(-0.3))), on(t, B(8.4), B(9.6))) : t < P(0) ? ticketHour : t < G(0) ? darkHour : t < M(-0.3) ? lapse(t) : t < E(-1) ? dawn(t) : lerp(18.82, 19.0, on(t, E(0), E(7.6))));

  // ---- windows ----
  const byEnd = (h) => { const w = new Float32Array(SLOTS); for (const x of landed) if (x.end <= h + 1e-6) w[slotOf(x.window)] = 1; return w; }, all = byEnd(1e9), none = new Float32Array(SLOTS), beforeTen = byEnd(TEN), tagsTen = Array.from({ length: SLOTS }, (_, s) => (parked.some((x) => x.end <= TEN && slotOf(x.window) === s) ? 1 : 0)), beforeCut = byEnd(cutHour ?? end), beforeHero = byEnd((plan.hero?.end ?? end) - 1e-4), tagsAll = Array.from({ length: SLOTS }, (_, s) => (parked.some((x) => slotOf(x.window) === s) ? 1 : 0)), arrivals = landed.map((x) => [slotOf(x.window), whenAt(x.end)]), refusals = parked.map((x) => [slotOf(x.window), whenAt(x.end ?? end)]);
  const pulse = (u) => (u < 0 ? 0 : Math.min(1, u / 0.07) * Math.exp(-u * 2.6)); // the short bloom on the wall when a light goes on
  // A relay closing: a few seeded misfires, then steady with a small surge.
  const relay = (t, a, seed) => { const u = t - a; if (u < 0) return 0; if (u < 0.42) { const f = Math.floor(u * 30); return hash(seed * 17.3 + f * 3.1) > 0.62 - u ? 0.35 + 0.65 * hash(seed + f) : 0; } return 1 + 0.35 * Math.exp(-(u - 0.42) * 6); };

  // ---- the page: real lines of the log ----
  const line = (e) => ({ time: e.at.slice(0, 5), text: e.text, mark: / landed/.test(e.text) ? "landed" : / parked/.test(e.text) ? "parked" : undefined }), told = (N.log || []).filter((e) => /T-\d+ (landed|parked)|picked up T-/.test(e.text)).map(line), planned = (N.log || []).filter((e) => /planned T-/.test(e.text)).map(line);
  // The page of the opening: the last merge before ten, what the agent handed in, and the line that sends it back (cut after the reason).
  const badAt = (FILM.bad || {}).index, tenPage = badAt ? (() => { const id = FILM.bad.ticket, up = N.log.slice(0, badAt), back = N.log.slice(badAt).find((e) => e.text.startsWith(id + " sent back")), won = up.filter((e) => / landed/.test(e.text)).slice(-1), said = up.filter((e) => e.text.startsWith(id + " | fix:")).slice(-1); return [...won.map(line), ...said.map((e) => ({ ...line(e), text: e.text.replace(" | ", ", ") })), { ...line(back), text: back.text.replace(/( failed): .*$/, "$1"), mark: "parked" }]; })() : null;
  const lastRows = (list, most) => { const out = []; let rows = 0; for (const e of list.slice().reverse()) { rows += Math.ceil(e.text.length / 42); if (out.length && rows > most) break; out.unshift(e); } return out; }, lastPage = lastRows(told, 7), // as many of the last lines as the camera sees
    firstPage = planned.slice(0, 2), writing = (list, k) => { if (!list.length) return null; const size = (l) => world?.booth.count(l) ?? 0, done = size(list.slice(0, -1)), sum = size(list); return { entries: list, chars: lerp(done, sum, k) }; };

  // ---- the parcel's way ----
  const BENCH = [BX, 1.135, BZ + 0.1], CHECK = [BX + 0.93, 1.135, BZ + 0.1], EDGE = [BX + 1.45, 1.15, BZ + 0.1], ONCART = [-4.5, 0.757, 0.12], road = path([[T(8.35), [-4.5, 0.12]], [T(8.9), [-2.6, 0.62]], [T(9.7), [1.9, 0.8]], [T(10.4), [4.7, -0.2]], [T(10.9), [5.55, -1.55]]]), yardWay = path([[T(15.25), [5.55, -1.55]], [T(16.35), [6.35, -5.6]], [T(17.3), [HW[0], -11.6]]]);
  const cartAt = (t) => { const p = t < T(14) ? road(t) : yardWay(t), q = t < T(14) ? road(t + 0.04) : yardWay(t + 0.04), o = t < T(14) ? road(t - 0.04) : yardWay(t - 0.04), dx = q[0] - o[0], dz = q[1] - o[1], moving = Math.hypot(dx, dz) > 1e-4; return { p, turn: moving ? Math.atan2(-dz, dx) : t < T(8.6) ? 0 : t < T(14) ? 1.02 : 1.3, moving }; };
  const goods = (t) => {
    if (t < T(0) - 1) return t < R(3) ? { at: BENCH, turn: 0.12, glow: t < K(0) ? 0.6 : 0 } : { at: BENCH, turn: 0.12, fold: lerp(0.12, 1, on(t, R(6.0), R(9.2))), tied: on(t, R(9.4), R(10)), glow: 0.5 * on(t, R(4.3), R(5)) };
    if (t >= A(-1)) { if (t >= G(0)) return t < E(-1) ? null : null; const step = N.restarts?.[0]?.step; return { at: step === "check" ? CHECK : BENCH, turn: 0.12, glow: 0.5 }; }
    if (t >= P(0)) return { at: N.restarts?.[0]?.step === "check" ? CHECK : BENCH, turn: 0.12, glow: 0.5 };
    const fold = on(t, T(0.2), T(2.0)), tied = on(t, T(1.8), T(3.0)), s1 = on(t, T(3.2), T(4.45)), s2 = on(t, T(7.6), T(7.95)), s3 = clamp((t - T(7.95)) / 0.4), base = { fold, tied, glow: 0.55, turn: lerp(0.12, 0, s1) };
    if (t < T(7.6)) return { ...base, at: BENCH.map((x, i) => lerp(x, CHECK[i], s1)) }; if (t < T(7.95)) return { ...base, at: CHECK.map((x, i) => lerp(x, EDGE[i], s2)) };
    if (t < T(8.35)) { const k = s3 * s3 * 0.6 + s3 * 0.4; return { ...base, at: EDGE.map((x, i) => lerp(x, ONCART[i], k) + (i === 1 ? 0.07 * Math.sin(Math.PI * s3) : 0)), turn: lerp(0, -0.9, Math.sin(Math.PI * Math.min(1, s3 * 1.2)) * 0.9), pitch: 0 }; }
    if (t < T(17.3)) { const c = cartAt(t); return { ...base, at: [c.p[0], 0.757 + (c.moving ? 0.006 * Math.sin(t * 41) : 0), c.p[1]], turn: c.turn }; }
    const up = on(t, T(17.3), T(18.5)), into = on(t, T(18.45), T(18.75)); if (t > T(18.8)) return null; return { ...base, at: [HW[0], lerp(0.9, HW[1] - 0.05, up), lerp(-11.7, -12.95, into)], turn: 0.35 * (1 - up) + 0.06 * Math.sin((t - T(17.3)) * 3) * (1 - into), scale: 1 - 0.35 * into, rope: into < 0.6 };
  };

  // ---- the state of the world at second t ----
  const eyes = (t) => { const c = cam(t), f = c.look.map((x, i) => x - c.eye[i]), l = Math.hypot(...f); return { ...c, f: f.map((x) => x / l), dist: l }; };
  const seesRoad = (c) => { const [fx, fy, fz] = c.f, r = [-fz, 0, fx], rl = Math.hypot(r[0], r[2]), rx = r[0] / rl, rz = r[2] / rl, ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy, k = Math.tan((c.fov * Math.PI) / 360); for (let a = -1; a <= 1; a += 0.25) for (let b = -1; b <= 0.6; b += 0.2) { const y = fy + uy * b * k; if (y > -0.004) continue; const d = -c.eye[1] / y, x = c.eye[0] + d * (fx + (rx * a * 16) / 9 * k + ux * b * k), z = c.eye[2] + d * (fz + (rz * a * 16) / 9 * k + uz * b * k); if (z > -0.6 && d < 70) return true; } return false; };
  const between = (t, a, b, s = 0.6) => on(t, a - s, a) * (1 - on(t, b, b + s));
  function state(t) {
    const c = eyes(t), h = hour(t), s = { eye: c.eye, look: c.look, fov: c.fov, near: c.eye[2] < 3 ? 0.06 : 0.2, hour: h, time: t, frame: Math.round(t * 30), windows: all, tags: tagsAll, gate: 0, boom: 0, bench: 1, check: 0, desk: 1, parcel: goods(t), rain: 0.7, off: [] };
    if (t < K(-0.6)) { // book
      s.windows = beforeTen; s.tags = tagsTen; s.moon = 1.1; s.exposure = lerp(1.22, 1, on(t, B(5), B(7)));
      s.page = writing(tenPage || lastPage, on(t, B(6.5), B(10.6)) * 0.999); s.deskLamp = lerp(0.8, 0.3, on(t, B(5), B(7))); s.deskFill = lerp(1, 0.45, on(t, B(5), B(7))); s.gateGlow = 1 - on(t, B(5.3), B(6.9)); s.street = lerp(1, 0.35, on(t, B(10.2), K(-0.6))); if (t > B(7)) s.off = ["bench", "benchFill", "door", "parcel", "sun"];
    } else if (t < T(-1)) { // backlog, crew, build
      const close = between(t, R(5.0), R(9.2), 0.9); s.windows = none; s.tags = none; s.street = lerp(0.35, 1, on(t, R(13.2), R(14.6))) * (1 - close); s.door = 1 - close; s.deskLamp = t < R(0) ? lerp(0.3, 0.8, on(t, K(-0.4), K(0.6))) : 0.8; s.deskFill = t < R(0) ? lerp(0.45, 1, on(t, K(-0.4), K(0.6))) : 1; s.bench = on(t, R(4.1), R(4.35)) * lerp(0.7, 1, on(t, R(9), R(11))); s.gateGlow = relay(t, R(10.1), 5) * (t > R(10.1) ? 1 : 0); s.desk = t < K(0.75) ? 1 : relay(t, R(11.9), 9); s.monitor = Math.max(t < K(0.75) ? 1 : 0, on(t, R(12), R(12.3)));
      s.page = t < K(1) ? writing(tenPage || lastPage, 0.999) : writing(firstPage.slice(0, 1), on(t, R(11.3), R(13.5)));
      // The scout's torch: across the whole house, then to one window.
      const beam = path([[K(0.9), [-18, 8.5, -13]], [K(2.6), [0, 7.4, -13]], [K(4.35), [18, 8.6, -13], "stop"], [K(6.6), [6, 9.6, -13]], [K(8.8), [W18[0] + 2.5, W18[1] - 0.6, -13]], [R(1.6), [W18[0], W18[1], -13]], [R(4), [W18[0], W18[1], -13]]])(t), wide = lerp(0.36, 0.17, on(t, K(6.5), R(1.6)));
      s.torch = { on: on(t, K(0.95), K(1.1)) * (1 - on(t, R(3.9), R(4.5))) * lerp(0.62, 0.2, on(t, K(6.5), R(1.6))), from: [beam[0] * 0.55 - 2, 1.75, 4.2], to: beam, angle: wide }; s.plates = on(t, R(1.4), R(2.1)) * (1 - on(t, R(4), R(4.6))); s.plateGlow = 0.12;
    } else if (t < P(0)) { // ticket
      const green = t >= T(FILM.cover["ticket-gate"][1] - 0.45); s.gate = green ? 1 : 0; s.boom = on(t, T(14.95), T(15.85)) * (1 - on(t, T(17.6), T(18.3))); /* closes behind the parcel, while the page is up */ s.exposure = lerp(1, 1.3, on(t, T(16.3), T(17.5))); s.check = t < T(4.3) ? 0.25 : 1; s.bench = lerp(0.62, 1, on(t, T(7.6), T(9.2))); if (t > T(8)) s.check = lerp(1, 0.4, on(t, T(8), T(9))); const w = beforeHero.slice(), light = T(18.75), u = t - light, f = new Float32Array(SLOTS); if (heroSlot >= 0) { w[heroSlot] = u > 0 ? Math.min(1, u / 0.1) : 0; f[heroSlot] = 1.5 * pulse(u); } s.windows = w; s.flash = f; s.tags = none.map((_, i) => (parked.some((x) => slotOf(x.window) === i && x.end <= (plan.hero?.end ?? 0)) ? 1 : 0));
      s.plates = on(t, T(18.0), T(18.3)) * (1 - on(t, T(19.6), T(20.6))); s.plateGlow = 0.14; const cc = cartAt(t); s.cart = { at: cc.p, turn: t < T(8.35) ? 0 : cc.turn, roll: (t < T(14) ? cc.p[0] + 4.5 : 10 + Math.abs(cc.p[1])) / 0.3 }; if (t < T(8.35)) s.cart = { at: [-4.5, 0.12], turn: 0, roll: 0 };
      if (s.parcel?.rope) s.rope = [s.parcel.at[0], s.parcel.at[1] + 0.12, HW[1] + 2.1, s.parcel.at[2]]; s.street = s.door = s.desk = s.monitor = on(t, T(7.6), T(9.2)); // from nothing: these lamps cost time and cannot be seen from the bench
    } else if (t < G(0)) { // plug, back
      s.windows = beforeCut; s.tags = none; s.check = N.restarts?.[0]?.step === "check" ? 1 : 0; s.moon = 1.25;
      if (t >= DEAD - 1e-3) { const w = new Float32Array(SLOTS), order = (x) => A(1.75) + (x < 6 ? 5 - x : x - 6) * 0.19 + (x < 6 ? 0 : 0.1) + hash(x * 5.1) * 0.12; for (let i = 0; i < SLOTS; i++) w[i] = beforeCut[i] * relay(t, order(i % COLS), i + 3); s.windows = w; const p = (a, k) => relay(t, A(a), k); s.power = { all: 1, city: p(1.3, 41), street: p(1.6, 42), gate: p(2.2, 43), door: p(2.5, 44), desk: p(2.9, 45), bench: p(4.0, 46) }; s.exposure = 1 + 0.55 * on(t, DEAD, DEAD + 0.9) * (1 - on(t, A(1.4), A(3.4))); /* the eye gets used to the moon */ if (s.power.bench <= 0) s.parcel = { ...s.parcel, glow: 0 }; }
    } else if (t < E(-1)) { // night, morning
      const w = new Float32Array(SLOTS), f = new Float32Array(SLOTS), g = new Float32Array(SLOTS); for (const [i, a] of arrivals) { const u = t - a; if (u >= 0) { w[i] = Math.min(1, u / 0.1); f[i] = 1.25 * pulse(u); } } for (const [i, a] of refusals) if (t >= a) g[i] = 1; s.windows = w; s.flash = f; s.tags = g; s.cover = 0.47; s.drift = (h - start) * 0.5; s.rain = 0.45;
      let last = -9; for (const [, a] of arrivals) if (a <= t && a > last) last = a; const open = t - last; s.gate = open < 0.55 || t > M(0) ? 1 : 0; s.boom = t > M(0) ? on(t, M(0), M(1)) : 0; // green for every one that lands
    } else { s.gate = 1; s.boom = 1; s.moon = 0.7; s.bench = 1; }
    // Depth of field only where the camera is close.
    const near = Math.max(between(t, B(6.9), B(11.4), 1.1), between(t, R(4.9), R(9.5), 0.5), between(t, R(12.2), R(13.1), 0.4), between(t, T(0) - 1, T(7.9), 0.7)); if (near > 0.04) { const focus = t < T(-1) && t > R(11.9) ? c.dist * 0.98 : t > T(0) - 1 && s.parcel ? Math.hypot(...s.parcel.at.map((x, i) => x - c.eye[i])) * 0.985 : c.dist * 0.985; s.dof = { focus, blur: 17 * near, most: 13 }; }
    s.benchFill = lerp(2.4, 9, smooth(7, 17, Math.hypot(c.eye[0] - BX, c.eye[2] - BZ))); if (!seesRoad(c)) s.mirror = false; return s;
  }

  // ---- outside ----
  // Nothing is drawn while a page hides the world. Pages that touch count as one; the plug's page folds up in its last 0.14 s and shows what is behind it.
  const full = (t) => FILM.full.some(([a, b]) => t >= a && t < b), walls = FILM.full.slice().sort((a, b) => a[0] - b[0]).reduce((l, [a, b]) => { const p = l[l.length - 1]; if (p && a <= p[1] + 1e-3) p[1] = Math.max(p[1], b); else l.push([a, b]); return l; }, []);
  const hidden = (t) => walls.some(([a, b]) => t >= a + 1e-3 && t < b - (Math.abs(b - DEAD) < 0.2 ? 0.2 : 0.04)) || (t >= FILM.black[0] && t < FILM.black[1] - 1e-3);
  const at3 = (t, p) => { const c = eyes(t), [fx, fy, fz] = c.f, rl = Math.hypot(fz, fx), r = [-fz / rl, 0, fx / rl], u = [-r[2] * fy, r[2] * fx - r[0] * fz, r[0] * fy], d = p.map((x, i) => x - c.eye[i]), dot = (a) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2], z = dot(c.f), k = 540 / Math.tan((c.fov * Math.PI) / 360) / Math.max(1e-3, Math.abs(z)); return [960 + dot(r) * k, 540 - dot(u) * k, z > 0.01]; };
  const named = (n, t) => { if (n.startsWith("window:")) return spot(+n.slice(7)); if (n === "parcel") return goods(t)?.at ?? BENCH; if (n === "gateLamp") return (t > T(14) && t < P(0)) || t > M(0) ? LAMP_GREEN.toArray() : LAMP.toArray(); return { gate: [5.6, 1.1, -3.1], bench: [BX, 1.25, BZ], monitor: MON, book: t < K(0) ? [10.84, 1.04, -2.27] : [10.65, 1.05, -2.15], deskLamp: [BOOTH.x - 0.535, 1.655, BOOTH.z + 0.3] }[n] ?? [0, 0, -13]; };
  const corner = (x, y) => [MON[0] + (x * SCREEN.w) / 2, MON[1] + (y * SCREEN.h) / 2, MON[2]];
  let world = null, last = 0;
  const api = (window.FILM3D = {
    draw(t) { last = t; if (world && !hidden(t)) world.draw(state(t)); }, covered: full, hidden, hour, state, camera: cam, plan, ticket: plan.hero, get world() { return world; },
    project: (p, t) => at3(t, typeof p === "string" ? named(p, t) : p), rect: (name, t) => (t >= FLAT ? [[0, 0], [1920, 0], [1920, 1080], [0, 1080]] : [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)].map((p) => at3(t, p).slice(0, 2))),
  });
  const quality = window.FILM3D_QUALITY || new URLSearchParams(location.search).get("q") || "auto"; /* auto: fast in software (the render machine), full on a graphics chip */
  // Fonts and shaders are ready before the first frame counts; the film's own runtime waits for this promise.
  const ready = (async () => {
    if (document.readyState === "loading") await new Promise((go) => document.addEventListener("DOMContentLoaded", go, { once: true }));
    await Z.loadFonts(); let canvas = document.getElementById("world"); if (!canvas) { canvas = document.createElement("canvas"); canvas.id = "world"; document.body.prepend(canvas); }
    world = Z.create(canvas, { night: N, quality }); world.booth.leftPage([]); if (plan.hero) world.yard.label(plan.hero.id, Z.plateOf(plan.hero.path)); api.draw(last);
  })();
  window.__hf = window.__hf || {}; window.__hf.buildReady = window.__hf.buildReady || {}; window.__hf.buildReady.world3d = ready; api.ready = ready;
})();
