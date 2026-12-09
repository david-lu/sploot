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
- **Updrafts**: over a hundred, in eight kinds. Each is a bundle of lines, corkscrews winding up round its middle, and **the lines are the only force**. Between and outside them the air is still. Each line is a current running along its own path: near one you're dragged toward its speed and drawn toward its core, both fading quickly with distance. A line eases in from nothing at its foot (over 50 m) and thins out smoothly to nothing at its top (over its top eighth, at least 80 m) without slowing, so you leave it at speed, and it's a line, not a point: it draws you in across it only, and does nothing past its ends.

  Fly along a line and it carries you up its corkscrew. Steer off it and you're out; your own bank always overpowers it. Nothing tells her how to lie in one: she's a rigid body, so as a line carries her up, her nose comes up after her motion, and as it carries her round, she leans into the curve like a rider in a bend. The faint hatched tube is only an outline, with no force of its own. The kinds:
  - **Thermal**: broad and gentle, lines climbing gently.
  - **Twister**: wide and fast-spinning, lines in a ring round a calmer eye.
  - **Column**: wide and steady, nearly straight.
  - **Pulse**: lift in strong bands one above another.
  - **Ribbons**: hot ribbons of stronger air winding up.
  - **Jet**: steep lines that throw you up fast.
  - **Rail**: a slanted column whose lines run up its slant, carrying you along.
  - **Staircase**: a wide, slow corkscrew to spiral up.

  Lines are redder where they lift harder. The HUD names the kind whose line you're on and its lift. Your turning has momentum: a turn builds as you bank and unwinds as you level out.
