#!/usr/bin/env bash
# Fetches soar's sounds into public/audio/ (public/audio/CREDITS.md says where
# each is from and its licence). Run from soar/: bash scripts/fetch-sounds.sh
# Needs curl and ffmpeg.
# Any sound not here is made by the game itself (src/sound.ts), as are the jumps'
# push-off and the rolls of a landing, always.
set -euo pipefail
cd "$(dirname "$0")/../public/audio"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
get() { echo "  $2"; curl -fsSL -o "$2" "$1"; }

echo "Wind loops (OpenGameArt)"
get "https://opengameart.org/sites/default/files/wind-01_0.ogg" wind-loop.ogg
get "https://opengameart.org/sites/default/files/wind%20woosh%20loop.ogg" wind-woosh-loop.ogg

echo "Effects (Mixkit)"
mixkit() { get "https://assets.mixkit.co/active_storage/sfx/$1/$1-preview.mp3" "$2"; }
mixkit 1471 suit-open.mp3   # Cinematic wind swoosh
mixkit 2607 dive.mp3        # Fast air woosh
mixkit 2632 updraft.mp3     # Whoosh wind sweep
mixkit 1461 jump.mp3        # Short wind swoosh

echo "Half-Life 2's (hl2sfx.com)"
hl2() { local n=$1; shift; local k=0; for p in "$@"; do echo "  $n-$k.mp3"; curl -fsSL -o "$n-$k.mp3" "https://hl2sfx.com/play/$p"; k=$((k + 1)); done; }
hl2 hl2-step player/footsteps/concrete{1,2,3,4}.wav
hl2 hl2-shot weapons/ar2/fire1.wav
hl2 hl2-hurt physics/flesh/flesh_impact_bullet{1,2,3,4,5}.wav
hl2 hl2-hit physics/flesh/flesh_impact_hard{1,2,3,4,5,6}.wav
hl2 hl2-swing weapons/iceaxe/iceaxe_swing1.wav
hl2 hl2-bump physics/body/body_medium_impact_soft{1,2,3,4,5,6,7}.wav
hl2 hl2-slam physics/body/body_medium_impact_hard{1,2,3,4,5,6}.wav
hl2 hl2-concrete physics/concrete/concrete_impact_hard{1,2,3}.wav
# (The near misses, made mono: the game sweeps each across from the side the bolt comes from.)
k=0
for n in 03 04 05 06 07 09 10 11 12 13 14; do
  echo "  hl2-whiz-$k.mp3"
  curl -fsSL -o "$tmp/whiz.mp3" "https://hl2sfx.com/play/weapons/fx/nearmiss/bulletltor$n.wav"
  ffmpeg -v error -y -i "$tmp/whiz.mp3" -ac 1 -q:a 2 "hl2-whiz-$k.mp3"; k=$((k + 1))
done

# Safari can't decode Ogg Vorbis: MP3 copies of every .ogg (the game takes whichever plays).
echo "MP3 copies of the .ogg files (for Safari)"
for f in *.ogg; do ffmpeg -v error -y -i "$f" -q:a 2 "${f%.ogg}.mp3"; done
echo "Done."
