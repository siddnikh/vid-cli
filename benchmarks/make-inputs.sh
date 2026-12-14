#!/bin/zsh
# Generates the benchmark footage: a 20 s green screen clip with macOS `say` speech and long pauses,
# a background, a transparent logo and a music bed. Needs ffmpeg and macOS.
set -e
WORK=${BENCH_DIR:-${TMPDIR:-/tmp}/vid-bench}
I=$WORK/inputs; mkdir -p $I; cd $I
say -o speech.aiff "Hi, I'm testing a new way to edit videos. [[slnc 1400]] Instead of opening an editor, I just describe what I want. [[slnc 1600]] The agent removes the green screen, adds captions, [[slnc 1200]] and puts my logo on screen. [[slnc 1500]] Let me know what you think."
D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 speech.aiff)
ffmpeg -loglevel error -y -f lavfi -i "color=c=0x1fb34a:s=1080x1920:r=30:d=$D" -f lavfi -i "color=c=0x2b3d8f:s=560x900:r=30:d=$D" -f lavfi -i "color=c=0xc68642:s=300x360:r=30:d=$D" -i speech.aiff \
  -filter_complex "[0:v]noise=alls=8:allf=t,vignette=PI/7[g];[g][1:v]overlay=x='260+50*sin(t)':y=1020[a];[a][2:v]overlay=x='390+50*sin(t)':y=640,format=yuv420p[v]" \
  -map "[v]" -map 3:a -c:v libx264 -crf 16 -c:a aac -b:a 160k -shortest greenscreen.mov
ffmpeg -loglevel error -y -f lavfi -i "gradients=s=1920x1080:c0=0x1d2b3a:c1=0x3a5068:x0=0:y0=0:x1=1920:y1=1080:d=1,format=rgb24" -frames:v 1 bg.jpg
ffmpeg -loglevel error -y -f lavfi -i "color=c=0xffffff@0:s=300x300,format=rgba" -vf "geq=r='240':g='90':b='20':a='if(lt(hypot(X-150,Y-150),140),255,0)'" -frames:v 1 logo.png
ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=330:sample_rate=48000:d=40,volume=0.5" -f lavfi -i "sine=frequency=495:sample_rate=48000:d=40,volume=0.3" -filter_complex amix=inputs=2 music.wav
rm speech.aiff; ls $I
