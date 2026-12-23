#!/usr/bin/env bash
# Joins the rendered parts and lays the finished sound mix under them.
# Results: look/ (sheets, 720p preview, email copy, thumbnail: small, fetch it first) and out/NAME.mp4 (the 1080p upload copy).
set -euo pipefail
g() { python3 -c "import json,sys;print(json.loads(sys.argv[1]).get(sys.argv[2],'') or '')" "$CFGJ" "$1"; }
CFGJ="$1"; mkdir -p out look; NAME=$(g name); AUDIO=$(g audio); FPS=$(g fps)
python3 film/tools/reuse_parts.py "$CFGJ"
ls parts/*.mp4 | sort | sed "s/.*/file '&'/" > list.txt; cat list.txt
if [ -n "$AUDIO" ]; then
  ffmpeg -y -loglevel error -f concat -safe 0 -i list.txt -i "$AUDIO" -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -ar 48000 -shortest -movflags +faststart master.mp4
else  # no mix file: decode each part's own sound and join it without gaps
  N=$(wc -l < list.txt); IN=(); F=""; k=0
  for p in $(ls parts/*.mp4 | sort); do IN+=(-i "$p"); F+="[$k:a]aresample=48000,asetpts=N/SR/TB[a$k];"; k=$((k+1)); done
  L=""; for ((i=0;i<N;i++)); do L+="[a$i]"; done
  ffmpeg -y -loglevel error -f concat -safe 0 -i list.txt -map 0:v -c copy v.mp4
  if ffmpeg -y -loglevel error "${IN[@]}" -filter_complex "$F${L}concat=n=$N:v=0:a=1[a]" -map "[a]" a.wav; then
    ffmpeg -y -loglevel error -i v.mp4 -i a.wav -c:v copy -c:a aac -b:a 256k -shortest -movflags +faststart master.mp4; else mv v.mp4 master.mp4; fi
fi
# grain makes the joined file huge (40 Mbit/s): above 320 MB the upload copy is encoded again, at a quality YouTube cannot tell apart
if [ "$(stat -c %s master.mp4)" -gt 320000000 ]; then
  ffmpeg -y -loglevel error -i master.mp4 -c:v libx264 -preset medium -tune grain -crf 21 -maxrate 14M -bufsize 28M -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a copy -movflags +faststart "out/$NAME.mp4"
else mv master.mp4 "out/$NAME.mp4"; fi
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "out/$NAME.mp4")
ffprobe -v error -show_entries stream=codec_name,width,height,r_frame_rate,nb_frames -show_entries format=duration,size -of default=nw=1 "out/$NAME.mp4" | tee -a "$GITHUB_STEP_SUMMARY"
# contact sheets: one frame every 2 s, 5 across; and the first 20 s at 2 frames a second
ffmpeg -y -loglevel error -i "out/$NAME.mp4" -vf "fps=1/2,scale=640:-1,tile=5x6:padding=6:color=white" -q:v 3 "look/$NAME-sheet-%02d.jpg"
ffmpeg -y -loglevel error -t 20 -i "out/$NAME.mp4" -vf "fps=2,scale=480:-1,tile=5x8:padding=6:color=white" -frames:v 1 -q:v 3 "look/$NAME-first20.jpg"
ffmpeg -y -loglevel error -i "out/$NAME.mp4" -vf scale=1280:-2 -c:v libx264 -preset veryfast -crf 23 -c:a aac -b:a 160k -movflags +faststart "look/$NAME-preview.mp4"
# a copy for email: two passes aimed at 9.1 MB, 720p
VB=$(python3 -c "print(int(9.1e6*8/float('$DUR')/1000-84))")
ffmpeg -y -loglevel error -i "out/$NAME.mp4" -vf scale=1280:-2 -c:v libx264 -preset slow -b:v ${VB}k -pass 1 -an -f null /dev/null
ffmpeg -y -loglevel error -i "out/$NAME.mp4" -vf scale=1280:-2 -c:v libx264 -preset slow -b:v ${VB}k -maxrate $((VB*4))k -bufsize $((VB*8))k -pass 2 -c:a aac -b:a 80k -movflags +faststart "look/$NAME-small.mp4"
ls -l out look | tee -a "$GITHUB_STEP_SUMMARY"
