# soar

A wingsuit game, to be built on sploot. For now it runs on a plain three.js stand-in, with the simplest graphics possible: blocks for rocks and clouds, and hatched cylinders with rising arrows for updrafts. That way the flying can be worked out before it moves to the new engine.

```bash
cd soar
npm install
npm run dev          # http://localhost:5181
```

Emma and her animations come from monet next door (`../monet/public/characters/emma.glb`, `../monet/public/animations/iglesias.glb`), and so does the code that retargets the animations onto her (`../monet/src/retarget.ts`, `rig.ts`, `gltf.ts`). There's one copy of each in the repo. Like monet, `sploot` is mapped to `../src/index.ts` in `tsconfig.json`, for the types monet's code takes from it.

## Playing

You start on top of a 600 m tower, facing a ledge. The world is tall: rock spires up to about 1 km, updrafts up to about 3 km, and clouds and sky platforms all the way up.

- **On foot**: W A S D run (relative to the camera), Shift sprints, hold C to walk, Space jumps, and you drag to look around.
- **In the air**: Space opens the wingsuit. It also opens by itself once you're falling fast. As it opens she gathers in, then flings her arms and legs out and settles into the glide.
- **Flying**: W dives (500+ km/h), S flares, A and D bank, Shift tucks your arms and legs in, and holding Space is the air brake: she spreads flat into the wind and slows hard (from about 215 to about 100 km/h in a few seconds). Left alone, the suit eases back to its best glide (about 4 : 1 at about 215 km/h), and it pulls out of a steep dive by itself. You can drag to look around, and the view eases back behind you a second after you let go. The wheel zooms. Wind streaks and a wider view come in with speed. The picture is drawn between physics steps, so it stays smooth at any frame rate.
- **Updrafts**: over a hundred, in eight kinds. Most are corkscrews: the middle spirals round as it goes up and the air swirls round it. Their edges are soft (the lift fades out past the hatched wall and is gone by the faint outer wall), and they're stronger in places. Coloured streamlines trace the air's paths up them, redder where it rises harder, with arrows riding them. The kinds:
  - **Thermal**: broad and gentle, strongest in the middle.
  - **Twister**: fast-spinning and wide enough to fly round inside, strongest in a ring round a calmer eye.
  - **Column**: wide, steady and nearly straight.
  - **Pulse**: strong bands of lift one above another.
  - **Ribbons**: hot ribbons winding up it.
  - **Jet**: fierce, and wide enough to steer in. It shoots you up at 60–85 m/s within a couple of seconds.
  - **Rail**: a slanted column. The air runs up it and carries you along sideways as you climb.
  - **Staircase**: a wide, slow corkscrew to spiral up round the sky.

  You're always in control; an updraft only helps, and nothing it gives depends on letting go of the keys. Inside, its swirl acts only along your path, a tailwind if you fly with it and a headwind if against, never pushing you across it, so you turn exactly where you steer and carry your momentum through the turn. Its swirl sweeps you round with it, and it adds a gentle curve along its spiral and toward the distance it's best ridden at. Your own bank always overpowers both. Your turning has momentum: a turn builds as you bank and unwinds as you level out, and a rotation built riding round an updraft carries on a moment after you leave. Inside, she lies along the way it's carrying her (up its spiral, steeply up a jet), not along the air rushing past. You climb as fast as the air rises, less about 8 m/s, and you're carried along as its corkscrew winds. For forgiveness, from as far as three times its radius out (or 260 m past its wall, whichever is nearer) the air drawn in toward it drifts you that way, and it adds a gentler curve toward it (half at most), so a near miss still gets you in. She banks into the curve it adds, so you can see the help.
