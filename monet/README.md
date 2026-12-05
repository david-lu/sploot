# monet

A third-person walk through sploot's painted Gaussian splat scenes. It's its own package in the sploot repo: sploot is the renderer (splats as brush strokes, and meshes sorted in among them), and monet is everything a game adds on top of it: physics, collision, a character, and a camera that follows it.

```bash
cd monet
npm install
npm run dev          # http://localhost:5180
```

It uses sploot's source directly: `sploot` is aliased to `../src/index.ts` (in `vite.config.ts` and `tsconfig.json`), so changes to sploot show up here as you make them. `npm run typecheck` checks it.

## Playing

W A S D to walk, Shift to run, Space to jump, drag (or Tab for the mouse, as in a game) to look around, ← → to turn; in third person the wheel, or a trackpad's pinch or scroll, brings the camera in and out. **V** or the buttons at the bottom switch between first and third person. **Size** scales you from about a fifth to four and a half times as big; **Show collision** draws what you walk on. The box at the bottom right of the picture shows the pose blend (standing, walking, running, in the air) and the speed. Pick a scene at the top; the panel at the right has all of sploot's demo's visual settings (preset, brush, animation, effects, volumetric, background, rendering, the frame rate). The link keeps the scene, a preset and the view: `?scene=beach&style=impressionist&view=first`.

## Code

```ts
import { MonetViewer } from './viewer';

const viewer = new MonetViewer({ container, view: 'third' });  // a SplootViewer, with more
viewer.setPhysics(true);
await viewer.load(url, { up: [0, -1, 0] });
viewer.view = 'first';                 // or 'third'
viewer.bodySize = 2;                   // twice as big
viewer.character.state;                // { idle, walk, run, air, land, speed }
await viewer.loadCharacter('/robot.glb'); // a rigged glTF character instead of the hiker
```

- `src/viewer.ts`: `MonetViewer extends SplootViewer`, through its subclass hooks (`step` every frame, `viewMatrix` for the picture, `afterDraw`, `splatsChanged`).
- `src/physics.ts` and `src/collision.ts`: walking, and the collision it walks on.
- `src/character.ts`: animating the character by how it moves.
- `src/humanoid.ts`: the low-poly hiker and its clips.
- `src/rig.ts`, `src/skinned.ts`, `src/gltf.ts`: skeletons, clips and blending; the skinned mesh layer; loading glTF.
- `src/voxels.ts`: the collision drawn over the picture.
- `src/main.ts`: the game page.

### The third-person camera

Physics walks the controls' camera, as in sploot's first person: it's the character's eyes, and the character stands under them, facing where it's going. In third person the picture is drawn from a boom behind and above the head instead (`viewer.boom`, 3 eye heights, which the wheel and pinch change between `boomMin` 1.2 and `boomMax` 12; `boomRise`, 0.3 over the eyes; `boomTilt`, 0.12 radians down, so the whole figure is in the lower half of the picture). It turns as the controls turn. monet sorts on the GPU (`sort: 'gpu'`), in the frame, so the order is always the frame's own and turning fast never puts strokes from behind the character over it. The boom never pulls in: whatever's between the camera and the character (a trunk behind you) fades instead, to `viewer.seeThroughOpacity` (0.12) of its opacity, in the cone from the camera to a circle round the figure's middle as wide as the figure, up to a little short of it, so what it stands on and next to stays (sploot's `seeThrough`).

### The character

monet's own character is a low-poly hiker (`src/humanoid.ts`): an adult, about seven and a half heads tall, slim, in a bright red jacket, blue trousers and boots, with short hair and a yellow daypack. 1,120 triangles, shaded round (each vertex's normal the average of the triangles round it). It's drawn as a toon among the strokes (`character.layer`, a `SkinnedLayer`): the light in soft-edged bands (cool shadow, half light, warm light, a rim), an ink outline round it and where its parts overlap (an inverted hull: `outline.width`, 2.4 pixels for a 1000-pixel picture, a little wider and narrower along it), and painted over in dabs fixed to the body (`paint.dabs`, 48 across its height; `paint.amount`, 0 for plain toon), each a stretched cell laid its own way, a little lighter or darker, warmer or cooler, with bristle streaks along it, the light's bands breaking along them, so it sits among the brush strokes. It's built in code (nothing to download) and skinned to a 22-joint skeleton, so it bends at the hips, knees, ankles, toes, spine, shoulders, elbows and neck rather than moving as stiff pieces. Its clips (idle, walk, run, air, land) are joint curves written as functions of the phase and sampled into keys, the same form a model's own animation takes.

Any rigged glTF character can stand in for it: `?model=/path/to/model.glb` (put it in `monet/public/`), or `viewer.loadCharacter(url)`. Its clips are found by name (idle, walk, run, jump), clips that walk off are made to walk on the spot, and its colours come from vertex colours and materials' base colours (textures aren't read yet, so flat-coloured low-poly packs like Quaternius's suit it best).

