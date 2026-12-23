import json, os, pathlib, subprocess
s = json.loads(os.environ["SCENE"]); out = pathlib.Path("out"); out.mkdir(exist_ok=True); fr = sorted(p for p in pathlib.Path("frames").glob("*.*") if p.suffix != ".json")
tr = sorted(pathlib.Path("frames").glob("*.json"))
if tr: json.dump({int(p.stem): json.load(open(p)) for p in tr}, open(out / f"{s['name']}-track.json", "w"))
ext = fr[0].suffix; run = lambda *a: subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *map(str, a)], check=True)
want = len(s["stills"]) if "stills" in s else len(range(s["frames"][0], s["frames"][1] + 1, s.get("step", 1)))
print(s["name"], len(fr), "of", want, "frames")
for i, f in enumerate(fr): f.rename(f"frames/s{i:05d}{ext}")
src = ["-framerate", s["fps"], "-i", f"frames/s%05d{ext}"]
if "stills" in s or s.get("step", 1) > 1:
    for i, f in enumerate(sorted(pathlib.Path("frames").glob("s*"))): f.rename(out / f"{s['name']}-{i:03d}{ext}")
else:
    if len(fr) != want: raise SystemExit("frames are missing: re-run the failed job, then this one")
    if s["alpha"]: run(*src, "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-crf", 12, "-b:v", 0, "-row-mt", 1, out / f"{s['name']}.webm")
    else: run(*src, "-c:v", "libx264", "-preset", "slow", "-crf", 11, "-pix_fmt", "yuv420p", "-g", s["fps"], "-color_primaries", "bt709", "-color_trc", "bt709",
              "-colorspace", "bt709", "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-movflags", "+faststart", out / f"{s['name']}.mp4")
    n = max(1, len(fr) // 12); run(*src, "-vf", f"select='not(mod(n,{n}))',scale=640:-1,tile=4x3:padding=6", "-frames:v", 1, "-vsync", 0, out / f"{s['name']}-sheet.jpg")
