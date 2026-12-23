"""Pulls clips made by earlier runs into the film project, so big files never go in git.
cfg.assets = [{"run": 123, "artifact": "clip-board", "to": "film/hf/assets/3d"}]
gh refuses to overwrite files, so each artifact is unpacked in its own temporary folder and copied over."""
import json, os, pathlib, shutil, subprocess, sys, tempfile
for a in json.loads(sys.argv[1]).get("assets", []):
    t = tempfile.mkdtemp()
    subprocess.run(["gh", "run", "download", str(a["run"]), "-n", a["artifact"], "-D", t, "-R", os.environ["GITHUB_REPOSITORY"]], check=True)
    shutil.copytree(t, a["to"], dirs_exist_ok=True)
    print(a["artifact"], [str(p.relative_to(t)) for p in pathlib.Path(t).rglob("*") if p.is_file()][:12])
