"""Turns film/hf.render.json or film/<name>.blender.json into GitHub matrix outputs."""
import json, math, sys
kind = sys.argv[1]; c = {}
for path in sys.argv[2:]:                         # several changed configs in one push are rendered together
    d = json.load(open(path, encoding="utf-8")); top = {k: v for k, v in d.items() if k != "scenes"}
    c = {**top, "scenes": c.get("scenes", []) + [{**top, **s} for s in d["scenes"]]} if "scenes" in d else d
if kind == "hf":
    cfg = {"project": "film/hf", "fps": 30, "crf": 14, "workers": 3, "hyperframes": "0.10.60", "parts": 5, "audio": "",
           "duration": 0, "assets": [], "final_crf": 0, "name": "film"} | c
    cuts = cfg.get("cuts")                       # explicit part edges in seconds (put them on hard cuts), or N equal parts
    if not cuts:
        n = max(1, int(cfg["parts"])); f = round(cfg["duration"] * cfg["fps"])
        cuts = [round(f * k / n) / cfg["fps"] for k in range(n + 1)]
    only = set(cfg.get("only", []))              # e.g. [3, 4] re-renders two parts for a look; the join still runs on what exists
    parts = [{"i": k, "id": f"{k:02d}", "start": round(a, 5), "end": round(b, 5)} for k, (a, b) in enumerate(zip(cuts, cuts[1:]))
             if not only or k in only]
    print("parts=" + json.dumps(parts)); print("cfg=" + json.dumps(cfg))
else:
    base = {"blender": "5.0.1", "sha256": "8019580ee1b7262e505f4196a00237ccf743c88d205b38d34201510676e60b09", "engine": "CYCLES", "samples": 48, "scale": 100, "fps": 30, "jobs": 5, "format": "PNG",
            "width": 1920, "height": 1080, "denoise": True, "alpha": False}
    cfg = base
    parts, scenes = [], []
    for s in c["scenes"]:
        if s.get("skip"): continue
        s = cfg | s
        if "stills" in s: frames = list(s["stills"])
        else: frames = list(range(s["frames"][0], s["frames"][1] + 1, s.get("step", 1)))
        n = min(int(s["jobs"]), len(frames))
        scenes.append(s)
        for k in range(n):                       # interleaved, so every job gets the same mix of light and heavy frames
            parts.append({"id": f"{s['name']}-{k:02d}", "scene": s["name"], "k": f"{k:02d}",
                          "s": {**{x: s[x] for x in s if x not in ("stills", "frames")}, "list": frames[k::n]}})
    if len(parts) > 256: sys.exit("GitHub allows 256 jobs in one matrix")
    print("parts=" + json.dumps(parts)); print("scenes=" + json.dumps(scenes)); print("cfg=" + json.dumps(cfg))
