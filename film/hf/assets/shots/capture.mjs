// node film/assets/shots/capture.mjs [name ...]     (or: findings)
// Photographs the real public pages, logged out, at 2x, with one headless Edge, one page after another, and writes shots.js:
// window.SHOTS[name] = { src, w, h, url, at, marks: { <mark>: [x, y, w, h] } } in CSS pixels of the picture, so callouts find their target after a new capture.
// Nothing on a page is changed, except that consent and sign-up banners are declined or hidden (they are listed in HIDE).
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { dirname, join } from "node:path"; import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url)), sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// THE TABLE. To show another ticket tonight: change PR (and SONAR_PR stays the same number). Then run this file and assemble.py.
const PR = process.env.PR ?? "1", FINAL_PR = process.env.FINAL_PR, REPORT = process.env.REPORT, REPO = "NguituiRyan/chamapot", SONAR = "https://sonarcloud.io", TARGET = "NguituiRyan_chamapot", OWN = "NguituiRyan_zamu";
const GATE = ["span,div,h1,h2,h3,p", "^\\s*(Passed|Failed|Not computed)\\s*$"], ADDED = "td.blob-code-addition, td.addition, [data-line-type=addition], .addition", REMOVED = "td.blob-code-deletion, td.deletion, [data-line-type=deletion], .deletion";
// A page: name, address, viewport, what must be on it before the picture, `from` = where the crop starts (an element, or the top), crop = its height.
// marks: [css, text it must hold, climb to the parent that is at least this wide, and this high]. The smallest match wins. A row with sample: true is shown as "rehearsal" by assemble.py.
const pull = (n) => ({ url: `https://github.com/${REPO}/pull/${n}`, w: 1280, h: 900, wait: "Merged|Open|Closed", from: ["h1"], pad: [70, 40], crop: 760,
  marks: { title: ["h1", "."], state: ["span,div", "^\\s*(Merged|Open|Closed)\\s*$"], base: ["a,span", "^night-shift$|^main$"], stat: ["span,div", "^\\s*\\+[\\d,]+\\s*[-\u2212\u2013][\\d,]+"], commit: ["a,code", "^[0-9a-f]{7}$"], gate: ["h2,h3", "Quality Gate"], gateBox: ["h2,h3", "Quality Gate", 700, 200] } });