- **Sky platforms**: teal blocks with a yellow border, each under a beacon (yellow until you've landed there, then green). There's one beside each updraft, high up, and more on their own. Landing on one makes it your checkpoint. The HUD counts how many you've landed on.
- **Landing**: as she nears the ground or a platform, she swings her legs down under her and pitches upright. How she lands depends on how she comes in, following how the real ones are taught:
  - **Step** (under about 110 km/h): a crouch to take it.
  - **Run-out** (up to about 190 km/h): she runs it out, braking over a few strides, leaning back with her arms low and a little out.
  - **Shoulder roll** (faster): parkour's roll. She absorbs it in a squat, reaches diagonally down to her right, drops her right shoulder with her chin tucked to her left armpit, rolls diagonally across her back from the right shoulder to the left hip, and comes up with her left foot tucked under her, running on.
  - **Parachute landing fall** (dropping harder than 11 m/s without the speed to roll): feet and knees together and bent, chin tucked, hands up by her face. She folds down sideways onto the side of her calf, thigh, hip and back, lies there a moment, then gets up: knees under her, up onto one knee, a hunched stand, upright. About four seconds in all.

  Above about 340 km/h, dropping faster than 25 m/s, or hitting the side of anything, she's knocked out: she goes limp as a ragdoll, her knees and elbows bending only the way they do, her hips, shoulders and neck within their range, and tumbles head over heels, her hands and feet trailing in the air. In the air she comes round after a couple of seconds and gathers herself over about two more, from however her limbs were, as the suit reopens; she flies on, turned away from whatever she hit. On the ground she lies still a moment where she stopped, then gets up over about five seconds from the pose she fell in: knees under her, up onto one knee, pushing off it, a hunched stand, upright. R takes you back to your last platform (or the tower), T to the tower. G hides the animation state, H the help, Esc pauses. `soar.timeScale = 0.1` in the console plays everything in slow motion.

### The animation state

The box at the bottom right shows the blend Emma is in, as monet's does: stand, walk, run, sprint, jump, fall, land (with which kind of landing and how fast), roll and the suit's spread, plus the gait's speed and phase. While flying it also shows the dive/flare sweep, the bank, the tuck, how hard the fabric is buffeting, and the updraft lifting the wings.

## Code

- `src/world.ts`: the world as plain data, from a seed (rocks, sky platforms, clouds, updrafts and their lines, the tower), plus what the lines do to a body at a point (`streamAt`: an acceleration toward moving with each nearby line's current and toward its core), the floor under a point, and block hits. No renderer.
- `src/flight.ts`: `Flyer`, the player's simulation, with no renderer either, so it can move to sploot as it is. Walking and jumping, then flight as a rigid body in still air: a velocity, and an attitude with its own turning rate. Lift goes by her angle of attack, a side force by her sideslip, and the air turns her to meet it (she weathervanes in pitch and yaw, against her inertia). The keys work through torques: the angle of attack she holds, and the bank. The bank she holds is the keys' plus the lean that balances any sideways push from a stream. Banked, all of her is also swung round the vertical (an arcade turn with momentum). The updraft lines only add a force, so her pitch, heading and lean in one come out of the same model as gliding. Stepped at a fixed 120 Hz.
- `src/character.ts`: Emma, animated. On foot and in the air she uses Kevin Iglesias's clips (`monet/public/animations/iglesias.glb`), retargeted onto her by monet's own `retarget.ts` and `rig.ts` with the same tweaks monet uses (straightened idle knees and wrists, calmer walk arms). Idle, walk, run and sprint blend by speed, sharing one phase advanced by the clips' measured strides, so the feet don't skate. The walk, run and sprint speeds on foot are set to the paces the clips were keyed at. The jump clip is held at the moment that matches how fast she's rising or falling, crossing into the fall loop on a long drop. Landing plays the landing clip, deeper the longer the fall, and her lowest foot is kept on the floor. Flying, she's posed by hand in the suit and blended in as it opens. Arms are out a little ahead of the shoulders with flat hands, legs apart with pointed toes, back arched and head up. Diving sweeps the arms into a delta, flaring pushes them forward and down and bends the knees, banking dips the inside arm and turns her head, tucking pulls everything in, the fabric buffets with speed, and updrafts lift the wings. Each limb follows its aim on a soft spring, so the forearms trail the upper arms and changes overshoot a little and settle. She breathes, makes small corrections, scissors her legs slowly, and looks about (into turns, and down at the ground when it's near). Her hands work too: fingers together in a dive, spread in a flare, the inside hand cupped in a turn, the wrists rolling with the bank and the fingers fluttering at speed. The wings are triangles between her arms, body and legs, billowing slightly, rebuilt from her bones each frame.
- `src/scene.ts`: the world drawn: a checked ground, instanced blocks and clouds, and the updrafts. Each has hatched walls following its corkscrewing middle (the hatching drifting round with the swirl), a fainter wall at its soft edge, streamlines traced through its wind and coloured by its strength with dashes flowing up them, arrows riding the streamlines, and a ring on the ground.
- `src/ragdoll.ts`: the crash ragdoll, no renderer: her joints as points with masses, bones as sticks. Knees and elbows are true hinges: each thigh and upper arm carries an extra point that is its joint's axis, so the limb has its own twist, the joint bends about that axis one way only, and hip and shoulder twist are limited. Hips have forward/back and out/across ranges; ankles, wrists, neck and head have cones. Her limbs, trunk and head are solid to each other (capsules round her bones). A fall has a shape: flung loose at the hit, tucked (knees to chest, forearms round her head) while she tumbles fast or is about to hit the ground, then let go, her limbs easing out so she ends sprawled. She doesn't bounce: while she's pressed against something, her whole mass's speed away from it is taken off. Every correction between her own points is equal and opposite, so she can't move or speed herself up. `test/joints.test.ts` crashes her forty ways and checks every joint against its range at every step.
- `test/`: `npm test` (vitest) runs 76 tests of the world, the flight model and the ragdoll, none needing a browser.
- `src/main.ts`: input, the loop (paused by Esc), the chase camera (it follows your heading, looks along your path, rolls a little with the bank and widens with speed) and the HUD. `window.soar` has the flyer, world and camera to poke at in the console.

Tuning lives at the top of `flight.ts` (`K_AREA`, the lift and drag coefficients, the angles of attack, the bank, the attitude's stiffness and damping), at the bottom of `streamAt` in `world.ts` (`LINE_GRIP`, `LINE_PULL`), and in `makeWorld` (how many updrafts, how big and how strong).