The skinned layer (`src/skinned.ts`) skins on the GPU (each vertex by up to 4 bones, their matrices in a float texture) and lights softly: a sky and ground fill, a warm key and a rim. Sploot sorts a layer's parts among the splats each as one item, so the mesh is split by bone: each triangle goes with the bone that moves it most, and bones with few triangles join their parent's (19 parts for the hiker). Each part's centre follows its bone, so a leg can pass behind a trunk while the near arm stays in front. Each part is sorted a little nearer than its centre (`nearer()`), the parts near the ground most (0.3 of its height at the feet, down to 0.04 from the knees up): sorted by the boot's centre, the ground under the front of the boot and round it was in front of it, and its strokes painted over the boot. Drawing the hiker takes about 0.11 ms of GPU time (both passes, at 1680×1416) and posing it 0.02 ms of CPU.

The animation (`src/character.ts`, `src/rig.ts`):

- **A blend space by speed.** Below walking pace it's mostly standing, between walking and running pace between the two. Poses blend joint by joint (translations and scales averaged, rotations as quaternions kept on one side of the sphere and normalised).
- **Feet that keep pace with the ground.** Walk and run share one phase, advanced by the distance covered over the stride length, so the two cycles never fall out of step while they blend. Each clip's stride is measured from the clip itself, from how fast a foot slides back while it's on the floor (the hiker's: 0.94 and 1.11 heights per cycle), so a loaded model's feet don't skate either.
- **On the floor.** Whatever the blend makes of the legs, the lowest foot is brought to the floor (less so running, which leaves it between strides).
- **Easing.** The speed eases, so a key press never snaps the pose, and the facing eases toward where it's going.
- **Jumps and landings.** In the air the air pose crossfades in within about a tenth of a second; landing after a while in the air dips into a crouch that springs back over half a second.
- **Tilting into it.** The whole figure leans toward its acceleration across the ground: forward as it sets off, back as it stops, in toward a turn.
- **Idling.** Standing, it breathes, shifts its weight and looks about (`character.idleMotion`; it redraws the picture every frame, so it can be turned off).

monet walks slower than sploot did (`physics.walkSpeed` 1.2 eye heights a second rather than 2.2, about 1.9 m/s for a 1.6 m eye) so the legs can keep up, and runs at `physics.runFactor` 2.6 times that.

### Physics

**Physics** (on by default; `viewer.setPhysics(on)`) walks you on the scene, as SuperSplat's walk mode does: trees and walls stop you and you slide along them, and you float over the floor at the height the camera had when physics came on, rising up steps and stairs and falling off edges (flying, walls still stop you, with no falling). It needs the scene's collision, which monet builds from the splats themselves the first time it's needed, in a worker, the way splat-transform builds SuperSplat's: every splat's density is summed into a voxel grid (three times the median splat's size across), a region of 32³ voxels at a time, and voxels past 35% opacity are solid, kept as 4×4×4 blocks of bits. A big splat fills at most 24³ voxels (a flat one, a patch of ground, reaching far along it). Pieces of fewer than 24 voxels joined face to face (haze, stray splats) are dropped, as splat-transform's cluster filter does, so you don't bump into thin air. Cleanup's far background (past the scene's core) counts out to **Reach** times the core's radius (`viewer.setCollision({ reach })`, default 2; 1 leaves it out), but only pieces joined to the core: the ground running out to the hills, not the clouds; the voxel size is from the core's splats alone. **Solid at** (`threshold`, default 0.35) is the opacity a voxel needs. Changing either rebuilds the collision in the background, the one there kept until the new one is ready (`viewer.collisionBuilding`). It takes about a second and a half per million splats at Reach 1 (1.2-1.8 s for the sample scenes), about twice that at 2, in the background; each frame's physics takes about 0.03 ms (0.1 ms for 99% of frames). Walking, physics moves the camera itself, once a frame: the keys set a velocity it eases toward (a tenth of a second to get going or stop, with little control in the air), at a pace for the body's height (`physics.walkSpeed`: 2.2 eye heights a second for `Physics` on its own, 1.2 in `MonetViewer`; Shift runs at `physics.runFactor` times that, 2 and 2.6), **Space** jumps (`physics.jumpHeight`, 0.3 eye heights), and the moves slide along walls; landings dip a little on the spring. A scene has no units the viewer knows, so the body is sized by the eye height: its radius and the step it floats over are 0.13 of it (SuperSplat's 0.2 m for 1.5 m), and gravity is 9.8 × eye height / 1.5 per second². Where there's no floor in reach (past the scene's edge, a hole in the capture) you stay level. The voxels are blocky, so the walking smooths them over: the floor is averaged over the body's footprint (19 rays down, more weight in the middle), taking the highest level that holds up at least 30% of it, so a lone bump doesn't lift you, a ledge holds you until you're mostly off it, and a step becomes a short ramp; and the eye follows it on a critically damped spring (about 0.4 s to settle), with gravity only for drops of more than a step. Walking a test path in the ginkgo grove in 8 directions, that took the eye's jolts from 4.8 m/s² (RMS; peaks of 61) to 0.37 (peaks of 2.8). **Show collision** draws the voxels over the picture (floors green, ceilings blue, walls grey), to see what you walk on; saved pictures leave them out. In code: `viewer.setPhysics(true)`, `viewer.showCollision = true`, `viewer.collision` (a `CollisionGrid`: `solid`, `raycast`, `sphere`, and `stats`), `viewer.onCollision` (called when it starts building and when it's ready), `viewer.physics.eyeHeight`, or `buildCollision(splats)` on its own.
