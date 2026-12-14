#!/bin/sh
# Bakes the clips soar takes from Kevin Iglesias's paid packs (Human Basic Motions, Human Melee Animations, Human
# Soldier Animations; https://www.keviniglesias.com) into two small .glb files of skeleton and clips:
#   public/animations/moves.glb    her crouch, sneak, landing roll, punches and kicks, a flinch
#   public/animations/soldier.glb  the gunners' rifle idle, aim, shot, reload, walk, run, flinch, knockdown and stand-up
# Both are optional (the game runs without them). The packs are paid and aren't in the repository: to bake the
# files again, unzip each pack into a folder and run:
#   sh scripts/bake-moves.sh path/to/basic path/to/melee path/to/soldier
# Needs FBX2glTF (npm i fbx2gltf, then FBX2GLTF=node_modules/fbx2gltf/bin/<Linux|Darwin>/FBX2glTF) and python3.
set -e
BASIC=$1; MELEE=$2; SOLDIER=$3
BIN=${FBX2GLTF:-FBX2glTF}
HERE=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
# Sample the crouch at its original 30 fps. At 24 fps both shoulders flip
# during the passing step when the FBX angles wrap.
one() { "$BIN" --anim-framerate "${3:-bake24}" -b -i "$1" -o "$TMP/$2" >/dev/null 2>&1; echo "$2=$TMP/$2.glb"; }
F=Animations/Female; M=Animations/Male
python3 "$HERE/scripts/merge-clips.py" "$HERE/public/animations/moves.glb" \
  "$(one "$BASIC/$F/Movement/HumanF@Roll01.fbx" roll)" \
  "$(one "$BASIC/$F/Movement/Crouch/HumanF@Crouch01_Idle.fbx" crouch bake30)" \
  "$(one "$BASIC/$F/Movement/Crouch/CrouchWalk/HumanF@Crouch01_Walk_Forward.fbx" sneak bake30)" \
  "$(one "$BASIC/$F/Combat/HumanF@Stun01.fbx" stun)" \
  "$(one "$MELEE/$F/Combat/Unarmed/HumanF@AttackPunch01_R.fbx" punch1)" \
  "$(one "$MELEE/$F/Combat/Unarmed/HumanF@AttackPunch01_L.fbx" punch2)" \
  "$(one "$MELEE/$F/Combat/Unarmed/HumanF@AttackPunch03_R.fbx" punch3)" \
  "$(one "$MELEE/$F/Combat/Unarmed/HumanF@AttackKick01_R.fbx" kick1)" \
  "$(one "$MELEE/$F/Combat/Unarmed/HumanF@AttackKick02_L.fbx" kick2)" \
  "$(one "$SOLDIER/$F/Combat/HumanF@Damage01.fbx" hit)"
python3 "$HERE/scripts/merge-clips.py" "$HERE/public/animations/soldier.glb" \
  "$(one "$SOLDIER/$M/Idles/HumanM@MilitaryIdle01.fbx" idle)" \
  "$(one "$SOLDIER/$M/Combat/AssaultRifle/HumanM@AssaultRifle_Aim01.fbx" aim)" \
  "$(one "$SOLDIER/$M/Combat/AssaultRifle/HumanM@AssaultRifle_Aim01_Shoot01.fbx" shoot)" \
  "$(one "$SOLDIER/$M/Combat/AssaultRifle/HumanM@AssaultRifle_Reload01.fbx" reload)" \
  "$(one "$SOLDIER/$M/Movement/Walk/HumanM@Walk01_Forward.fbx" walk)" \
  "$(one "$SOLDIER/$M/Movement/Run/HumanM@Run01_Forward.fbx" run)" \
  "$(one "$SOLDIER/$M/Combat/HumanM@Damage01.fbx" hit)" \
  "$(one "$BASIC/$M/Combat/HumanM@Knockdown01 - Fall.fbx" fall)" \
  "$(one "$BASIC/$M/Combat/HumanM@Knockdown01 - StandUp.fbx" standUp)"
rm -rf "$TMP"
