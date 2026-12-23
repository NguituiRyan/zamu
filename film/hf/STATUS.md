# Screens and type: status (22 Dec, 18:40)

`film/index.html` is written by `python assemble.py` and is always in a working state: a missing voice, picture or data file only prints a warning. `python assemble.py --stub` uses the stand-in for the 3D.

**Run `python assemble.py` again after every new `film/assets/world.js`.** The film loads `film/assets/world.film.js`, a copy that assemble.py makes of it (seeded random numbers, no clock, no animation loop of its own).

## Done
- 17:40, after the lead's notes: no second "Occurrence Book"; "back" keeps the building free, its type lies on the road; the ticket is `FILM3D.ticket` (assemble.py warns if the photographed pull request is another one); labels are lit name plates; less shade over backlog, crew, back.
- All eleven scenes and the subtitles, on the real 3D. Sound: the four stems play from 0 s at volume 1.
- own-gate goes from the real Failed page (12:46) to the real Passed page (13:23). "14 fixed of 14 found" comes from SonarQube's public list (`node film/assets/shots/capture.mjs findings`).
- `film/assets/words.js`: measured time of every spoken word. Scenes ask for a word (`KIT.say`), so a new voice file moves the pictures with it.
- `film/assets/kit.js`, `kit.css`: titles, labels tied to 3D points, page and terminal sheets, camera, callouts.
- `film/assets/casts/cut.mjs`: THE TABLE of recordings, ranges and speeds. `film/assets/shots/capture.mjs`: real pages, logged out, 2x. Pull requests and the ticket's gate are taken in the pages' own light theme (they light the frame between 66 and 78 s); the own gate stays dark, like its Failed picture. `SCHEME=dark` in front of the command changes that.
- `thumbnail/thumbnail.png` (1280x720).

`npx hyperframes check --json` at 18:35: ok, 0 errors. Warnings only: log and terminal lines too short on screen to read whole (meant so), a timer and a shader note inside three.js, the 3D reaching the frame edge. Stills of every scene: `out/sheet-screens.png`.

## Picture times that differ from sound/out/cues.txt (film seconds, from film3d.js and the scenes)
| cue | sound | picture |
|---|---|---|
| pen starts on the page | 7.20 | 6.50 until 10.60 |
| torch switch | 12.70 | 13.40 |
| window lights (ticket) | 72.97 | 75.75 |
| block goes dark (the hum stops) | 82.90 | 81.40 (black frames start at 82.93) |
| bays come back | 84.05 to 85.75 | street 85.20, the six bays 85.35 to 86.50, bench 87.60 |
The return key of the typed command falls on 85.0, so the bays should not click before it.

## Fill the slots after tonight's run (from the video folder)
1. `python night.py <run folder>` (lead)
2. voice lines 03 and 09 into `voice/`, then `python assemble.py --words`
3. in `film/assets/casts/cut.mjs` put the new recordings into `kill` and `back`, then `node film/assets/casts/cut.mjs kill back`. The voice says "in the middle of a fix": kill it during the fix step.
4. `PR=<ticket pull request> FINAL_PR=<night pull request> REPORT=<run folder>/morning-report.html node film/assets/shots/capture.mjs pr diff gate-pr pr-final report`. Keep the names: without them the two own-gate pages are captured again too, and the green one would be replaced. On a busy laptop put `LIMIT=420` in front (seconds allowed; it waits up to `WAIT=120` s for 1.5 GB). Look at every new picture: SonarQube sometimes lays a survey over the page, which the script hides.
5. `cd world && node snap.mjs --jpg --big --page film.html --out ../thumbnail still=4.3`, then `python thumbnail/make.py` (the picture in the thumbnail now has test windows, not tonight's)
6. `python sound/mix.py` with Python 3.12 (it stops itself after 8 minutes; on a busy laptop a new voice line can need a second run, because word times are kept from the first), then `python assemble.py`, then `cd film && npx hyperframes check --json`