- **Sky platforms**: teal blocks with a yellow border, each under a beacon (yellow until you've landed there, then green). There's one beside each updraft, high up, and more on their own. Landing on one makes it your checkpoint. The HUD counts how many you've landed on.
- **Landing**: as she nears the ground or a platform, she swings her legs down under her and pitches upright. How she lands depends on how she comes in, following how the real ones are taught:
  - **Step** (under about 110 km/h): a crouch to take it.
  - **Run-out** (up to about 190 km/h): she runs it out, braking over a few strides, leaning back with her arms low and a little out.
  - **Shoulder roll** (faster): parkour's roll. She absorbs it in a squat, reaches diagonally down to her right, drops her right shoulder with her chin tucked to her left armpit, rolls diagonally across her back from the right shoulder to the left hip, and comes up with her left foot tucked under her, running on.
  - **Parachute landing fall** (dropping harder than 13 m/s without the speed to roll): feet and knees together and bent, chin tucked, hands up by her face. She folds down sideways onto the side of her calf, thigh, hip and back, then gets up out of a crouch.

  Above about 340 km/h, dropping faster than 25 m/s, or hitting the side of anything, she's knocked out: she goes limp as a ragdoll, her knees and elbows bending only the way they do, her hips, shoulders and neck within their range, and tumbles, then comes round. In the air the suit reopens and she flies on, turned away from whatever she hit. On the ground she gets up slowly: knees under her, up onto one knee, then standing. R takes you back to your last platform (or the tower), T to the tower. G hides the animation state, H the help, Esc pauses. `soar.timeScale = 0.1` in the console plays everything in slow motion.

### The animation state

The box at the bottom right shows the blend Emma is in, as monet's does: stand, walk, run, sprint, jump, fall, land (with which kind of landing and how fast), roll and the suit's spread, plus the gait's speed and phase. While flying it also shows the dive/flare sweep, the bank, the tuck, how hard the fabric is buffeting, and the updraft lifting the wings.

## Code

- `src/world.ts`: the world as plain data, from a seed (rocks, sky platforms, clouds, updrafts, the tower), plus the wind at a point (`windAt`: each updraft's rise, by its kind's profile across it, its bands up it and its lobes round it, soft-edged, plus its swirl round its corkscrewing middle), the floor under a point, and block hits. No renderer.
- `src/flight.ts`: `Flyer`, the player's simulation, with no renderer either, so it can move to sploot as it is. Walking and jumping, then flight as a point mass with lift and drag. The body always lies along its airflow (velocity minus the updraft's wind), pitched up from it by the angle of attack the keys set. Banking tilts the lift, which turns you; it pulls a little harder in a bank and also turns your heading directly, so the turn stays tight. The suit glides in the moving air of an updraft (rising and swirling), so it climbs as fast as the air rises less its own sink. Stepped at a fixed 120 Hz.
- `src/character.ts`: Emma, animated. On foot and in the air she uses Kevin Iglesias's clips (`monet/public/animations/iglesias.glb`), retargeted onto her by monet's own `retarget.ts` and `rig.ts` with the same tweaks monet uses (straightened idle knees and wrists, calmer walk arms). Idle, walk, run and sprint blend by speed, sharing one phase advanced by the clips' measured strides, so the feet don't skate. The walk, run and sprint speeds on foot are set to the paces the clips were keyed at. The jump clip is held at the moment that matches how fast she's rising or falling, crossing into the fall loop on a long drop. Landing plays the landing clip, deeper the longer the fall, and her lowest foot is kept on the floor. Flying, she's posed by hand in the suit and blended in as it opens. Arms are out a little ahead of the shoulders with flat hands, legs apart with pointed toes, back arched and head up. Diving sweeps the arms into a delta, flaring pushes them forward and down and bends the knees, banking dips the inside arm and turns her head, tucking pulls everything in, the fabric buffets with speed, and updrafts lift the wings. Each limb follows its aim on a soft spring, so the forearms trail the upper arms and changes overshoot a little and settle. She breathes, makes small corrections, scissors her legs slowly, and looks about (into turns, and down at the ground when it's near). Her hands work too: fingers together in a dive, spread in a flare, the inside hand cupped in a turn, the wrists rolling with the bank and the fingers fluttering at speed. The wings are triangles between her arms, body and legs, billowing slightly, rebuilt from her bones each frame.
- `src/scene.ts`: the world drawn: a checked ground, instanced blocks and clouds, and the updrafts. Each has hatched walls following its corkscrewing middle (the hatching drifting round with the swirl), a fainter wall at its soft edge, streamlines traced through its wind and coloured by its strength with dashes flowing up them, arrows riding the streamlines, and a ring on the ground.
- `src/ragdoll.ts`: the ragdoll for crashes: her joints as points, held by her bones and braces across her trunk, with joint limits (knees and elbows hinge one way, hips, shoulders and neck in cones). Verlet-stepped with gravity, drag, and collisions with the ground and blocks (with friction). No renderer.
- `src/main.ts`: input, the loop (paused by Esc), the chase camera (it follows your heading, looks along your path, rolls a little with the bank and widens with speed) and the HUD. `window.soar` has the flyer, world and camera to poke at in the console.

Tuning lives at the top of `flight.ts` (`K_AREA`, the lift and drag coefficients, the angles of attack, the bank) and in `makeWorld` (how many updrafts, how big and how strong).
