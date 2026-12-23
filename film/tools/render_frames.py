"""Runs inside Blender after the scene script: applies the job's settings and renders its frames."""
import bpy, json, os, time
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector
s = json.loads(os.environ["PART"])["s"]; sc = bpy.context.scene; r = sc.render
r.engine = s["engine"]; r.resolution_x = s["width"]; r.resolution_y = s["height"]; r.resolution_percentage = s["scale"]; r.fps = s["fps"]
if s["engine"] == "CYCLES":
    c = sc.cycles; c.device = "CPU"; c.samples = s["samples"]; c.use_adaptive_sampling = True; c.adaptive_threshold = s.get("noise", 0.03)
    c.use_denoising = s["denoise"]
    if s["denoise"]: c.denoiser = "OPENIMAGEDENOISE"; c.denoising_input_passes = "RGB_ALBEDO_NORMAL"
r.use_persistent_data = True                     # keeps geometry between frames: a big saving when only the camera moves
r.threads_mode = "AUTO"; r.film_transparent = s["alpha"] or r.film_transparent
im = r.image_settings; im.file_format = s["format"]; im.color_mode = "RGBA" if s["alpha"] else "RGB"
if s["format"] == "PNG": im.color_depth = "8"; im.compression = 20
if "border" in s:                                 # [left, bottom, right, top] as 0..1: with a still camera, render only the part that changes and lay it over a held still
    r.use_border = True; r.use_crop_to_border = False; r.border_min_x, r.border_min_y, r.border_max_x, r.border_max_y = s["border"]
os.makedirs("frames", exist_ok=True)
def track(f):                                    # scene["track"] = json {"label": "Object name" or [x, y, z]}: pixel positions for callouts in HyperFrames
    if "track" not in sc: return
    dg = bpy.context.evaluated_depsgraph_get(); o = {}
    for k, v in json.loads(sc["track"]).items():
        p = bpy.data.objects[v].evaluated_get(dg).matrix_world.translation if isinstance(v, str) else Vector(v); c = world_to_camera_view(sc, sc.camera, p)
        o[k] = [round(c.x * 1920, 1), round((1 - c.y) * 1080, 1), round(c.z, 3)]
    json.dump(o, open(f"frames/{f:05d}.json", "w"))
for f in s["list"]:
    t = time.time(); sc.frame_set(f); track(f); r.filepath = os.path.abspath(f"frames/{f:05d}"); bpy.ops.render.render(write_still=True)
    print(f"FRAME {f} {time.time() - t:.1f}s", flush=True)
