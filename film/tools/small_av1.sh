#!/usr/bin/env bash
# A 1080p copy small enough for a browser that takes 10 MB per file: AV1, 10 bit, two passes, Opus sound.
# It measures the machine first and takes the slowest preset that fits in the time allowed.   usage: small_av1.sh IN OUT SECONDS "t1 t2 t3" (frames to compare)
set -euo pipefail
IN=$1; OUT=$2; LIMIT=$3; TS=$4; T0=$(date +%s); MAX=9800000; AK=96
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$IN"); N=$(python3 -c "print(round(float('$DUR')*30))")
VF="hqdn3d=0:0:3:3,format=yuv420p10le"                    # film grain eats the whole budget: calm it over time only, so edges and text stay sharp
CM=(-c:v libsvtav1 -g 240 -svtav1-params tune=0 -colorspace bt709 -color_primaries bt709 -color_trc bt709)
VB=$(python3 -c "print(int(9.45e6*8/float('$DUR')/1000-$AK-5))"); echo "video ${VB}k, $N frames"
a=$(date +%s.%N); ffmpeg -y -loglevel error -ss 35 -t 3 -i "$IN" -an -vf "$VF" "${CM[@]}" -preset 6 -b:v ${VB}k -f null -; b=$(date +%s.%N)
P=$(python3 - <<PY
fps=90/($b-$a); left=$LIMIT-($(date +%s)-$T0)-12
v={4:.42,5:.68,6:1,7:1.45,8:2,9:2.8,10:3.6}
ok=[p for p in v if $N/(fps*v[p])*2.3<=left] or [10]
import sys; print(f"preset 6 runs at {fps:.1f} fps, {left:.0f} s left",file=sys.stderr); print(min(ok))
PY
); echo "preset $P"
s=$(date +%s); ffmpeg -y -loglevel error -i "$IN" -an -vf "$VF" "${CM[@]}" -preset $P -b:v ${VB}k -pass 1 -passlogfile /tmp/av1 -f null -; echo "pass 1: $(( $(date +%s) - s )) s"
second() { ffmpeg -y -loglevel error -i "$IN" -vf "$VF" "${CM[@]}" -preset $P -b:v ${VB}k -pass 2 -passlogfile /tmp/av1 -c:a libopus -b:a ${AK}k -movflags +faststart "$1"; }
s=$(date +%s); second "$OUT"; T2=$(( $(date +%s) - s )); Z=$(stat -c %s "$OUT"); echo "pass 2: $T2 s, $Z bytes at ${VB}k"
if [ "$Z" -lt 8700000 ] && [ $(( $(date +%s) - T0 + T2 * 13 / 10 + 12 )) -lt "$LIMIT" ]; then   # the encoder often spends less than it may: ask for more, once
  VB=$(python3 -c "a=$AK*1000*float('$DUR')/8; print(int($VB*(9.35e6-a)/($Z-a)))"); second /tmp/more.mp4; Y=$(stat -c %s /tmp/more.mp4); echo "again at ${VB}k: $Y bytes"
  if [ "$Y" -gt "$Z" ] && [ "$Y" -le $MAX ]; then mv /tmp/more.mp4 "$OUT"; fi
fi
if [ "$(stat -c %s "$OUT")" -gt $MAX ]; then echo "over the limit, sound at 64k"; ffmpeg -y -loglevel error -i "$OUT" -i "$IN" -map 0:v -map 1:a -c:v copy -c:a libopus -b:a 64k -movflags +faststart /tmp/o.mp4; mv /tmp/o.mp4 "$OUT"; fi
D=$(dirname "$OUT")                                       # master on the left, small copy on the right, same crop at full size
for t in $TS; do ffmpeg -y -loglevel error -ss $t -i "$IN" -ss $t -i "$OUT" -filter_complex "[0:v]format=yuv420p,crop=960:1080[a];[1:v]format=yuv420p,crop=960:1080[b];[a][b]hstack" -frames:v 1 -q:v 2 "$D/compare-$t.jpg"; done
ffprobe -v error -show_entries stream=codec_name,width,height,pix_fmt,nb_frames -show_entries format=duration,size -of default=nw=1 "$OUT"; echo "all: $(( $(date +%s) - T0 )) s"