const PAGES = [
  { name: "pr", ...pull(PR) },
  { name: "diff", url: `https://github.com/${REPO}/pull/${PR}/files`, w: 1280, h: 900, wait: "\\.tsx?", from: ["table"], pad: [60, 60], crop: 520, count: { added: ADDED, removed: REMOVED }, marks: { removed: [REMOVED, ".", 1000, 0], added: [ADDED, process.env.ADDED_TEXT ?? ".", 1000, 0], file: ["a,span,h3", "^\\S+\\.tsx?$"] } },
  { name: "gate-pr", url: `${SONAR}/summary/new_code?id=${TARGET}&pullRequest=${PR}`, w: 1360, h: 900, wait: "Passed|Failed|Not computed", from: null, pad: [0, 0], crop: 820, marks: { gate: GATE, commit: ["span,div,a,p", "^[0-9a-f]{8}$"], gateBox: [...GATE, 150, 60] } },
  { name: "gate-own", scheme: "dark", url: `${SONAR}/project/overview?id=${OWN}`, w: 1360, h: 900, wait: "Passed|Failed|Not computed", from: null, pad: [0, 0], crop: 820, marks: { gate: GATE, card: [...GATE, 220, 180], title: ["div,span,a", "^zamu$"] } },
  // The last two exist only after the six-hour run: FINAL_PR=<number> and REPORT=<path of morning-report.html>.
  ...(FINAL_PR ? [{ name: "pr-final", ...pull(FINAL_PR) }] : []),
  ...(REPORT ? [{ name: "report", url: "file:///" + REPORT.replaceAll("\\", "/").replace(/^\/([a-z])\//i, "$1:/"), w: 1000, h: 900, wait: "OCCURRENCE BOOK", from: null, pad: [0, 0], crop: 1500, sample: !!process.env.SAMPLE, marks: { needs: ["h2", "needs you"], list: ["h2", "needs you", 700, 60], headline: [".headline", "."], figures: [".hero", "."] } }] : []),
];
// The own gate is kept twice: gate-own-red while SonarQube says it failed, gate-own-green once it passes. A red picture is never overwritten by a green one.
const RENAME = { "gate-own": (m) => (m.text.gate === "Passed" ? "gate-own-green" : m.text.gate === "Failed" ? "gate-own-red" : "gate-own-other") };
const HIDE = "#onetrust-banner-sdk, .onetrust-pc-dark-filter, [id*=cookie i][role=dialog], [class*=cookie-banner i], .js-notice, [data-testid=signup-banner]";

const free = () => +execFileSync("powershell.exe", ["-NoProfile", "-Command", "[int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1KB)"], { encoding: "utf8" });
const file = join(here, "shots.js"), read = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8").replace(/^window\.SHOTS = /, "").replace(/;\s*$/, "")) : {});
// "findings": no browser, only the public count of what SonarQube ever found in Zamu and how it was closed.
if (process.argv.includes("findings")) { const url = `${SONAR}/api/issues/search?componentKeys=${OWN}&ps=1&facets=resolutions,statuses`, d = await (await fetch(url)).json(), n = (f, v) => d.facets.find((x) => x.property === f)?.values.find((x) => x.val === v)?.count ?? 0; const all = read(); all.findings = { url, at: new Date().toISOString(), total: d.total, fixed: n("resolutions", "FIXED"), dismissed: n("resolutions", "FALSE-POSITIVE") + n("resolutions", "WONTFIX"), open: n("statuses", "OPEN") + n("statuses", "CONFIRMED") + n("statuses", "REOPENED") }; writeFileSync(file, `window.SHOTS = ${JSON.stringify(all, null, 1)};\n`); console.log("findings", JSON.stringify(all.findings)); process.exit(0); }
const need = +(process.env.NEED ?? 1500), wait = +(process.env.WAIT ?? 120); let have = free(); for (const from = Date.now(); have < need && Date.now() - from < wait * 1000; have = free()) await sleep(5000); // one reading decides
if (have < need) { console.log(`only ${have} MB free, not starting a browser`); process.exit(1); }
const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome"].find(existsSync);
const dir = mkdtempSync(join(tmpdir(), "zamu-shots-")), port = 9377;
const child = spawn(edge, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "--hide-scrollbars", "--window-size=1400,1000", "--lang=en-US", "about:blank"], { stdio: "ignore" });
// Never leaves a browser behind: after LIMIT seconds it is closed, whatever happened.
const stop = () => { try { execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { child.kill(); } }; setTimeout(() => { console.log("time limit reached, the pictures made so far are kept"); stop(); process.exit(1); }, 1000 * +(process.env.LIMIT ?? 100));
let ws, id = 0; const calls = new Map();
const send = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params })); });
const run = async (code) => { const r = await send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "page error"); return r.result.value; };
try {
  for (let i = 0; i < 60; i++) { try { const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); const tab = tabs.find((t) => t.type === "page"); if (tab) { ws = new WebSocket(tab.webSocketDebuggerUrl); break; } } catch { /* still starting */ } await sleep(500); }
  await new Promise((r, no) => { ws.onopen = r; ws.onerror = no; }); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && calls.has(m.id)) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result); } };
  await send("Page.enable");
  const only = process.argv.slice(2);
  for (const p of PAGES.filter((p) => !only.length || only.includes(p.name))) {
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: process.env.SCHEME ?? p.scheme ?? "light" }] }); // the page's own light or dark theme
    await send("Emulation.setDeviceMetricsOverride", { width: p.w, height: p.h, deviceScaleFactor: 2, mobile: false }); await send("Page.navigate", { url: p.url });
    let ready = false; for (let i = 0; i < 80 && !ready; i++) { await sleep(500); ready = await run(`document.readyState==='complete' && new RegExp(${JSON.stringify(p.wait)}).test(document.body.innerText)`).catch(() => false); }
    if (!ready) { console.log("page did not show what was expected, kept the old picture:", p.name, "|", (await run("document.title+' | '+document.body.innerText.slice(0,300)").catch(() => "")).replace(/\s+/g, " ")); continue; }
    // A consent question is declined with the page's own button; what is left of it is hidden.
    await run(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>/^(reject all|decline|decline all|only necessary|reject)$/i.test(b.innerText.trim())); if(b) b.click(); for(const e of document.querySelectorAll(${JSON.stringify(HIDE)})) e.style.setProperty('display','none','important'); return !!b})()`); await sleep(2500);
    const m = await run(`(()=>{const box=(e)=>{const r=e.getBoundingClientRect();return [r.x+scrollX,r.y+scrollY,r.width,r.height]}, vis=(e)=>{const r=e.getBoundingClientRect();return r.width>4&&r.height>4&&getComputedStyle(e).visibility!=='hidden'};
      const marks={},text={}; for(const [k,[sel,re,minW,minH]] of Object.entries(${JSON.stringify(p.marks)})){const R=new RegExp(re,'i'); const hit=[...document.querySelectorAll(sel)].filter(e=>vis(e)&&R.test(e.innerText??'')).sort((a,b)=>a.innerText.length-b.innerText.length||box(b)[2]*box(b)[3]-box(a)[2]*box(a)[3])[0]; if(hit){let e=hit; while(minW&&e.parentElement&&(box(e)[2]<minW||box(e)[3]<minH)) e=e.parentElement; marks[k]=box(e); text[k]=hit.innerText.trim().slice(0,200)}}
      const count={}; for(const [k,sel] of Object.entries(${JSON.stringify(p.count ?? {})})) count[k]=new Set([...document.querySelectorAll(sel)].map(e=>e.closest('tr')??e)).size;
      const f=${JSON.stringify(p.from)}; const top=f?document.querySelector(f[0]):null; return {marks,text,count,top:top?box(top):[0,0,${p.w},0],page:document.documentElement.scrollHeight,title:document.title}})()`);
    const y = Math.max(0, m.top[1] - p.pad[0]), h = Math.min(p.crop, m.page - y), name = RENAME[p.name]?.(m) ?? p.name;
    // A survey or chat window that floats over the right corner is not part of the page: it is hidden, unanswered. Nothing in the left half is touched (the menu stands there).
    const over = await run(`(()=>{let n=0; for(const [x,y] of [[innerWidth-160,innerHeight-160],[innerWidth-60,innerHeight-60]]) for(let e=document.elementFromPoint(x,y),up=e; up&&up!==document.body; up=up.parentElement){const r=up.getBoundingClientRect(); if(getComputedStyle(up).position==='fixed'&&r.width<620&&r.left>innerWidth*0.5&&r.height<innerHeight*0.8&&r.top>innerHeight*0.25){up.style.setProperty('display','none','important');n++;break}} return n})()`); if (over) { console.log("hidden pop-ups:", over); await sleep(300); }
    const png = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y, width: p.w, height: h, scale: 1 } });
    const bg = await run(`(()=>{let e=document.elementFromPoint(${p.w >> 1},400); while(e){const c=getComputedStyle(e).backgroundColor; if(!/, 0\\)$|transparent/.test(c)) return c; e=e.parentElement} return "rgb(255, 255, 255)"})()`), light = (bg.match(/[\d.]+/g) || [0]).slice(0, 3).reduce((a, v) => a + +v, 0) > 480;
    writeFileSync(join(here, `${name}.png`), Buffer.from(png.data, "base64")); const all = read();
    all[name] = { src: `assets/shots/${name}.png`, w: p.w, h, url: p.url, at: new Date().toISOString(), bg, light, ...(p.sample ? { sample: true } : {}), text: m.text, count: m.count, marks: Object.fromEntries(Object.entries(m.marks).map(([k, [x, my, mw, mh]]) => [k, [x, my - y, mw, mh].map((v) => +v.toFixed(1))])) };
    writeFileSync(file, `window.SHOTS = ${JSON.stringify(all, null, 1)};\n`); console.log(name, `${p.w}x${Math.round(h)} at 2x`, JSON.stringify(all[name].text).slice(0, 300), "marks:", Object.keys(m.marks).join(" "));
  }
} finally { try { await Promise.race([send("Browser.close"), sleep(2000)]); } catch { /* gone */ } stop(); await sleep(800); try { rmSync(dir, { recursive: true, force: true }); } catch { /* still locked, in the temp folder */ } }
process.exit(0);
