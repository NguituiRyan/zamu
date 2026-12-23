"""Takes every part that this run did not render from an earlier run with the same cuts: "reuse": 123456 in hf.render.json."""
import json, os, subprocess, sys
c = json.loads(sys.argv[1]); os.makedirs("parts", exist_ok=True)
if c.get("reuse"):
    for k in range(len(c["cuts"]) - 1):
        if not os.path.exists(f"parts/part-{k:02d}.mp4"):
            subprocess.run(["gh", "run", "download", str(c["reuse"]), "-n", f"hfpart-{k:02d}", "-D", "parts", "-R", os.environ["GITHUB_REPOSITORY"]], check=True)
            print("part", k, "from run", c["reuse"])
