import json, os, pathlib, subprocess, sys
s = json.loads(os.environ["PART"])["s"]; b = str(pathlib.Path.home() / "blender" / "blender"); src = s["file"]
cmd = [b, "-b", "--factory-startup", "--python-exit-code", "1"] + ([src] if src.endswith(".blend") else ["-P", src]) + ["-P", "film/tools/render_frames.py", "--"] + [str(a) for a in s.get("args", [])]
r = subprocess.run(cmd); got = len(list(pathlib.Path("frames").glob("*[!n]"))) if pathlib.Path("frames").exists() else 0
sys.exit(r.returncode or (0 if got == len(s["list"]) else 1))
