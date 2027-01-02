# soar

A wingsuit game set in a city rising through painted clouds. Three.js manages the world, rigs and animation. The [Soar renderer](engine/README.md) draws the city and movement park with WebGPU, with WebGL available as a fallback.

Every frame should look like a hand-painted Ghibli background in its brushwork, with colours that are Soar’s own. See [The painted look](#the-painted-look).

```bash
# Start from the repository root. The game imports shared code and types from Monet.
npm ci
npm ci --prefix monet
npm ci --prefix soar
cd soar
npm run dev          # http://localhost:5181
```

[Soar2](../soar2/README.md) runs this game with a conventional WebGL2 forward renderer. Use [the same city with Soar2](http://localhost:5181/?renderer=soar2) on this server, or run `npm run dev:soar2` from the repository root for a second server on port 5182.

### Compare the lighting

[Compare eight views](http://localhost:5181/compare/) side by side, or drag the divider in Split mode. Original uses the previous WebGPU renderer at `363b829`. Luminous uses the new renderer with its optional lighting treatment enabled. Each pair uses the same camera, sun and exposure on High at 1600 × 900. The gallery loads separately from gameplay.

[Fly with Luminous lighting](http://localhost:5181/?lighting=luminous) or [try the park](http://localhost:5181/course/?lighting=luminous). To save the choice for both maps, open **Pause → Settings → Luminous lighting** in the city. The query string previews the mode for that visit. The standard look remains the default.

### WebGPU on this branch

The original city and movement park try WebGPU first. Compare [the WebGPU city](http://localhost:5181/) with [the WebGL city](http://localhost:5181/?renderer=webgl). Use `?debug=1` for the sidebar and `?renderer=webgl&debug=1` to open it in WebGL.

[Play on High at native resolution](http://localhost:5181/?performance=high) or [try Low](http://localhost:5181/?performance=1). Both links turn adaptive sharpness off, use full pixel density for the world and clouds, and show the FPS counter. They leave saved preferences untouched. The desktop pixel ratio limit is 2×, which draws 3024 × 1964 pixels on a 1512 × 982 Retina screen in full screen mode. Windowed mode uses the available area.

High keeps the detailed building paint, roof gardens, normal maps, four-sample coverage, eight-sector Kuwahara filter and SMAA. It uses 4× wall filtering, halves the automatic building mesh and pencil distances, and draws exposed rebar only on nearby meshes. Manual mesh distances still override the automatic setting.

Under **Quality → Image**, WebGPU materials and atmosphere can be adjusted independently.

- **Cached** is the default WebGPU atmosphere on Low, Medium and High. It shares scattered light and cloud shadows through two view-aligned volumes. The GPU interpolates cloud lighting from vertices, adjusts tessellation to pixel density, uses fewer shadow and paint samples, and simplifies boundary washes. It skips screen-space ambient occlusion. **Per pixel**, available as an override and selected by Ultra, restores the full atmosphere, geometry thresholds, brushwork and screen-space occlusion.
- **Detailed** materials on Medium, High and Ultra keep the full concrete and roof shaders. Low uses **Performance** materials.

To match the previous High, start with High and choose Per pixel. Under Buildings, set Mesh distances and Pencil distance to 100%, Exposed rebar to All meshes, and Wall filtering to 8×. The WebGPU controls leave the WebGL shader paths unchanged.

In the city, open **Pause → Settings** to see the active renderer beside **Show FPS**. Enable the counter to see the renderer, frame rate and actual pixel ratio during play. On either map you can also check `soar.renderer.domElement.dataset.renderer` in the console. Without a WebGPU adapter the game starts in WebGL. If GPU validation fails or the device is lost, the current map restarts in WebGL and logs the reason. Inspect `soar.gpuFailure` after the restart. A refresh retries WebGPU. When session storage is disabled, the recovery URL includes `?renderer=webgl` to avoid a reload loop. Removing that parameter retries WebGPU.

Both maps use [GameRenderer](engine/gameRenderer.ts). It traces local bounced light against building storeys, nearby rooftop props and park scenery. Moving characters receive this light and cast shadows. The painterly material, pencil, cloud and finishing passes in `src/gpu/` keep the same palette and controls. See the [engine guide](engine/README.md) for the ray budget, limitations and example views.

The [movement park](http://localhost:5181/course/) uses High with Clear day lighting, shorter haze distances and its own cloud banks. Its scenery casts static shadows while Fey’s shadow follows her. The [WebGL park](http://localhost:5181/course/?renderer=webgl) keeps the simpler materials, lighting and mesh clouds.

Visual parity is still in progress. The native renderer uses a painted sky where WebGL can blend in atmospheric scattering at night. Some outpost materials, shadow edges and brushwork can differ. **Effect smoothing** selects one or four samples for WebGPU effects. World and cloud geometry keep four samples at both settings.

Run `npm run test:webgpu` with Chrome installed, or set `CHROME_PATH` to a Chromium executable with hardware WebGPU access. The isolated Vite server exercises both maps, flight, mounting Walrus, rain, combat effects, quality changes and resizing. The recovery check deliberately submits an invalid shader labelled `Recovery probe`, verifies WebGL recovery and then reloads back into WebGPU.

- `npm run test:webgpu -- --native --high` measures the live Chrome animation loop at 3024 × 1964 pixels on High. Omit `--high` to test Low. It verifies the preset, checks the canvas dimensions throughout, counts rendered frames, and waits for GPU completion at the end of each sample. The five samples cover spawn, both cloud views, calling Walrus, and a missile trail with an explosion while mounted. It prints the mean FPS, 95th percentile frame interval, peak interval, number above 25 ms and final GPU wait. Timings vary with hardware, power source and display refresh rate.
- `npm run test:webgpu -- --compare` checks 17 matched views at 1280 × 720 on each of Medium and High, including both sun directions at several times of day. It measures absolute RGB channel differences against live WebGL frames with matched exposure. It requires a preset mean below 2 and each view below 4 on a 0–255 scale. This measures image agreement only for these cameras and settings.
- `npm run test:webgpu -- --throughput` checks stationary paint reuse, edits, shadow and field invalidation, render target reuse, pause and resume. It reports GPU-drained batches for stationary and moving views at 1280 × 720 on Medium.
- `npm run test:webgpu -- --benchmark` compares High at 1920 × 1080 with adaptive sharpness off. The three scene timings include simulation and rendering, waiting for GPU completion after each four-frame batch. The reported scene p95 describes the batch averages. The Walrus, mount and missile checks wait after every frame so that brief stalls stay visible. The missile test triggers an explosion and animates a smoke trail in front of the camera.

### Rogues’ gallery

Open the [rogues’ gallery](http://localhost:5181/gallery/) to try any kind of enemy. It is the city’s game on a small map: you start on a high platform, and below it, straight ahead, is a broad platform for enemies. It starts empty.

The bar at the top has a button for each kind of enemy, numbered as the keys that press them: **1** mech, **2** spider tank, **3** marksman, **4** rifle, **5** shotgun, **6** grenadier, **7** rocket, **8** blade, **9** jetpack. Each press puts one more of that kind on the platform below. Soldiers fill it from the middle out, mechs stand in a row across the back facing you, and spider tanks are set on its walls, the first two on the front wall either side of the ramp, so you see them come over the edge. **0**, or **Clear**, takes every enemy away with whatever they had in the air. A button is grayed while there is no room for another of its kind: four mechs, six tanks, forty soldiers, or a deck with no clear place left on it. The wrecked and the dead count until you clear them. **R** brings back everything you have spawned since the last clear. **City** at the end of the bar goes back to the city.

Your platform stands 12 m above theirs, so nothing on it sees you while you stand in its middle: spawn what you want, then walk to the front edge to start the fight, or run down the ramp between the two yellow posts. The deck has four cover walls. Soldiers that hunt on foot come up the ramp for you, and the ones with jetpacks fly. The enemies' platform has walls that run all the way down, and the spider tanks climb up, over and around them.

`src/gallery.ts` lays it out. `hub` is your platform, `DECK` the enemies’ deck and `BODY` the whole of their platform top to foot, `galleryWorld` keeps the city’s sky and its far skyline, and `slabs` lists every box to draw and to make solid: the decks, your column, their body, the ramp, its posts and the cover. `Gunners` takes a list of `Post`s (this roof, these soldiers) in place of its scattered crews; the gallery’s are the deck and the body, both empty, so that the physics keeps the deck’s floor and the body’s walls solid. `Mechs` and `Spiders` start with none. `SPAWNS` is the list the buttons are made from, `mechSpots` and `spiderSpots` the places a machine can be set down (a `MechSpot` is this roof, and here on it, facing this way; a `SpiderSpot` this block, at this point on it, this way up), and `Gunners.post`, `Mechs.add` and `Spiders.add` put one more in while the game runs (`clear` on each takes them all out). Mechs on one roof and tanks on one building stop short of each other (`MECH_APART`, `SPIDER_APART`). Posted crews make no camp. `/gallery/` redirects to `/?gallery`, so every other parameter works there too.

### Movement park

Open the [movement park](http://localhost:5181/course/) to practice in a separate map. Select an area at the top or press **1–7** for the plaza, bowl, banks, boulders, climbing wall, flight deck or [Ridge](http://localhost:5181/course/?area=ridge). The URL keeps your chosen starting point and renderer override. **R** resets there, **T** returns to the plaza, and **City** opens the main game. Drag to orbit, scroll to zoom and press **Esc** to pause. The city and park share health and stamina gauges, movement hints and landing feedback. The park also keeps speed and movement state visible during practice.

On the Ridge, follow the dirt path under the stone bridge to the summit, or traverse the fractured rock on either side. Try the curved quarter pipes and stairs, the [30° to 90° banks](http://localhost:5181/course/?area=banks), or the [wall](http://localhost:5181/course/?area=wall) with an overhang and a gap in the climbing surface. On the [flight deck](http://localhost:5181/course/?area=flight), press **E** or tap **Launch toward wall** for a repeatable wingsuit approach. Hold **Space** to grab the wall. The park uses the same movement, character rig and Rapier surface queries as the city. Coloured grips mark the gym walls visually. The collision mesh determines where Fey can climb.

Fey wears a flax top, charcoal shorts, a clay sash and a slate shawl that opens into wings. See [Monet’s character notes](../monet/README.md#the-character) to rebuild her model. Six chains move her fringe and side locks. Seven more carry the long tapered sections down her back. Monet’s `../monet/src/dynamics.ts` simulates their response to acceleration, updrafts and wind relative to her motion. After the cloth moves, `Character.clearShawl` bends the long sections around its folds. They share some sideways movement so they stay together in a bank while the tips can still fan out. See `test/hair.test.ts` and `test/shawl.test.ts`.

`../monet/scripts/glider-face.mjs` closes the eye and mouth openings, then draws the upper lids, irises, brows, nose tip and mouth on one continuous surface. The skin shows through around the irises. The script uses Sploot’s charcoal grain to stipple the blush onto her cheeks. Each silver lock has its own UV strip so the pencil strokes follow its curve from root to tip.

`src/charcoal.ts` uses the same grain at the transition between light and shadow, with a lighter touch across the bridge of the nose. The grain follows the UVs on her hair and shawl and the rest pose elsewhere. A light tint follows the pencil lines on each silver lock, with small broken highlights across the crown. The paint receives the same direct light, skylight and half-tones as the cloth. The locks share a rounded lighting normal across the crown. A little skylight catches the upward-facing curves inside her outline.

The soldiers and the mech use the same shader over their own textures. The props use local coordinates so the graphite grain follows them when dropped.

Fey and her animations come from monet next door (`../monet/public/characters/fey.glb`, `../monet/public/animations/iglesias.glb`), and so does the code that retargets the animations onto her (`../monet/src/retarget.ts`, `rig.ts`, `gltf.ts`). Soar fetches Fey’s GLB once. Three.js reads her visible model and Monet reads her rig from the same buffer. Like monet, `sploot` is mapped to `../src/index.ts` in `tsconfig.json`, for the types monet's code takes from it.

## Playing

The bar under the Soar logo tracks completed startup tasks. Soar loads the city, lighting, characters and props together, then prepares nearby roofs and draws the opening view before play begins. This also applies to shared links. **Try again** reloads the same view if startup fails.

Start on a small lookout outside the city wall. Run between the barrier and the supply crates to fly toward the gate. The [default view](http://localhost:5181/) fills the window with the game and HUD. Red tracks health and yellow tracks stamina. Both bars stay visible in fullscreen.

Open [debug mode](http://localhost:5181/?debug=1) for the settings sidebar, keyboard and controller hints, and diagnostic readouts. Add `?debug` or `?debug=1` to the address, or `&debug=1` alongside existing parameters, or tick **Debug mode** in the pause menu's Settings during play. The setting updates the address to match, so a reload keeps the mode. Remove the parameter or untick the box to play with the HUD alone. Your sidebar layout and readout choices stay saved for the next debug session.

- **Pause** — Press **P**, **Esc** outside fullscreen, or **Menu / Options** on a controller. Pausing releases the mouse. Select **Resume** to continue with your previous mouse mode. Switching windows or tabs suspends play and audio without opening a menu. When you return, click the game to capture the mouse again.
- **Settings** — Choose **Settings** from the pause menu or press **S** while paused. Adjust the style preset, graphics quality, sound, volume, ambient sound, camera steering and screen shake, or turn on debug mode. The debug sidebar shares these preferences. Changes save automatically on this device. During a shared settings preview, **Keep** and **Revert** apply to these changes too. **Back** returns to the pause menu.
- **Adaptive resolution** — Settings shows the current game resolution in pixels alongside the checkbox. Leave it on to lower resolution when frames stay slow. Turn it off to hold the sharpness selected under **Quality → Resolution** in the debug sidebar. On desktop the default is the display’s pixel density up to 2×. Changing quality presets keeps this preference.
- **Mouse look** — Click in the game to look around or steer without holding the mouse button. If the browser declines capture, hold and drag instead. **Esc** releases the pointer. Use **P** to pause in any mouse mode.
- **Full screen** — Press **Tab** during play. Debug mode also has a full screen button at the lower right. The detection meter and the **F** prompt (**X/□** on a controller) remain visible when needed. Press **Tab** again to leave fullscreen. In menus, **Tab** and **Shift+Tab** move between controls.
- **Detection** — Each yellow arc points toward a robot and grows larger and brighter as it notices you. A robot only notices you in front of it. Within 60° either side of where it faces, with a clear view, it recognises you instantly within 4 m, in about 1.4 seconds at 25 m and in three seconds at 100 m. Further round it notices you more slowly, and not at all from 90° on: behind it, its arc doesn't grow however close you are, crouched or standing. Height doesn't matter, because it looks up and down without turning. Crouching on a roof halves the rate. The arc turns red when the robot becomes hostile. After that it keeps track of you all the way round. Mechs see where their hull is turned, and spider tanks where their turret points.
- **Jetpack soldiers** — At bases with two or more guards, look for the one with a cyan light and twin turbines. Once the crew recognises you in flight, that guard lifts straight up and follows your last visible position. It accelerates gradually to 36 m/s (130 km/h) and brakes about 15 m away. Landing does not shake it off: it hangs over you for a second, comes down about 10 m from you wherever you are, and fights on from there on foot. Take off again and it is after you three seconds later. It also goes up after you on foot, when you are more than 40 m from it or more than 8 m above or below, even if only another crew has seen you and called it in. Break sight and it flies on to where it last saw you and looks about for eight seconds before it gives up and flies back to its own roof. [Try a flyby](http://localhost:5181/?at=125,475,300,0,f,0,-6,35&cam=0,12,1.2) with the local server running.

  Ground strikes and jump kicks can hit an airborne soldier within reach. Losing its last health point in midair shuts off the pack.
- **Soldier health** — A red bar above each nearby soldier’s light shows its remaining health. Each regular strike or jump kick takes off a third. The first two hits stagger the soldier. The third kills it and sends it tumbling. Headshots, sneak attacks and aerial executions kill in one hit. Press **R** to reset the crews.
- **Crew alerts** — A robot that catches a glimpse of you will investigate for two seconds. Once it recognises you, it tells the other robots on its roof where you are and which way you’re moving. Each takes the word in its own time, a fifth of a second to most of a second, so they don't all turn and go at once. Each robot still needs to recognise you itself before it can fire.
- **Losing a robot** — Break sight and the red arc drains over two seconds. Reappear while it’s red and the robot recognises you immediately. Once the whole crew loses sight of you, it searches for thirty seconds. If you disappeared in the sky, the robots run to the spot below you or the roof edge in that direction. They look round there for four seconds, then the whole line shifts along the edge to look from somewhere else, one way and then the other, further each time. Change direction behind cover and keep moving to slip away.
- **Robots on foot** — Land near a crew and some of them come after you. They run round cargo, climb stairs, hop onto crates and low roofs up to 2.6 m, jump gaps up to 5.5 m, and drop off a ledge up to 12 m to reach you. The soldier with the blade, the one with the shotgun and the nearer half of the rifles come. The rest hold the high ground and cover them. They will come from up to 140 m away. If you slip away, the ones that came look round where you were last seen, then go on the way you were heading and look again, 10 m further each time and out to one side or the other, so one of them comes round each end of whatever you hid behind. After thirty seconds of that with no sight of you they walk home. One that dropped too far to climb back stays below and keeps watch there. Soldiers turn at a set speed, never all at once: about 170° a second on their rounds and 315° a second once they're onto you. One that has to go more than about 60° off its way stops and steps round first. None fires until it has come round to within about 17° of you, so getting round one buys you a moment.
- **Radio** — A crew that has you in plain sight calls it in. After 1.2 seconds every crew within 180 m knows where you are and moves to that side of its roof, each robot taking it in a moment apart from the next. They still have to recognise you themselves before they shoot.
- **Who carries what** — The light over a soldier tells you. **Red** is the rifle. **Orange** is the missile launcher. **Yellow** is the shotgun: every pellet that lands counts, so it is worst within 15 m and harmless past 46 m, and its owner runs in to use it. **White** is the marksman. It shoulders its rifle, puts its visor behind the scope, and a hair-thin red laser runs from the rifle’s muzzle to you for the five seconds the charge takes. The line stays thin, with a faint glow around it and a small red spot where it lands on you, and gets brighter and brighter, going white-hot for the last half second. Then it fires a laser: a beam that crosses 150 m in a sixth of a second and takes half your health. Every shot is charged from nothing, and the charge drains quickly once it loses sight of you, so put something between you and it. **Green** is the grenadier: it lobs a shell fused to burst where you are heading, with a 6.5 m blast. **Magenta** is the blade: it sprints at you, raises the blade over its shoulder, and cuts 0.45 seconds later for a third of your health. Step out of reach when it raises the blade, or hit it first to break the swing. At you on foot the launcher fires level, straight at you, with an 8 m blast: run, don’t stand. A full crew is three of these and one heavy weapon. Crews of one or two carry rifles. Only the two with heavy weapons back away from you, and only to use them: see **Their own fire** below. Come within 1.8 m of a soldier on foot and it hits you with whatever it carries: it draws the weapon back and drives it into you 0.32 seconds later, for a fifth of your health, then needs a second before the next. Out of that reach it stands its ground and keeps firing.
- **Their own fire** — Blasts and bolts hurt them as well as you. A missile or a shell kills every soldier within half its blast and takes a health point from those further out, throwing them back, unless there is a wall between. A bolt that hits a soldier takes one of its three points, and a marksman’s beam kills it outright. A blast against a mech’s launcher or exposed head costs that part a point. They know all this. Nobody fires along a line that passes within 0.9 m of another soldier: with one of them between you and a gun, it holds its fire. A launcher or a grenadier will not fire while it, another soldier or a mech stands within a quarter more than the blast’s reach of you (10 m for a missile, 8 m for a shell): it walks backward, facing you, until it is clear, and a mech holds its burst while a soldier is within 6.5 m of you. So close in on a heavy weapon and it has to give ground, stand among them and the heavy weapons stay quiet, and what is already in the air when you run into a crew lands on the crew.
- **Mechs** — About one broad roof in four has a walker standing 4.75 m tall: black, hazard-striped, on reverse-jointed legs, with a four-barrelled launcher for each arm. It hits very hard and turns very slowly: the feet come about at 26° a second, stepping round one at a time, so facing the other way takes seven seconds, and the hull twists no more than 46° past them. It can only fire at what the hull has come round to. Get behind it and stay there. It fires missiles in bursts of four: one arm empties its four tubes in about a second, then the other arm does, and each arm takes six seconds to reload. The missiles are slow, 13 to 19 m/s, so in the air you can simply outfly them and on foot you can beat one to a corner. They turn tightly and follow you for seven seconds. One that lands on you takes seven tenths of your health, and a near miss up to 11 m away takes less. It holds its fire at anyone within 7 m of it. It cannot be killed in one go. It has three health bars: the **left launcher**, the **right launcher** and the **head**. Each launcher takes five hits, and a destroyed one is blown off: the mech staggers, the launcher clatters onto the roof and a charred stump hangs where it was, so it fires half as often and then not at all. The head is behind armour, with a grey bar, while either launcher still works. Once both are gone the lamp in its head burns hot, its bar turns gold, and eight more hits destroy the mech. With nothing left to fire it walks at you. Arrows hit whichever part you aim at. Its arms and head are over your head on foot, so fists and boots only reach them from a jump or from above. Stand at its feet and it raises a foot for 0.7 seconds, then stomps for six tenths of your health: get more than 4.6 m away before it lands. It hears the same radio as the crews and puts its own sightings on it, and keeps after where it last saw you for thirty seconds.
- **Spider tanks** — About one staffed building in five (never a mech's) has a six-legged tank on it, 3.1 m to the top of its turret and nearly 5 m across its feet. It walks on anything solid, whichever way that faces: it starts on a wall a few metres under the roof, and goes along walls, round their corners, over the edge onto the roof and back down. It walks at 1.5 m/s and runs at 3.2 m/s when it is after you, and it comes about only as fast as its feet can walk it round: 35° a second on its rounds and 75° a second after you. At an edge its leading feet reach over and take hold first, its body tips over on an arc, and its trailing feet let go last. It keeps to the outside of a building and will not crawl into a ruin's rooms. Its turret turns at 74° a second whatever the hull is doing, and its cannon fires one shell at a time: 1.4 seconds to lay the gun on you, then a shell sent nearly flat, fused to burst where you will be, and 3.6 seconds to reload. That is a grenadier's shell sent at 78 m/s where a grenadier's leaves at 46, so there is less time to turn away from it. It reaches 190 m and holds its fire within 9 m of itself. The gun raises 60° and lowers 17° from the hull, so a tank on a wall can't fire at what is straight out from that wall: it climbs to where the gun will bear, and it won't cross onto a face that only takes it further from a shot. Come within 4 m of it on foot, in front of it, and it rears and stabs with a foreleg, 0.55 seconds after it starts, for four tenths of your health. It has two health bars: the **turret** (five hits) and the **hull** (eight). Destroy the turret and it can only come after you to stab. Destroy the hull and the tank is a wreck, and a wreck on a wall lets go and falls. Losing its turret staggers it for a second and its gun falls slack, and any hit tells it where you are. It hears the crews' radio and reports on it, and it keeps after where it last saw you for 25 seconds. You can hear its feet within 50 m.
- **On foot** — WASD to move, Caps Lock to toggle walking, Shift to sprint, Space to jump and F to strike. Click the game to enable mouse look.
- **Sliding** — Build speed with **Shift** or **RT/R2**, then tap **C** or **B/○**. On touch, tap **Slide** when it replaces **Crouch**. Fey slides feet first for about four metres on level ground. Steer with **WASD** or the left stick, pull back to brake, or tap crouch again to stand. Jump to carry your speed off a roof. Hold sprint to run again as the slide ends. Under a low beam, Fey stays low until she has room to stand.

  Try the [banks in the movement park](http://localhost:5181/course/?area=banks). Sprint down a bank and slide to pick up speed. Going uphill slows you down. Sliding past guards gives you a lower profile, but they can still spot you at the usual rate.
- **Sky walrus** — Press **V** to whistle for him. Each successful call has a ten-second cooldown. Follow the tusk marker as he finds a clear route to meet you, even if you turn or take off. On foot or in a jump he swims to wherever you are now. With the wingsuit open he matches your flight path to come up underneath you. Jump toward him to vault aboard. Fey pushes off his head or tail with both hands, plants one hand on his flank, or catches a flipper for a boost from below. You can also press **Space** while standing nearby. Drop onto him from above or glide in with the wingsuit to land directly behind his shoulders. Once you leave him more than 60 m behind and he goes offscreen, he and his marker disappear.

  Move with **WASD** relative to the camera, just like walking. Move the mouse to look around. Hold **E** to climb or **Q** to descend, alone or while moving. **Caps Lock** toggles slow swimming and **Shift** builds speed. Release the controls to coast to a hover. Look where you want to go and press **Space** to jump off. Fey turns and jumps along the camera heading even if you’re steering the walrus another way. In open air the wingsuit starts unfolding after 0.4 seconds. Press **Space** again to open it sooner.

  Fly into a wall or dive onto a roof and he bounces away with a hollow balloon sound. Only the speed into the surface counts. Brush past a wall and he slides along it quietly.

  On a controller, click the **left stick** to call him and press **A/×** to ride or jump off. Move with the left stick and look around with the right. **Y/△** climbs and **B/○** descends. Hold **LT/L2** to slow down or **RT/R2** to speed up.
- **Bow** — Hold the right mouse button to aim and left-click to fire. On foot or riding the walrus, release the right button before you jump. You can aim all the way around during a jump, fall, glide or walrus ride. The mouse turns the view independently of steering. Airborne aiming runs at one-fifth speed, including on the walrus. Landing or releasing the right button restores normal speed immediately.

  A full stamina bar gives you eight seconds of aim. Sprinting also uses stamina. If the bar empties, Fey lowers the bow. Let the bar recover to 20% and hold right-click again. A body shot takes off a third of a soldier’s health. A headshot defeats the robot instantly. The reticle flashes gold on a hit and closes when the next shot is ready.
- **Stamina** — The yellow bar below the red health bar refills by 36% of a full bar per second while standing still, 24% while walking or sneaking, 12% while running and 4% in the air. Sprinting spends 16% per second. Uphill, Fey can walk or run at most. Uphill movement on foot uses 12% of the bar per vertical metre gained, even at a walk. On a wall, moving uses 5.5% per metre in any direction. A leap costs 16%. Hanging still holds stamina steady. At zero stamina Fey lets go. Holding sprint lets her speed up again when she levels out or turns across or down the slope. If you run out, you can sprint again at 20%. Tucking in flight costs nothing.

  A strike or jump kick costs 7%. Each execution costs 16%, including flybys and each leap in a chain. You pay when the move starts, and recovery pauses during the move. The bar turns amber when you're too tired to execute or recovering from exhaustion.
- **Sneaking** — Tap **C** or **B/○** to crouch and tap again to stand. Fey sneaks at 2 m/s. While crouched, hold **Shift** or **RT/R2** for a 3 m/s stealth sprint that uses stamina. Release sprint to slow down while staying low. Both gaits quiet her steps. The yellow arc fills half as fast, and low cover can hide her. No robot notices her behind it (see **Detection**), crouched or not. From the front it still recognises her immediately within 4 m. If you turn crouch off under a low ceiling, she stands once there’s room.
- **Sneak attack** — Crouch behind an unaware guard and face it within 3.5 m. When the marker appears, press **F** or **X/□**. Fey steps in with an elbow, takes the guard down for good and returns to her crouch. This costs 16% stamina. If the guard turns to face her before contact, the elbow deals normal damage.
- **Rooftop loot** — Walk within 2.7 m of an orange crate and press **E** or **Y/△**. Each crate adds one bundle of **Metal Scraps** to your inventory and restores up to half of your maximum health.
- **Inventory** — Choose **Inventory** from the pause menu. To open it directly while playing, press **I** or **View / Share**. The game pauses while you check your items. Each stack occupies one square in the grid, with its count in the lower right. Select a stack to see its name and category below the grid. Select **Close** to return to the pause menu or, if you opened inventory directly, to resume play. Metal Scraps stack together for future crafting. You keep your items through respawns and return visits. Reloading the game empties your inventory and resets the crates.
- **Climbing** — Jump toward a wall with **Space** or **A/×**. A single tap is enough. Fey keeps reaching for a ledge as she descends. She can grip fixed surfaces from 45° through vertical if she has room for her hands and feet. Approaching a wall from level ground requires a jump. On an uphill walk she starts climbing automatically when the slope steepens past 45°. She walks again as soon as she has footing on a gentler slope. You can run on a 45° slope or jump onto it to climb.

  Crouch with **C** or **B/○** and move over a ledge to turn and lower onto the wall. Fey hangs there even if you keep holding forward. Move down to descend, or release forward and press it again to pull up. Walking off upright leaves her hands free. In the wingsuit, hold **Space** or **A/×** and fly toward the wall at 108 km/h or less to catch it.

  Use **WASD** or the left stick to climb up, down and sideways. Keep moving sideways to reach around a corner. Hold up to pull onto a ledge with room to stand, including sloping roofs up to 45°. Face a low ledge and press jump to pull straight up. On a narrow wall, release the controls to stand on top or keep moving forward to go over the far side.

  To climb the central spire, [start at the west entrance](http://localhost:5181/?at=-314,12.895,0,90,g&cam=90,-33,1.55). Face east toward the tower. Jump against the wall and hold forward to pull over the pale concrete lip. Stand on each landing to recover before jumping again. The route crosses the gatehouse roof at 120 m and continues between paired piers to the 1,280 m summit. Each wall rises at most 12 m.

  Press jump to leap up to 1.8 m in the direction of travel or straight up at rest. A sideways leap beyond the edge carries Fey into open air. Hold back and jump to kick away from the wall, adding left or right for a diagonal exit. Press **C** or **B/○** to let go.
- **Ground combos** — Press **F** to strike in place. Hold any **WASD** direction or tilt the left stick as you press **F** to turn and step into the strike. Standing attacks can turn toward a visible robot within 3.5 metres. A moving attack lunges at a robot up to 5.5 metres away in the chosen direction, then plants the lead foot just before contact. She needs a clear path across solid ground. Press **F** again during a strike to queue the next move. Each press remembers your movement direction, so you can switch between planted and moving strikes within a combo. Each new strike can pick up another target. Fey alternates right and left through the whole combo and remembers the last side even if you stop early. A right lead opens with a right haymaker followed by a left. A left lead opens with a crossing elbow and a high crescent kick. Both strings finish with a leaping uppercut on the seventh hit.
- **Jump kick** — Press **Space + F** together or tap **F** during a normal jump. Fey turns over her shoulder, sweeps her heel across the target and lands on the other foot. The spin reverses when she kicks with the opposite leg. She can close on a nearby robot without an execution marker. Press **Space + F** during a ground strike to queue the kick, or **F** after the kick connects to strike again on landing.
- **Midair takedown** — Press **F** or **X/□** on a marked jetpack soldier in flight. Fey flares, draws her knee up and drives a side kick through the guard’s chest. She slows to about 3 m/s during the windup while the world keeps moving at full speed. Steering returns at contact. Over the next 0.44 s she opens her wingsuit and builds back to roughly 60% of her entry speed.
- **Aerial combos** start with **F** on a marked rooftop robot. At **300 km/h** or faster when you press **F**, Fey tucks both knees and drives a two-foot dropkick into the robot. The faster she dives, the farther it flies, up to full power at **450 km/h**. At lower speeds the opening attack depends on her approach angle and the robot’s facing. Press **F** again during the rebound or within 0.9 seconds of landing to leap to another marked robot within 8 metres.

  Robots that have detected Fey can keep firing during the dive, rebound and follow-ups, including the marked robot. Their aim gets much worse, though a direct hit can still hurt Fey.

  Each follow-up uses the direction Fey faces when you press **F**. A nearby target to the side can draw a crossing elbow, and a diagonal approach can lead into a high crescent kick. Otherwise she favours a rising kick on tight diagonals, a lunging punch to either side and a side kick on wide turns. She avoids repeating either of her last two hits when choosing between these three moves. Straight ahead she alternates kicking feet. On a turn she leads with the side that fits the approach. Behind her she looks over her shoulder and spins into a kick. She alternates uppercuts and rising kicks against higher targets.

  From 4 metres away horizontally, she plants one foot on a reachable roof and pushes off once. She stays airborne for shorter hops and over open gaps.

  Between hits she gathers her legs and opens her arms for balance as she descends. You can press **F** anywhere in that motion. If you wait until she touches down, she keeps facing the fight through the backward step unless you steer.
- **In the air**: Space opens the wingsuit. It also opens by itself once you're falling fast. As it opens she gathers in, then flings her arms and legs out and settles into the glide.
- **Flying** — Hold **W** to dive and **S** to flare. A sustained dive steepens toward vertical and can reach 500 km/h. Release **W** to ease back into a glide or press **S** for a quicker pullout. In still air Fey glides about 3.2 metres forward for every metre she descends at about 220 km/h. Use **A** and **D** to bank, **Shift** to tuck and **Space** to brake. The brake slows Fey to about 100 km/h in a few seconds and helps her land near a surface.
- **Fine pitch** — Hold **C** while diving or flaring for one-third strength. Release **C** mid-manoeuvre to return to your chosen strength. On a controller, move the left stick partway for a smaller correction.
- **General → Flight** — Adjust **Dive strength** and **Flare strength** independently from 25% to 150%. Both start at 100% and apply to the keyboard, controller and camera steering. These settings leave hands-off gliding and automatic landing unchanged. [Try a dive above the clouds](http://localhost:5181/?at=0,3150,350,0,f,0,-19,58&cam=0,18,1.13) with the local server running.

  The wheel zooms. Wind streaks and a wider view come in with speed: the streaks from about 70 km/h, ribbons facing the camera (not one-pixel lines), and in a dive up to 1,400 of them, longer, wider, brighter and closer, tearing past the picture. From about 220 km/h the picture shakes a little, more the faster she goes (Screen shake in the options' Camera section turns it off, and it's never on in motion sickness mode). The picture is drawn between physics steps, so it stays smooth at any frame rate.
- **Settings → Steer with camera** is on by default. Click the game and move the mouse, drag on touch screens or use the right stick. Aim left or right to turn, up to flare and down to dive. A short pull up cancels a dive. Hold **W** for a sustained dive. When you stop steering, the camera follows Fey’s glide from behind. WASD and the left stick take priority on each axis. Turn the setting off to orbit Fey freely without steering.
- **General → Cloud generator** — In **Mixed sky**, press **Generate clouds** for a new sky over the same map. Enter a seed to repeat a layout. Try `22` from the launch tower.
  - To fly around a single formation, choose **Rising tower** or **Stepped bank** and press **View in noclip**. Leave the seed empty for the examples (`23` and `31`), or enter a number to try another shape. Turn around the bank to see where the smaller folds join the crest.
  - **Restore original** brings back the starting sky and returns you to the position you left to view a formation. Previews stay out of saved looks and shared links.
- **Sky fish** swim in schools of 200–800 past the launch roof, between the towers, across updrafts and high above the clouds. The biggest schools stretch about 156 m along their path. Look for one about 100 m below the launch roof. Fly through a school to see it part around Fey and close behind her. Stay within 16 m of the fish for 1.5 seconds in flight and the school darts away, climbing or diving clear before settling back into its usual pace. The fish leave Fey’s speed and heading unchanged.
- The **sky whale** swims a nearly level circuit among the upper clouds, between about 1,940 and 1,990 m. Look up beyond the first thermal from the launch roof. Climb above it, glide along its back toward the head and hold **Space** or **LT / L2** to land. Fey and the camera turn with the whale. She can run across its back and jump off with its momentum. Watch for the flippers when passing underneath. To [try the approach](http://localhost:5181/?at=130,2048,1430,-90,f,-45,-9,0&cam=-90,14,1.5), hold the brake as soon as the game opens.
- **Updrafts** carry air at 80–95 m/s along their centrelines. Steeper paths give you more vertical lift. As you move out, the lift drops and the air turns you around the column. The current fades at the outer edge and at both ends, so you can bank away or carry your speed out of the top.

  Long, tapering wisps spiral around the column at different speeds. Their direction and pitch show how the air moves. The gaps between them are still part of the current. **Debug → Movement → Flow tubes** replaces the wisps with a wireframe tracing each updraft. Blue rings mark its full width at one-second intervals along the flow. Cyan pulses show the direction of travel. The centreline shows wind speed, from blue at rest through cyan at 14 m/s and yellow at 40 m/s to red at 100 m/s and above. The wireframe fades with camera distance, starting at 120 m. **Wisp distance** sets the visible range for both views.
  Wisps stay bright and wide out to 320 m, then fade smoothly to the **Display → Distant wisp opacity** setting by 1,350 m.
  Golden hour keeps 8% of their original opacity beyond that distance. The slider leaves nearby wisps and flow tubes unchanged. The **Position readout** shows the kind of updraft and the local lift.

  - **Thermal** follows a broad, winding path.
  - **Twister** spins fastest around a calmer core.
  - **Column** rises steadily with little sideways movement.
  - **Pulse** surges at regular intervals as you climb.
  - **Ribbons** vary in both width and spin along the climb.
  - **Jet** carries you steeply upward in a narrow current.
  - **Rail** carries you sideways as you climb.
  - **Staircase** follows a wide, rising spiral.
- **Share → Copy settings link** embeds a compressed snapshot in the link. It includes the full look for both directions, even if you changed only one slider. Turn off **Include personal settings** to leave flight and camera controls, readouts, quality, resolution and sound up to the recipient. Turn on **Include current view in link** to share the position, movement and camera angle too.
- New settings links open in debug mode so you can preview the changes. **Keep** saves the preview and any further edits on this device. **Revert** restores your previous settings. Reloading before you choose also discards the preview.
- **Export JSON** and **Import JSON** share the same settings as a file. Use a file if the link is too long for a message or the recipient cannot reach your local development server.
- **Share → Copy link to here** saves the current position, velocity, movement mode and camera view in a link. A link saved in noclip opens in noclip.
- **Debug → Readouts → Position readout** shows player and camera coordinates, altitude, speed, glide ratio and movement state. **Copy position** copies the state as JSON. In the console, use `soar.where()` to read the state and `soar.goTo(state)` to restore it.
- **Debug → Noclip** lets you move through the city without collisions or gravity. WASD moves relative to the camera, E or Space rises, Q descends, Shift speeds up and C slows down. Switch it off to resume from that spot.
- **Debug → Physics objects** outlines nearby active collision shapes in cyan, including buildings, rooftop equipment, ragdolls and the whale. It starts off each session.
- **Debug → Robot navigation** draws where the robots can stand within 48 m of Fey as green crosses half a metre apart, the leaps they have found in orange, and the routes they are following in magenta. While it is on, the whole area in view is sampled. Otherwise only the tiles a robot has needed are. It starts off each session.
- **Landing** depends on impact speed relative to the surface. Keep total speed below **234 km/h** and downward speed below **18 m/s**. Fey can land from a steep glide, a bank or a sideways approach if she clears the edge and has room to stand. She turns into the direction of travel as she folds the suit.

  Hold **Space** or **LT / L2** in flight to brake and steer toward a reachable landing. Fey checks roofs and open windows ahead and to either side. She banks into each assisted turn, dipping the inside arm, then levels out as she lines up. For a window she brakes early, draws in her arms and legs and lands on the floor inside. She needs enough room to clear the sill, stand up and stop. When she is too high or too close for an easy descent, she drops steeply onto the roof and flares just before her feet touch. Keep holding the brake to follow the route.

  Steering or tucking takes over immediately. Let go of those controls while braking to resume assistance, or release the brake to cancel it. The **Position readout** shows the remaining height and the expected landing. A late brake or a wall with no reachable way around it can still lead to a crash.

  - **Run-out** starts at 3.5 m/s of horizontal travel. She reaches with the lower foot, bends her knee to take the weight and steps into the run. You can steer immediately.
  - **Rolls** take over at 46 m/s total speed or above 8 m/s of descent when she has enough horizontal travel. A fast skim carries her into a long dive roll. A shorter or harder descent calls for a tight tuck. In between, she rolls over one shoulder. Each can lead on either side.
  - **Two-foot catch** absorbs a drop with little horizontal travel. Fey brings both feet under her before impact and keeps them planted as she sits back. The harder the drop, the deeper she bends her knees. Her arms swing forward for balance, then she draws the lead foot back as she stands.
  - **Hand plants** are reserved for wingsuit touchdowns at up to 1.5 m/s horizontally and 4.5 m/s downward. On the lightest arrivals she plants one palm and knee. From 2.5 m/s downward she sets both palms between her knees, with both boots planted.

  **Debug → Landing marker** starts off each session. While you hold the brake, the ring shows where Fey will first touch down if you keep holding it. On a window approach the ring marks the floor inside. It appears only for a verified landing on a fixed surface below her. It disappears when you take over, release the brake, land or lose the route.

  **Crashes** happen when she exceeds those limits, hits a wall without catching it, clips a roof edge, or tries to land without room to stand. A crash leaves the checkpoint and platform count unchanged. She tumbles as a ragdoll. In the air she comes round after a couple of seconds and gathers herself over about two more, from however her limbs were, as the suit reopens; she flies on the way you choose: hold a direction while she tumbles (W along the camera's look, S back, A and D to the sides) and she comes round heading that way, or along a wall if that way is into it. With no key touched she carries on as she was falling, or out from whatever she hit. On the ground, once her limbs have slowed for an eighth of a second, she gets up in one 0.95-second motion. She turns toward a held direction just past halfway through the rise. The camera eases round to her new heading. She can tuck and rock up from her back, push up from her front, brace on either side, draw her feet under her from sitting or step up from her knees. If she landed folded forward, she plants both hands before bringing a foot through.

  Fey gets up or reopens the suit in place when there's room. If she's still sliding, rolling or falling and can't recover there, she keeps tumbling. The game only moves her once she's been in contact with scenery for two seconds with her hips and both shoulders each staying within seven centimetres of where they started. It looks for room to stand and take a step or glide clear nearby. If she's still trapped, it looks for safe footing or open air within eight metres horizontally of where she ended up, then near her position just before impact. Only if both searches fail does she return to the checkpoint.

  Choose **Reset** in the pause menu or press **R** to return to the checkpoint and resume play. It clears the walrus whistle cooldown and restores every rooftop crew to its starting state. **T** returns to the starting lookout and **P** pauses. `soar.timeScale = 0.1` in the console plays everything in slow motion.

### Phones and tablets

Turn the device sideways to load Soar. Rotating upright pauses play and
turning back resumes it. Tap **Pause** to open the menu and see the names of the current controls.

- Move with the left stick. Drag the view to look around or steer in flight.
  On iPad and larger tablets the right stick also controls the camera.
- Tap the gold arrow to jump. Once clear of the roof, tap the wings to glide.
  Hold the parachute to brake and land. Push the left stick forward to dive,
  pull back to flare, or move sideways to bank.
- Jump into a wall or hold the parachute on a slow approach to grab it. Use the left stick to climb, tap **Leap** to change holds or tap **Let go** to drop.
- Tap the crosshair to aim, then the bow to shoot. Tap the X to lower the bow.
- The top row opens fullscreen where available and the pause menu. Tap **Settings** in the pause menu for game preferences. Debug mode adds a button to open the full sidebar.

### Controller

Connect a gamepad, focus the game and press a button. The help and pause menu switch to controller prompts when you use the pad and back when you use the keyboard or mouse. Soar uses the browser's standard gamepad mapping. The labels below show Xbox and PlayStation buttons.

| Control | On foot | In flight |
| --- | --- | --- |
| Left stick | Move relative to the camera. Tilt a little to move slowly. | Push forward to dive, pull back to flare and tilt sideways to bank. |
| Right stick | Look around | Aim to steer. With **Steer with camera** off, look around freely. |
| A / × | Jump, grab a wall or leap while climbing | Tap during a fall to open the wingsuit. Release and hold again to brake or grab a wall at low speed. |
| Y / △ | Open a nearby crate | — |
| X / □ | Strike or sneak attack a marked guard. Tap again for a combo. Press with Jump or during a jump for a spinning kick. | Swoop on a marked target. Tap again to chain. |
| RT / R2 | Sprint | Tuck |
| LT / L2 | Walk | Brake. Hold near a surface to assist the landing. |
| B / ○ | Slide at sprint speed, toggle crouch at lower speeds or let go of a wall | — |
| LB / L1 and RB / R1 | Zoom out and in | Zoom out and in |
| Menu / Options | Pause or resume | Pause or resume |
| View / Share | Open or close inventory | Open or close inventory |

While paused, use the D-pad to move up or down and **A / ×** to select. **Y / △** opens Settings. Press left or right to adjust a setting and **B / ○** to go back.

D-pad **←** performs the same checkpoint reset as **R**. **→** returns to the starting lookout. With **Debug → Noclip** enabled, use the left stick to move, A / × to rise, B / ○ to descend and the triggers to control speed.

### The animation state

Enable **Debug → Animation state** to see the animation blend, movement speed and flight controls at the top right.

## Code

- `src/world.ts` generates the tower, rocks, clouds and updrafts from a seed. Each updraft has one centreline through its `points`. Each point gives a 3D position, `directionIntensity` in m/s along the tangent, `width` in metres from the axis to the edge, and `rotationIntensity` in signed m/s at that radius. `sampleUpdraft` uses a cubic spline for position and interpolates the three values between neighbours. `streamAt` finds the closest cross section in 3D. Directional force falls off from the axis with a Gaussian profile, retaining 10% until the edge fade. At a fraction *r* of the radius, the tangential speed is `rotationIntensity × r²`. Both forces fade over the outer 28% of the radius and at the ends. The same file handles floor queries and block hits.
- `src/ruins.ts` generates the city. `new RuinCity({ cloud, floor }).add(seed, boxes, options)` builds the sections and returns the landing blocks. Each box sets the footprint and height of a sci-fi brutalist structure. Stacked boxes share a building, with a broad podium under the upper floors. `src/kitBlocks.ts` chooses the massing, setbacks, crowns and service levels from the seed. `src/blockDetail.ts` adds cast concrete piers, sloped armour, cooling fins and recessed service bays. The pipes bend into wall ports and share the building mesh. A cut through a pipe removes the run, and distant buildings omit the pipes. The game reuses designs on similar sites to keep the city instanced.
- `src/capital.ts` arranges five rings around the central spire. Its three wings rise among 28 smaller buildings on separate foundations. Eight avenues pass between pairs of gate towers at the outer wall. Two rows of low viaducts follow the circular streets. After 160 m of clear air, `layoutRuins` resumes the original seeded scatter. The lookout sits on one of these outlying roofs. The west buttress and its rest ledges share the same collision geometry at every detail level. `src/roofLayout.ts` fits rooftop machinery to the finished roof dimensions. `RuinPlan.roofSites` shares these positions with rendering and collision. Forced modular forms and `kit: 0` remain available for testing earlier families, including the rings, cantilevers and broken caps.
- On nearby buildings, `src/blockDetail.ts` measures the inside edges of recessed panels. The sloped grille needs two perpendicular surfaces. Its back bears on the wall and its foot sits on a sill or turns against a side pier. `src/blockEquipment.ts` fits the largest grille the corner supports at the original proportions. Flat panels take ducts or pipes that return into wall sockets. Long recesses carry supply and return pipes on brackets with a smaller branch line. A neighbouring wing or a cut can rule out an entire installation.
- Flat grates take three different connections. Above the glazing, two horizontal pipes link a grate to a five-section filter bank. Between fins, a pair of supply and return lines rises from a flanged housing and bends sideways into separate ports. A tall shaft takes larger pipes that run straight from a junction box to the underside of the grate. Each assembly fits inside one recess. The generator keeps the intake clear and removes both lines if a cut reaches the assembly.
- `src/roofLayout.ts` projects the building’s service runs onto the roof and compares layouts facing each side. It favours a short connection to the roofhouse and leaves a clear aisle for servicing the machines. Each row of fans, tanks or generators shares a raised base and two pipes. Damage to a base removes the machines beyond the break on that branch. The longer equipment row sets the orientation of the house. Two generators on opposite sides share a rectifier. Larger banks feed a single-mast repeater on the right or a low switchroom with paired ducts on the left. The switchroom also fits sheltered terraces. Tank rows feed staggered pressure columns or a pump with the shutoffs closest to the longer row. Lift shafts carry two stepped power packs against one rail. Turbines connect to a scrubber or a compressor and cooler. Crews guarding a working installation bring supplies and leave its machinery in place.
- `src/roofConcrete.ts` builds each [roof station](compare/roof-assemblies.jpg) as one assembly. On a broad drum, two unequal aerials share a beam above the control room. Two overhead pipes cross the court to an air intake with a pair of sloped ducts. Shallower drums take a transverse uplink or a low cooling plant. Compact drums take the repeater. The whole station scales together to leave a two-metre perimeter walk.
- `src/roofSurface.ts` divides the slab into concrete pours with shallow drainage channels, expansion joints and inspection covers. `roofCourses` in `src/kitBlocks.ts` supplies the same hatch footprints to the placement and mesh generators. Both games and the map maker use the same roof layout.
- A loading shutter needs a level sill and a vertical recess. A hydraulic brace spans two cooling fins at an expansion joint. Pipe banks start in junction boxes, with a filter stack alongside and a heat exchanger at the upper outlet on taller runs. The generator scales each wall fitting to the available width, height and projection, skipping undersized openings. Vented caps sit directly on the two rooftop exhaust stacks.
- The simplified profiles in `src/blockParts.json` come from parts 1A, 1B, 1C, 1D, 1G1, 1G3, 1H, 1I, 1J, 2A, 2B, 2C, 2E, 2F, 2G, 2I, 2J, 2L, 2M, 2N, Plane.008, Plane.037 and the antenna and cabinets on Cube.082 in *Sci-Fi Kitbash Volume 1, Blender Asset Lineup Part 2*. To rebuild them from the original Blender file, follow the command in `scripts/bake-block-parts.py`.
- `src/cityPlan.ts` lays out avenues, courtyards, gate towers and a landmark. The map maker’s **District** seed controls this street plan. **Lay out** keeps the architectural seed and **Undo layout** restores the previous map. Blocks within 70 m form a group so the generator can place bridges between them.
- In the [map maker](http://localhost:5181/maker/), click a building to edit its box. **Block** stacks another box on the selection. Slide **Seed** to change the architecture. **Cut volume** adds a polygonal prism. Drag its corners, set **Bottom** and **Top**, and use **Top ΔX** and **Top ΔZ** to lean the cut. Turn on **Destruction** to see existing cutters. Set **Random damage** to zero to keep only hand-drawn cuts. **Example** restores the sample street. Copy and load JSON to save and restore maps.
- Choose **Impact**, then click a wall to cut a jagged hole. Escape cancels placement. The centre sits just inside the wall, leaving a flat sill to catch rubble. Resize or tilt the cut, change **Impact noise** for a rougher outline, or press **Reshape impact** to cycle through eight shapes. The map stores the seed and noise on the cut.
- **Wall collapse** breaks exposed rooms down in five stages. The Blender bake breaks through lintels and slabs and removes unsupported fragments. Where an upright wall has room for two storeys, `src/ruinBays.ts` fits a section between the surviving edges. The volume lost to collapse increases the rubble bank below it.
- **Edge damage** chips the most exposed concrete first. Cracks and patches of missing plaster fade with distance from the cut. Wide openings can have a sheared floor hanging from the wall. **Exposed rebar** controls the bent rods and ties hanging between those broken edges.
- **View cut** cycles through the map’s cut volumes. Toggle **Fractures and debris** to preview the bare cuts. **Reroll** changes the **Fracture seed** while keeping the architecture, cuts and landing areas in place. **Edge damage**, **Exposed rebar** and **Loose rubble** apply to both hand-drawn and random cuts. The map saves these settings under `destruction`. Older maps use the defaults.
- `src/ruinMap.ts` builds maps with world-space cutters of the form `{ poly: [[x,z], …], y0, y1, offset: [dx,dz] }` in metres. The offset of the upper ring is optional. A cut can cross several blocks. `src/blockCuts.ts` clips the concrete, removes unsupported cladding and seals the exposed faces. `src/ruinEdges.ts` chips the rims. `src/ruinDebris.ts` builds broken slabs and bent rebar, then uses `src/debrisBed.ts` to settle rubble in layers on surviving ledges.
- Each loose piece needs three contacts around its centre. Pieces that would bridge a steep drop or sink into a neighbour are skipped. Overlapping blocks share a single layer of broken concrete on each cut surface. The Blender bake checks for folded faces after simplification and rounding. Run `npm test -- test/ruinSolids.test.ts` in `soar/` to check the packed assets and the thickness, winding and closure of individual debris meshes.
- The near mesh adds chipped corners to loose blocks and a second ring of vertices to each gravel pile. `src/rubblePaint.ts` generates the aggregate and concrete colour and height together. Gravel height displaces the interior of the pile by up to 8 cm before rocks settle on it. The perimeter stays fixed. Angle-weighted normals soften the piles, rocks and worn slab edges while keeping sharp breaks.
- **Wall relief** lights individual stones and cracks from the slopes of the same height maps. The map maker always previews this detail. In the game, High and Ultra enable it by default. The fine relief fades out by 32 m. The pile shape and softened shading remain at lower settings.
- Damage is generated when the building mesh is built and stays fixed during play. Each building keeps a single mesh and material at each detail level. The near mesh supplies collision for the structure and large fragments. Small chips and rebar are visual details. The game uses rectangular landing areas on roofs and at the bases of breaches. [The lineup](http://localhost:5181/?ruins=lineup) also shows the older modular families. See `test/kitBlocks.test.ts`, `test/ruinMap.test.ts` and `test/ruins.test.ts`.
- Both games and the editor use precomputed geometry. To regenerate it from Destruction Tools 3.0, run `blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P scripts/bake-destruction.py -- /path/to/destruction_tools` from `soar/`. The script runs the add-on in Blender and writes 20 wall sections and seven rocks at two levels of detail to `src/destruction.json`. It samples the sphere cutter’s Geometry Nodes modifier into `src/impactSamples.json`. The game approximates each sphere with cutting planes so Blender is only needed to rebuild these files.
- `src/flight.ts`: `Flyer`, the player's simulation, with no renderer either, so it can move to sploot as it is. Walking and jumping, then flight as a rigid body in still air: a velocity, and an attitude with its own turning rate. Lift goes by her angle of attack, a side force by her sideslip, and the air turns her to meet it (she weathervanes in pitch and yaw, against her inertia). Pitch input bends the suit before her body finishes turning. The extra lift follows the direction and strength of the input, so a flare can tighten an automatic pullout. As she dives toward vertical, the downward force tapers off. The bank she holds is the keys' plus the lean that balances any sideways push from a stream. Banked, all of her is also swung round the vertical (an arcade turn with momentum). Updrafts exert a force and give her a bend to lean into. Her pitch and heading follow her motion. Stepped at a fixed 120 Hz. Eight times a second, `aimLanding` solves the same motion ahead with the controls held as they are, to find where and when she will first meet a surface. That contact sets the landing hint, the speed warnings and the height the landing assistance works from. Over a moving surface it solves on every step.
- `src/aero.ts` holds the suit's constants and its lift, drag and dive-taper formulas. The game step and the trajectory equations both read them, so the two cannot drift apart.
- `src/flightPath.ts` writes free flight as differential equations in 23 values: position, velocity, the body's forward and up axes, its turning rate, and the eased angle of attack, pitch, lean, turn, tuck, brake, suit and recovery. `flightEquations(world, held)` gives their rates of change for a set of held controls, updrafts included. `FlightPath` pairs the equations with a solver. The game step converges on these equations as its step shrinks: `test/flightPath.test.ts` checks that eight times the step rate leaves a sixth of the gap or less.
- `src/ode.ts` is the solver, `Dopri5`: Dormand and Prince's fifth-order Runge–Kutta pair with a fourth-order error estimate (the method behind MATLAB's `ode45` and SciPy's `RK45`). It chooses its own step from a relative and an absolute tolerance, reuses the last stage of each step as the first of the next, interpolates anywhere inside a step with `at`, and finds the moment a condition changes sign with `crossing`. `solve` runs it to a fixed time. Four seconds of flight take about 17 steps and 0.05 ms.
- `src/landingGuide.ts` integrates quadratic drag to estimate travel under braking. For each heading it solves for the arrival time that minimizes the integral of squared vertical and lateral acceleration plus a time penalty. It also tries points near roof edges. It prefers a roof she can reach at an average sink of 13 m/s or less. If there is none, it takes any roof whose descent stays within her limits: 2 g pushing down at the start and 2.5 g of flare at the end. The brake stays fully open on these timed descents, as the arrival time assumes. `Flyer` simulates the finalists at 120 Hz until first contact, up to six seconds ahead. Each step sweeps the suit through loaded geometry. The landing needs safe impact speeds, space to stand and a clear path to a stop. Among verified routes it favors smoother turns, gentler flares and lower impact speeds. The marker uses the chosen route’s first contact point. The guide rechecks the path eight times a second and when roof props change. Moving surfaces keep their own surface-relative guidance.
- `src/character.ts` animates Fey. On foot and in the air she uses Kevin Iglesias's clips (`monet/public/animations/iglesias.glb`), retargeted onto her by monet's own `retarget.ts` and `rig.ts` with the same tweaks monet uses (straightened idle knees and wrists, calmer walk arms). Idle, walk, run and sprint blend by speed, sharing one phase advanced by the clips' measured strides, so the feet don't skate. The walk, run and sprint speeds on foot are set to the paces the clips were keyed at. For standing and walking jumps, vertical speed selects the pose in the jump clip. A long drop blends into the fall loop. Running jumps use a “run, jump, stop” take from the [CMU Graphics Lab Motion Capture Database](http://mocap.cs.cmu.edu), free to use. `scripts/bvh-to-glb.mjs` converts `127_21.bvh` to `../monet/public/animations/leap.glb` and mirrors it for the other foot. Fey drives the free knee up, opens her hands and extends into the split. Sprinting gives her more reach and forward lean. Speed at takeoff sets the blend between the two jumps. The air loop (`Jump_Loop` from Quaternius's Universal Animation Library, CC0, in `../monet/public/animations/air.glb`) adds small movements that fade as she reaches for the ground. On descent the distance to the surface guides the foot into contact. The lead knee absorbs her weight and the run resumes on that foot. If she opens the suit, the stride continues underneath as she tips forward and spreads her wings over 0.6 s. Set `soar.fey.preview = { clip: 'leapR', t: 0.3 }` in the console to inspect a frame of the capture. Wingsuit landings use the surface directly below her to time the fold, then follow the lowest point of her moving body through contact and recovery. Flying, she's posed by hand in the suit and blended in as it opens. Arms are out a little ahead of the shoulders with flat hands, legs apart with pointed toes, back arched and head up. Diving sweeps the arms into a delta, flaring pushes them forward and down and bends the knees, banking dips the inside arm and turns her head, tucking pulls everything in, the fabric buffets with speed, and updrafts lift the wings. Each limb follows its aim on a soft spring, so the forearms trail the upper arms and changes overshoot a little and settle. She breathes, makes small corrections, scissors her legs slowly, and looks about (into turns, and down at the ground when it's near). Her hands work too: fingers together in a dive, spread in a flare, the inside hand cupped in a turn, the wrists rolling with the bank and the fingers fluttering at speed.
- `../monet/src/locomotion.ts` provides the on-foot physics for both games. `../monet/src/gait.ts` and `../monet/src/runningJump.ts` provide the shared gaits and jump poses.
- `src/slopeIdle.ts` gives Fey a separate standing animation on inclines. She staggers her feet and shifts her weight with her torso upright. Each foot samples the whale’s animated triangles or the city’s collision mesh. She keeps her hips low enough for both feet to reach the surface, and her knees bend as she breathes. Facing uphill she lifts her heels, and across a slope she can rest on the edge of a foot. See `test/slopeIdle.test.ts`.
- `src/slopeGait.ts` adjusts each stride to the terrain. Uphill, Fey shortens her stride, lifts her knees and drives her arms. Across a slope, her knees absorb the height difference and her shoulders lean slightly uphill. The feet follow the slope while her gaze stays steady.
- `src/footPlacement.ts` checks the surface under each heel and toe while Fey stands or moves. She lifts her feet onto reachable steps and shortens her stride against taller obstacles. A short look ahead and the weight on each foot guide her hips up and down steps. The chase camera shares that height change while the collision body keeps its usual clearance. See `test/footPlacement.test.ts`.
- `../monet/src/sneak.ts` defines the crouched idle, the 1.4 m sneak cycle and the 1.8 m stealth sprint on Fey’s rig. Her hands stay beside her knees with a small counter-swing as she sprints. She reaches farther with each step and folds each heel higher behind her. Both cycles keep the supporting toes planted as the heel rolls up. Her steps follow distance travelled, and she settles into a deeper crouch with whichever foot is forward when she stops.
- `src/shawl.ts` draws Fey’s wingsuit as one continuous shawl. A folded collar sits just below the horn toggle. The cloth runs across her chest, wraps over both arms and hangs to a point at mid-calf. Curves tied to her joints lift the hem over her trailing foot and gather the fabric at her neck when she reaches overhead. Capsules keep the folds clear of her limbs. In flight the same hem spreads out to her hands, the folds flatten and the wing bows in the air. Fine flax edging and sketched chevrons follow the hem.
- `src/capeCloth.ts` simulates the back of the shawl at 120 Hz. A 13-by-13 grid runs from the yoke to the hem, with the top and arm edges pinned. A light breeze ripples down the folds even when Fey stands still. The cloth can gather sideways as it swings, with gentle resistance to sharp creases. It tightens as she spreads the wings. `test/shawl.test.ts` checks the fit, stride clearance, wingspan, ripples, motion through turns, settling, frame rate independence and reset on respawn.
- `src/scene.ts` draws the updrafts, platform markers and optional ground. The block footprints guide city layout and never appear as building meshes. Twelve ribbons spiral around each updraft. Three run close to the centre (20–44% of the radius), three through the middle (44–68%) and six around the outside (68–100%). A tapering mask travels over two overlapping layers of paint. The broad wash drifts at 14% of the mask’s speed and the dry brush marks at 39%. Long bristle marks follow the spiral and taper behind the leading edge. Each ribbon turns toward the camera along its spiral, keeping just over half its width when seen edge-on. The paths share a loose pitch and stay at least 32% of the local radius apart in cross section. Neighbours travel at different speeds, with fainter wisps between the brightest ones. Peak opacity ranges from 30% to 90%. Each stroke varies in length, width and taper and fades completely before the next. The far side fades with distance to keep the crossing lines faint from outside. As the camera moves away, the ribbons connect every second, third or fifth sample at 400, 1,000 and 2,200 m from the updraft’s bounds. The levels share the same timing and winding. Flow tubes always use the full path.
- `src/fish.ts` indexes fixed routes by location. Crossing a grid boundary refreshes the nearby routes. Up to three spheres follow the curve of each school to check visibility. Only visible schools within 390 m of their nearest sphere’s edge need individual fish positions. Each uses one reusable instanced batch. From 95 to 135 m from that edge, the striped body dissolves into a simpler mesh. Nearby fish receive shadows individually. Distant fish share one shadow sample at the centre of their school, easing into and out of shade together. The game clock determines where each fish is on the loop, so a school can swim back into view without any background simulation. Larger groups spread out along all three axes while individual fish stay the same size. Narrow routes limit the sideways spread to clear buildings even when the fish part around Fey. `src/fishMesh.ts` builds the striped body and animates the fins and tail.
- The whale is a humpback generated with Meshy: a 272,540-triangle sculpt with no skeleton, arched and with its flippers hanging. The source FBX is not in the repository. `scripts/bake-whale.py` (Blender 5.3, run from `soar`: `blender -b --factory-startup --python scripts/bake-whale.py -- whale.fbx public/characters`) straightens it along its own centreline, thins it to 32,000 triangles, unwraps it as eight sheets (the back and belly, with the flippers and flukes on their own), bakes the old colours across, repaints them in flat dabs with the eyes left sharp, and weights every vertex to at most two of eleven joints. It writes `public/characters/whale.bin` (0.5 MB, quantised) and `whale.webp` (2,048 px). `src/whaleGeometry.ts` reads the mesh and the joint positions in model space. `src/whale.ts` converts them to local offsets. Each stroke travels from the chest down the spine to the flukes. The whale banks into the tighter turns, steers with its flippers and glides between groups of strokes. The pose depends only on time so landing probes can sample it ahead of the player. `whalePaint` in `src/animalPaint.ts` (and `src/gpu/materials.wgsl`) sweeps washes and brush marks over the sheet in rest space, so they follow the skin as it bends. Within 260 m a hand-painted coat fades in: broad strokes along the body and shorter dabs across them feather the sheet's edges and leave their own paint, since a texel of the sheet is a foot wide underfoot. `src/skinFloor.ts` groups nearby triangles to narrow each landing probe, poses the skin at the predicted moment of contact and follows the planted foot as the whale moves. `src/skinCollider.ts` gives the whale a kinematic body in Rapier. Its collision mesh follows the same animation, keeping full detail near Fey and using a coarser grid farther away.
- `src/effects.ts` draws smoke and glowing particles in two batches. Each puff samples a rotated patch of a shared noise texture, baked once at startup. The renderer updates only the active part of each particle buffer. During loading, the game renders empty batches to prepare the shaders and buffers for the first burst. The [combat test](http://localhost:5181/test/combat.html) checks that the first laser, missile, glow and smoke draw without compiling new programs.
- `src/ragdoll.ts`: the crash ragdoll, no renderer, built the usual way on a physics engine ([Rapier](https://rapier.rs), `@dimforge/rapier3d-compat`): a rigid body for each part of her (pelvis, chest, head, upper arms, forearms, thighs, shins, feet), capsules for their shapes, hinges with a range at her knees, elbows and ankles, and ball-and-socket joints limited about each axis at her hips, shoulders, waist and neck. Her parts are solid to each other except across a joint. She's limp throughout: no tuck, no bracing, her joints only damped (motors in them) and, once she's down, her knees and elbows eased nearly straight so she ends sprawled. The character turns each bone by how its part has turned since the crash, so every bone has its full turn, twist included. `test/joints.test.ts` crashes her forty ways and checks every joint against its range at every step.
- `test/` contains the Vitest suite (`npm test -- test/`). For the WebGL cloud regression, run `npm run dev` and open [cloud edges](http://localhost:5181/test/cloud-edges.html). It slides a dark wall across a cloud in eighth-pixel steps at several render scales. It checks for flashes, sudden jumps and disappearing subpixel posts, including when a second building is hidden behind the cloud. It also changes the draw distance and checks for a wall showing through a window 2 cm in front of it at 2 km range.
- **Getting up after a crash.** `getUpFor` in `src/flight.ts` reads the shoulders, hips and legs before releasing the ragdoll. It chooses the move and facing together. The last ragdoll pose supplies the first frame. `Character.sweepLimbs` guides her arms and legs along the floor as she pushes up. All seven moves share the `LANDING_TIME.getup` clock. `src/getup.ts` builds the clips on Fey's rig at load time. The hand and foot positions are keyed in centimetres and the elbows and knees follow by two-bone inverse kinematics. Each hand has its own timing for the palm turning, the wrist lifting and the fingers gathering. The forearm rolls with the palm. When she gets up from her side, the upper hand releases first and the lower palm supports her until her foot lands. Preview them with `soar.fey.preview = { clip: 'standUpLeft', t: 0.42 }` (seconds), substituting `standUp`, `standUpFront`, `standUpRight`, `standUpSeated`, `standUpFolded` or `standUpKneeling`. Set `soar.fey.preview = null` to resume. See `test/landing.test.ts`.
- The unused `LayToIdle` clip in `public/animations/ual2.glb` comes from Quaternius's [Universal Animation Library 2](https://quaternius.com/packs/universalanimationlibrary2.html) (CC0).
- **Rooftop outposts.** With the local server running, visit the [signal station with one robot](http://localhost:5181/?at=1063.56,668.03,-3193.84,114,n&cam=114,29,4), [freight depot with two](http://localhost:5181/?at=2727.82,1019.77,2830.88,249,n&cam=249,32,4), [power plant with three](http://localhost:5181/?at=-2715.31,904.21,-2669.61,20,n&cam=20,32,4) or [barracks with four](http://localhost:5181/?at=-234.31,579.53,-1326.44,24,n&cam=24,35,4). These views start in noclip. Each building keeps its plan, rotation and reflection across visits. `src/outpost.ts` sets the positions in metres from the patrol centre. Roof area limits staffing to one robot per 700 m², with a minimum of one. Signal stations take up to two robots, power plants three and the other sites four.
- `src/rooftops.ts` places the case beside the supply pallets. Large roofs have a clear entrance between paired lights, side exits and a central yard. The barracks share a forecourt, freight doors face a loading aisle, and the power plant groups its intakes, tanks and generators in rows. Each bay turns as a unit so adjacent equipment stays together. On narrow or broken roofs, the main building takes priority and the dish can stand on its own. The game checks each footprint against the slab and drops isolated fence panels.
- `src/outpostColliders.ts` fits boxes, cylinders and convex hulls to the equipment. Fey can step down from a crate onto the drums, walk on the sloping shelter roof and pass under the watchtower cabin. The closed case supports her until the lid opens. The dish's fixed supports are solid and the rotating reflector moves freely.
- `src/outpostMesh.ts` builds the shelters, watchtower, freight modules, generators, antennae, turbines, tanks, pipes, floodlights, barriers, supply pallets and fences at two levels of detail. `src/outpostFinish.ts` blends wet brush strokes and watercolour dabs across the equipment, with dry highlights along the seams and streaks of rust down the sides. The strokes stay fixed to each piece, including the rotating dish. **Picture → Brushwork** adjusts their strength. The city loads the top storey of occupied buildings in spare frames out to 1,450 m. `src/roofProps.ts` draws instances with the same dissolve as the buildings. Equipment fades into view from 1,250 m to 700 m and blends to full detail from 140 m to 90 m.
- `public/city/rooftops.glb` uses Mint’s CC0 [cargo crate](https://mint.gg/free-3d-models/sci-fi-cargo-crate), [antenna dish](https://mint.gg/free-3d-models/sci-fi-antenna-dish), [tech pillar](https://mint.gg/free-3d-models/sci-fi-tech-pillar), [power generator](https://mint.gg/free-3d-models/sci-fi-power-generator) and [repair toolbox](https://mint.gg/free-3d-models/sci-fi-repair-toolbox). The outposts draw the dish and toolbox from that pack. To rebuild, save the GLBs with the page slugs as filenames, for example `sci-fi-antenna-dish.glb`. Install the offline dependencies listed in `scripts/bake-city.mjs`, then run `node scripts/bake-rooftops.mjs path/to/models` from `soar`. The script separates the turntable and hinged lid, builds the bundle of Metal Scraps and packs both detail levels with shared textures.
- `src/npcs.ts` puts crews of up to four gunners on about 150 rooftops, away from the starting lookout, the spire and landing platforms. They patrol together, following the first crew member still on its feet, which wanders a few metres at a time; the rest keep near their places by it, each going when it's done standing, at its own pace, and looking off one way or another while it stands (`patrol`, `glance`). How soon each takes in news and how briskly it walks come from `temper`, fixed per post. Each also walks in its own way (`walkOf` in `src/gunnerMotion.ts`, fixed per post): its stride and so how quick its steps come, how much it bobs, sways and swaggers, how wide it walks and how far its toes turn out, how bent its knees are, how far it stoops, how it carries its head and where it carries its gun, from low and muzzle-down to high and level. None of that changes how it stands still, so the far-off stand-ins still match. Each robot can spot her up to 280 m away, only in front of it: `noticeRate` sets how fast its suspicion builds from her distance, how far she is off its facing (`SIGHT`) and whether she's crouched (`CROUCHED`). Mechs and spider tanks use it too. Robots share confirmed sightings within their crew and move towards a visible flyer between attacks. They follow her last known horizontal bearing across the roof, spreading out along the edge and stepping around cargo. Once they lose her, they check a short way along her last visible course, scan there, and keep moving on to look from other places (`search`, `lookNext`) for `SEARCH_TIME`, 30 s, before returning to patrol: `LOOK_ROUND` seconds at each, a crew on its roof shifting along the edge as one line and those on the grid going `SEARCH_STRIDE` further along her course each time, to alternate sides. Every fourth gunner carries a heavy weapon, a launcher and a grenadier's shells by turns. A launcher's missile tracks her for six seconds after launch, then the warning arrow fades. The missile keeps its speed and continues any turn it was making when it lost track of her. It can still hit her or the scenery before it expires at 18 seconds. Once a gunner recognises her, it can start aiming. The [detection ring test](http://localhost:5181/test/detection.html) checks the size, brightness and colour of both kinds of arc before and after recognition. A rifle takes 0.9 s to aim and fires a burst of four bolts. Bolts fly at 168 m/s and aren't perfectly aimed, the less so the further off she is (the scatter widens with range, and from far off they misjudge her speed, so the lead is out), and turning while they're on their way makes them miss. She has some health (the bar in the HUD): a bolt that finds her takes a sixth of it and shoves her, it comes back by itself after 2.5 s left alone, and the bolt that takes the last of it knocks her down, in the air ("Shot down") or on her feet ("Shot"); she comes round as from any crash, whole again. They shoot at her wherever she is, but not while she's down or getting up. They're solid: on foot she's stopped by one, and flying into one knocks her down. Built to scale: gunners are kept in a grid and only nearby crews and active jetpack soldiers are stepped (10,000 of them cost the same as a handful), and sight lines and bolts are tested against only the blocks in the grid cells they pass over. Soldiers and their overhead lights disappear beyond 320 m. `src/gunnerBody.ts` animates up to eight nearby soldiers. The model in `public/characters/gunner.glb` is an armoured trooper generated with Meshy, cleaned up and fitted to the joints of the [Quaternius Universal Animation Library](https://quaternius.com/packs/universalanimationlibrary.html) skeleton (CC0); see **Enemy models** below. `src/npcsView.ts` draws the lights and projectiles. Soldiers waiting for a rig use the two idle poses in `public/characters/gunner-far.glb`, each about 1,250 triangles and standing exactly as the animated one does at rest. They share one instanced draw per prop and the same charcoal shader. A simple figure stands in while the small model loads. All three use the same standing height of 2.26 m, 33% taller than Fey (1.70 m). The heights in `src/figureSize.ts` also set the collision bounds, marker height and scale of the dropped props.
- **Where the robots can go.** `src/nav.ts` samples the world into a navigation grid, in the manner of Recast's heightfield and the Source engine's sampled nav areas. A cell is a place a robot can stand, every 0.5 m. Columns are sampled downward for every walkable surface, so floors stack: a roof, the shelter on it and the tower over that are separate layers. A cell is kept only if the slope is walkable, there is headroom, the floor is within a step (0.7 m) in all four neighbouring columns, and the robot's body fits there as a flat-based drum. That keeps robots off rims, rails and beams, and a body's width away from walls. Cells are stored in 16 m tiles in 16 m slabs (a floor belongs to the slab its height falls in to the millimetre, since the physics reports a floor right on a seam a hair to either side) and built only where a robot asks, a few rows of columns per step, so a city of roofs costs nothing until someone needs one. Collision that changes, such as a storey streaming in or cargo arriving, reports its bounds and the tiles it touches are sampled again. Neighbouring cells within a step of each other are joined, which is how stairs and ramps work with no special case. Where walking stops, the grid looks for a leap in that direction: up to 2.6 m up, 5.5 m across, or 12 m down landing up to 9 m out. Each is a ballistic arc swept with the body, found once and remembered. A climb goes up the face before it goes across. A search is A* over walks and leaps, run a few hundred cells per step and shared between robots, and its route is pulled straight wherever the grid says a straight line is walkable. A route can be partial: as near as it could get. `NavAgent` holds the body size and what it can do, so each kind of walker has its own grid. `src/navDebug.ts` draws it.
- **How the robots decide.** Each step a robot takes the first of these that applies: held for a takedown, mid-swing, closing with her, hunting a report on foot, moving to the roof edge nearest a report, turning to a glimpse, fighting what it sees, searching where it lost her, going home, guarding where it landed, and otherwise its patrol. `Gunner.mind` names the one in force. The crew's last known position of her is its shared memory. A confirmed sighting also goes on the radio (`RADIO_RANGE`, `RADIO_DELAY`), where every other crew in earshot and every mech picks it up as a place to go, without it counting as their own recognition. Hunting needs her on foot within `HUNT_RANGE` (140 m) and a complete route, and is given `HUNT_TIME` (90 s) to get there. A jetpack soldier takes off for a flyer its crew has in sight, or for her on foot beyond `SORTIE` metres or `CLIMB` above or below it (a radio call is enough for that), from wherever it stands. Once she is down and it has hung within `LAND_WITHIN` of her for `HOVER` seconds, `landing` picks a grid cell `LAND_OFF` from her with a clear descent and a view of her, and the pack's `settle` phase (`src/jetpack.ts`) sets it down there, ready to fly again after `JET_HOP`. Out of sight it keeps on for `PILOT_SEARCH` seconds, and a pilot with nobody to fight flies home from wherever it is, or walks if home is within `JET_HOME` on the same level. A robot that finds none stays to cover instead, and one that cannot get home afterwards is marked `stranded` and guards. `HUNTS` says which kinds go: the blade and the shotgun always, half the rifles, the others never.
- **What the robots carry.** `Kind` in `src/npcs.ts` is rifle, rocket, shotgun, marksman, grenadier or blade. `ROSTERS` fills full crews in turn and `HEAVIES` gives every fourth soldier a launcher or a grenadier's shells. The three that fire bolts share one path driven by the `FIREARMS` table: aim and reload times, burst, pellets, spread, bolt speed and life, cost and how often a shot is meant to hit. A bolt with its own cost adds to `struckCost`, so several pellets in one step all count. The grenadier solves the flat arc to where she will be and fuses the shell for that moment (`SHELL_*`). Every kind has a blow for arm's length, described by a `Melee` (`BLADE` for the blade's cut, `JAB` for a gun driven into her): it starts once she is on foot inside `start`, lands `hit` seconds in on whatever is still within `reach` in front of it, and is followed by `rest`. A soldier mid-blow fires nothing. Their fire is kept off their own side in three places. `clearLane` refuses a line that passes within `LANE` of another soldier, out to `CARRY` past the aim point: each bolt's own line is tested, scatter and meant miss included, and re-drawn a few times before the shot is held. `clearBlast` refuses a missile or a shell while the firer, a soldier or anything in `allies` (the mechs) is within `BLAST_CLEAR` of the blast's reach of where it would land, and a `crowded` heavy backs off at `BACK_OFF` until it isn't (not from arm's length, where it uses the weapon as a club). What gets through anyway is real: a round's step that passes through a soldier (`inTheWay`) hits it, and `splash` gives every blast its due, a kill inside `BLAST_LETHAL` of the radius and a `shock` beyond, with `blocked` deciding who was behind cover. `Gunners.friendly` counts both. A launcher fires level at her on foot when the line is clear, and lofted otherwise. `src/soldierProps.ts` builds the other four props on the rifle (the shotgun, the marksman's long rifle and the grenade launcher keep its receiver and grip and change what is in front of it), and `npcsView.ts` colours the lamps and draws the marksman's sighting laser from its `aim`, out of the rifle's own muzzle and along its own barrel: `GunnerBodies.update` reports where each animated marksman's muzzle is, which way the barrel points and how far the rifle is up, the line is drawn that way for as far as she is (none while the rifle is still coming up), and it ends on her because the soldier lays the rifle on her (`src/gunnerMotion.ts`). A far figure draws it from where its drawn gun ends to her. The laser, its shot and the points of light at their ends are one instanced ribbon that faces the camera, a constant few pixels wide along its length. Both renderers draw it from the same instances: the `sights` material in `src/npcsView.ts` for WebGL and `sightVertex` and `sightColour` in `src/gpu/mesh.wgsl` for WebGPU. Change the two together. A firearm marked `fresh` (the marksman's) starts every shot's charge from nothing. One marked `beam` fires a shot that is drawn whole, as a line from the muzzle to as far as it has got (`Gunners.beams`), and hangs for `BEAM_FADE` after it lands. `gunnerMotion.ts` gives the marksman its sighted pose (`SIGHT_GRIP` and the constants beside it). The same file holds how a soldier stands and steps, as a block of named lengths for this body (`HIPS`, `STANCE`, `STAGGER`, `WALK_STRIDE`, `RUN_STRIDE`, `BOUNCE` and the rest): legs 1.05 m from hip to ankle that stand nearly straight, a 0.7 m walking step, and a run that leans in and lands each boot under the body.
- **The mech.** `src/mech.ts` is the walker. `PARTS` are armL, armR and head, each with its own health in `PART_HP` and its own box in `BOXES`. `damage` refuses the head while `armoured` is true, which is while either arm works. `trace` finds the part an arrow meets and `strike` the part a blow reaches. Each arm's box has a `pivot` at the elbow, so the box, the four tubes' mouths (`muzzle`) and what an arrow can hit all tip with the launcher. `LAUNCHER` is the lock, the burst of four, the gap between missiles, the reload, the pause before the other arm's turn and the range inside which it won't fire. `WARHEAD` is what makes its missiles slow and heavy: a `Warhead` on a `Missile` (`src/npcs.ts`) replaces a soldier's launch speed, pace, turning circle, tracking time, cost and blast, and `fireMissile` takes one, with the direction of the tube it leaves. `TURN` and `AIM_TURN` are how fast the feet and the hull come about and `TWIST` is how far the hull leads the feet. The feet turn only while it stands, so walking and turning never add up. While it can fire it stands off at 14 m; with both arms gone it closes to stomp. It holds a burst while `friendNear` finds a soldier where the missiles would land, `shaken` takes a point off the part nearest any blast that goes off against it, and it gives her up after `REMEMBER` seconds unseen. It walks a grid of its own from `nav.ts` sampled for its size (`WALKER`: 1.5 m radius, 4.75 m tall, no leaps), so it goes round what soldiers walk under and never leaves its roof. Its missiles are added to the soldiers' own list, so they fly, hit and draw the same way. `src/mechView.ts` poses the model's rigid pieces by name. A leg is a thigh forward and down to a knee in front, a short link level back to a second knee, and a shin down from that. As modelled the link is level and the legs are folded so far that the drum at the hip sits in the one at the knee, so it stands `RISE` (0.25 m, `src/mech.ts`, which lifts its boxes and muzzles with it) taller than it was modelled, on legs opened out: the link tips down toward the back knee by `TILT`, which carries that knee and the shin's top down and back, clear of the thigh. The link's tilt is fixed, so the ankle is still solved as two lengths, from a hip moved by the link. It sinks `CROUCH` into a stride or a stomp, and the wreck folds back down to the model's own crouch. Each foot is planted for six tenths of a stride and swung through for the rest. Turning on the spot it walks itself round in long steps, not a shuffle: a planted foot stays where it was set down while the mech comes about over it (the leg splays and the foot turns under the shin), and once the mech is 21° round past it (`TURN_SLACK`) it is picked up, swung round over 0.85 s and set down as far again ahead of the turn, one foot at a time, the hips dipping and rolling off the one in the air. Once it has stood still a moment the feet are squared up under it. The launchers tip to what the hull watches and kick as each missile leaves. A stomp, a stagger and the wreck's slump are poses of the same pieces.
- **The spider tank.** `src/spider.ts` is the tank and has no three.js in it. It has no navigation grid: it stands on whatever its rays find. `centre` is the middle of its hips, `RIDE` (1.13 m) off the face under it, `up` is that face's normal and `fwd` the way it is headed along the face, so a floor, a wall and a ceiling are all the same to it. `Probe` is the one question it asks of the world (what is solid along this ray): the city's own colliders in the game, and `blockProbe`'s plain boxes in the tests. `ahead` feels for what is in front: a wall to turn up, the floor ending, or no way on. Two faces meet in a fold, and a `Crossing` carries its hips from one to the other on an arc while its body turns with them (`pose`). Over an edge the arc begins as the first of its front hips reaches the edge (`swing`; `TURN_OVER` is its radius for a square edge met squarely), so the front hips are never out past the edge with the body still square to the face it is leaving, and the rear hips are never left out behind. It looks for the edge far enough ahead (`BROWS`) to begin tipping `LEAD` before that. Into a corner the arc is a fillet of radius `TURN_IN`, wide enough for the muzzle to clear the wall as the nose comes up. `lands` refuses a crossing with nothing to stand on at the end of it, no room there for the hull, or no open air over it (`shut`: 25 m clear along its own upright or straight up, which is what keeps it out of ruins). `worth` refuses one that only takes it further from a shot. Its way closed, it feels all round for an open one (`wayRound`, `clearWay`) and takes that, and penned in it stands a while. Its feet are places in the world. They step as two tripods (`TRIPODS`), one at a time, each foot set down where it will belong halfway through its time on the ground in the pose the tank will be in by then (`future`, `foothold`). A foothold is the nearest solid thing to where the foot would rest that the leg can reach by its length (`LEG_REACH`) and by the swing of its hip (`LEG_SWING`), both as the foot lands and as it is next picked up, found with one ray from the hip and, failing that, thirteen more fanned round the place (`FEEL`). That is all there is to its feet finding the next face at a fold. A leg near the end of what it can do (`strain`) is picked up out of turn, and the hips slow for one that is still planted, so the hips never outrun the feet. A foot that finds nothing to stand on (over a window, say) is held up under the hull and tries again each stride. With nothing under its hips and fewer than three feet holding, the tank falls (`tumble`) to whatever is below, and is eased onto its feet there: a wreck on a wall goes the same way and stays down. `Spiders.footfalls`, `shots`, `stabs`, `hits` and `crashes` are what happened this step, for `src/main.ts` to turn into sound, dust and banners. Its shells are added to the grenadiers' own list (`Gunners.fireShell`), so they fly, burst and draw the same way. `src/spiderView.ts` poses the model. A hip turns about the hull's upright, the femur and tibia are solved as two lengths in the leg's own plane with the knee uppermost, and the claw is turned to lie on the face it stands on. The hull is sprung: it rides on where its feet are (lifting, pitching and rolling with them), sways off the tripod in the air, kicks back as the cannon fires, rears into a stab, and sinks onto its belly as a wreck. `SpiderHealth` draws the two bars. `test/spider.test.ts` walks it over every kind of fold, checks its muzzle and hull never touch a wall and its hips never leave the face, and checks it as an enemy.
- **Enemy models.** The soldier, its rifle, the mech and the spider tank were generated with Meshy and come as dense, fused sculpts: 1.2 million triangles for the soldier, 2.2 million for the mech, 1.45 million for the spider tank, none with a skeleton. The source FBX files are not in the repository; the scripts below rebuild the game's files from them (Blender 5.3, run from `soar`). `scripts/retopo.py` rebuilds a sculpt as even quads that follow its edges (QuadriFlow), closes the pinholes, pulls the new surface back onto the old, unwraps it and bakes the old colours onto it: 8,600 quads for the soldier, 16,300 for the mech. `scripts/rig-soldier.py` stands the soldier on the Quaternius skeleton's 65 joints, moved to where this body bends, binds it with automatic weights and cleans them (below the armpit nothing off an arm follows an arm bone; from the collar up the weights are set by hand, because automatic ones hang the collar and the base of the neck off the two collar bones and share the helmet's rim between head and neck: the collar bones get nothing on the centre line, the collar passes from the chest to the neck bone, the seal under the helmet from the neck to the head, and the helmet is all the head's), and writes `public/characters/gunner.glb` (1.4 MB). `scripts/bake-rifle.py` thins the rifle from 3,950 triangles in 39 loose shells to 1,860 in six flat tones stored at the vertices, and `scripts/bake-props.py` fits it to the right hand beside Quaternius’s [Rocket Launcher](https://poly.pizza/m/GCqUvqleqN) (CC0) in `public/characters/gunner-props.glb`: each prop is a single mesh, the node transform fits the hand, and the mesh stays centred for the drop simulation. `scripts/dump-far-pose.mjs` reads the idle pose of a rifleman and a launcher soldier out of the running game, and `scripts/bake-far.py` thins each to a far figure with its colours at the vertices (`public/characters/gunner-far.glb`). `scripts/bake-mech.py` stands the mech 4.5 m tall, cuts it with planes into fifteen rigid pieces (pelvis, hull, and for each side thigh, knee link, shin, foot, upper arm and launcher), closes each cut, drops the loose slivers the sculpt leaves floating round its joints (a shell under 0.4 m² and thinner than 16 cm), puts a drum or a ball in the joints, and adds the lamp in its head and a point at each launcher's mouth. Each piece has its origin at its joint. The result is `public/characters/mech.glb` (1.8 MB, 38,600 triangles). `scripts/bake-spider.py` (`blender -b --factory-startup --python scripts/bake-spider.py -- path/to/iron-legion.fbx public/characters/spider.glb`) stands the spider tank 3.1 m tall and takes it apart at its joints before thinning anything: the hull, the turret, the gun's mantlet, and one leg as a femur, a tibia and a foot. The sculpt's six legs are the same leg to within a few centimetres, so one is cut and the file hangs the same three meshes on all six hips. Each piece is closed over where it was cut and thinned on its own into the flat panels and straight edges it is made of, with a budget of its own, so it reads as rigid plate with crisp edges and not as a melted sculpt. The barrel is turned on a lathe from the sculpt's own radii, each leg joint gets a clean ball, and the whole of it is painted onto one 1024 px sheet. The sculpt's own colour is all but black with a thin white line down every edge of every panel, which in the game drew a tank outlined in creases. The bake keeps only how light or dark each part of it is and paints the sheet afresh in a dark gunmetal, near the mech's own value, so it stands off the lavender of a wall in shade: light where a part is open, dark where it is shut in, in brush strokes of three sizes that run along each face. The strokes are laid in space, not on the sheet, so they cross its seams, but each stops at the edge of its plate (the faces that run on within 12° of each other), and each plate is a little lighter or darker than the next, so the tank reads as built of armour plates and not cast in one lump. A plate's standing edge is painted lighter, broken where the brush skipped, and the inside of a crease darker; both are measured on the pieces as built (a bevelled normal against the flat one, and occlusion within a few centimetres), as the sculpt's own surface is rough with a fine noise that mottles anything baked from it. Each piece has a tone of its own and the barrel carries one band of ochre. Set `SPIDER_DEBUG` to a path to keep the maps the paint is made from (`.npz`). Every piece has no open edge and no edge shared by three faces. The result is `public/characters/spider.glb` (270 KB): 3,406 triangles stored and 6,576 drawn, the leg's 634 being drawn six times. The soldier's own colours are drawn as they are (`SOLDIER_PAINT` in `src/charcoal.ts`); the mech is black, so `mechView.ts` brightens it (`MECH_PAINT`) to read against a roof.
- **Cloud placement.** The game starts with the original layout from `cloudsOver`. On request, `src/cloudLayout.ts` grows each candidate from its own seed to check the folds against nearby roofs. The low sea covers the foot of each building. Steeper banks rise beside towers, with just the outer folds brushing the walls. The generator checks neighbouring walls and roof approaches and leaves room for updrafts. A worker prepares the draw data, fog, shadows and distant sea together. The current sky stays visible until the preview is ready.
- **Clouds to the horizon.** Below the city, low rolls stretch along the wind between winding ridges. Some of the higher banks split into twin peaks. At load time, `bakeSea` in `src/puffs.ts` projects the low banks onto a repeating height map. The cloud shader in `src/cloudvol.ts` follows each downward view ray into that map and shades the slopes with the current sun and cloud colours. The average height of each neighbourhood keeps the valleys cool out to the horizon. The 3D banks blend into this layer near the edge of the city and at the draw distance. Only the local clouds affect fog and shadows.
- **Distant skyline.** Beyond the playable city, `src/skyline.ts` draws clusters of towers among larger cloud banks. Each tower copies a complete stack from `City` at its original scale. A box per storey uses the model’s wall and floor data to show broken edges and recesses. The two batches share a depth buffer so the banks can hide the towers, and the cloud shader applies the current light and haze. These towers have no collisions and sink into the clouds before you reach them.
- **No ground, and the sky.** The tower and the rocks stand up out of a sea of cloud. Falling below `BOTTOM` in `world.ts` puts her back where she last started ("Lost in the clouds"). A hand-built `World` without `bottom` still has ground at y = 0, which is what most of the tests use. The picture is takram's [three-geospatial](https://github.com/takram-design-engineering/three-geospatial) (`src/takram.ts`), through pmndrs' postprocessing. The sky, the sun's colour, the sky's light and the aerial perspective are `@takram/three-atmosphere`: Eric Bruneton's precomputed atmospheric scattering (its tables are in `public/takram`). soar's world is set down on the equator 200 m up (x north, y up, z east), and lit as takram's "light-source lighting": three's own materials and shadow maps, under a sun whose colour is worked out through the air to the camera and a light probe of the sky's irradiance as spherical harmonics. The clouds are soar's own (`src/cloudvol.ts`), set into takram's picture, laid over it after the aerial perspective, upsampled against the depth so building edges stay sharp, seen through a haze that also swallows the far city at the draw distance. The cloud layout comes from `cloudsOver` in `src/world.ts`. Each updraft has a cloud just above its top. Tall cumulus rise between lower banks, and thin clouds stretch along the wind high above them. Below the city, interlocking banks follow winding ridges over a continuous bed. In `src/puffs.ts` each visible cloud has shoulders stepping up to an off-centre crown. On floating clouds, small folds curl under the rim and larger billows hang at different heights across the middle. The same rounded shapes carry fog and cast shadows. Smaller folds grow inside the larger volumes so they stay attached as they come into view. The renderer draws these overlapping ellipsoids as instanced meshes with slightly irregular outlines, following the approach in Coding Pixel’s [3D Procedural Ghibli Style Cloud Making](https://www.youtube.com/watch?v=ePMyIYbls5w). The cloud sea and the isolated clouds share one lighting shader. It reads the slope of the combined puffs, samples toward the sun at six distances, and estimates sky exposure from the surrounding cloud volume. This keeps the hollows cool and the crests bright even from directly overhead. Reflected light picks out the thin edges of the underside. Sunlit crests take a narrow ivory highlight. World-space brush marks break up the edges of the light and the highlights while leaving broad areas of colour quiet. They're drawn into a target of their own with a depth buffer and four samples a pixel (`BALL_VERT`, `BALL_FRAG`, `placeBalls` in `cloudvol.ts`), so they hide each other by depth and nothing changes places as the camera moves; each frame the clouds in sight are listed nearest first, each one's balls into one of five levels of detail by their size on the screen, fading out below 2.5 pixels in radius. A ball grows from nothing at a few pixels and its roughness comes in as it grows, so none appears or changes all at once; in shadow each billow's still modelled (its top lighter, its underside and creases deeper); the buildings' shadows fade out toward the edge of the sun's shadow map (in every lit material too: `soarShadowEdge`, `takram.ts`). The speed streaks and the gunners' bolts (a white-hot core in a red glow, `npcsView.ts`) are drawn after the clouds with the wisps, or the clouds would be laid over them. Their colours are the Ghibli Cloud blend's own palette (its four-stop ramp, its blue and its white, measured off Blender's render) by day, the hour's painted keys otherwise. (There used to be other cloud styles: the blend's own cards, the puffs as raymarched volumes, and realistic billowy volumes. They're gone: the balls are the look.) Each look has its own sky, and the distant towers fade into its colours. In a cloud, its fog (the cards are gone that close). The clouds' shadows on the world are read from the puffs' field all the way up the sun's way (8 km, in growing steps, each from the field's mips at about its own length, so no cloud's missed between samples and far clouds' shadows are soft). The updrafts' wisps are drawn after the clouds, among them (`SeeThroughPass`, `takram.ts`: hidden behind the world by its depth, behind a cloud by how much of it is there), not with the world, where every cloud covered them. After sunset the painted sky's glow lights the world (takram's twilight alone leaves it black), and the exposure takes a change of look at once rather than adapting to it. The renderer bakes the overlapping volumes into a shared 3D distance field at load time. It smooths the joins between them and supplies the cloud normals, the fog during flight and the shadows on the world. Their colours are matched to the blend's own render: by day its colours measured off it (the cloud's shade, its pale middle and its cream, its underside; the shade turned a little toward the painting's blue-grey), put on the volumes by how each part faces the sun (the normal from the cloud's overall shape, with its billows on top), a lighter rim where a shaded billow turns away, with soft cut edges. Lower suns have painted keys of their own (`src/paintsky.ts`): warm cream over cool blue-grey at golden hour, peach and rose over lavender at sunset, then rose and violet, blue-violet in the dusk. The painted sky (`src/paintsky.ts`) blends separate gradients toward and away from the sun. The gradient fades into takram's sky after dark. Every colour is solved back through AgX each frame (at the exposure less its compensation, so a storm's still darker and a mist lighter) so the screen shows the painted colours whatever the exposure. Their shadows fall on the world: the cloud toward the sun summed for each pixel, the sun's share of the light taken off by it. Below the horizon, the mirrored sky supplies the haze behind the cloud sea. The sky light is takram's times 2.2 (Bruneton's sky irradiance alone leaves sunlit shade near black; it's kept the sky's blue, so shade reads open and cool against the warm sun). Cloud cover leaves enough directional light for her silhouette to stay visible on the roof. Then bloom (the sun's, mostly), AgX with its Punchy look (power 1.35, saturation 1.4: its base is deliberately flat), and 4x MSAA with SMAA on the world (its rebar and window grids are finer than a pixel); the exposure is metered off the light where the camera is. The sky light takes the sea of cloud's bounce from below (albedo 0.6). Screen-space ambient occlusion uses a dozen depth samples to shade the sky light's share. Nearby concrete also uses the wall wash described below. Soar uses its own contact shading, as N8AO's and postprocessing's SSAO draw the city again for its normals, which costs most of a frame here. The buildings' concrete has only colour maps, so each gets a relief (a normal map from its brightness's slope) to catch a raking light. What's see-through (the updrafts' wisps) is drawn with the world over a frame cleared to nothing, and kept over the sky. The world uses 4× MSAA. Edge pixels retain their own colour and fractional coverage through the aerial perspective. If the resolved depth falls on sky, `src/cloudDepth.ts` recovers the missing surface depth from neighbours. The clouds, their strokes and their outlines stay continuous behind buildings. Before the world resolves its four samples, a depth-tested mask clears the ones behind opaque cloud. The full-resolution composite blends the remaining surface with the cloud and sky using the pixel’s coverage. Compressing highlights during that blend keeps a single bright sample from lighting up the whole pixel. The cloud texture stores distance, intersection softness and shading weighted by coverage, so a thin rim keeps its depth when upsampled. A light final SMAA blend keeps the already antialiased silhouettes stable. Far things go into the sky: the world's haze (the Haze option) is toward the sky's own colour along each ray, in takram's pass, and from 55% of the draw distance to 90% the world is lost in that sky outright, so new storeys (which come in at 92% of it, by their nearest point) come out of the sky rather than popping in, and nothing out there leaves a silhouette; the local clouds fade over the same range and show through the world as it disappears. Not takram's: soar's own sun glare overlay (off by default), her moving shadow, and the colour grade (brightness, contrast, saturation and a soft-light tint, in the tone curve's pass, not as CSS filters on the canvas). The clouds' passes and the composite never pass a NaN on (it would stay in the history and the bloom would spread it over the whole picture). The wisps use instanced ribbons painted with the sky’s wash and a directional dry brush. The looks include the sky colours, the sun's height, the exposure, the clouds' density, billows, wisps and silver lining, the haze, and the grade.
- **Bloom** is off by default. Turning it on in Picture adds a small glow to bright highlights (intensity 0.05). The painted sky has its own halo around the sun, independent of bloom and the optional glare overlay.
- **Painted clouds** (`src/cloudvol.ts`). The renderer lights the smooth cloud forms first and stores
  the brush pattern separately. Coverage traces the silhouette against the sky. A sudden step
  in depth traces the rim of a puff in front of another cloud. Bristles follow these curves,
  carrying each puff's colour and haze across the rim. Light and shade can move across a smooth
  surface without drawing a contour. **Fold wash** pulls neighbouring colours into
  each other with short dabs anchored to the cloud. Their fine tips break up the
  transitions from light to half-tone and shade.
  **Bleed width** limits how far the wash reaches. **Billows** curls these edges up close. The fine curls fade
  with distance and at grazing angles. Each puff gains detail gradually as the camera approaches. New
  vertices start on the existing displaced edges. The renderer filters partial sample coverage together with
  cloud depth before drawing the silhouette. The surface starts to fade 112 m from the camera and disappears
  within 22 m. Mist builds across the same 112 m along rays that enter the cloud, using the same
  density field as the shadows. When a fading cloud reveals another bank, the renderer keeps their
  distances and coverage separate for haze and for anything visible between them.
  Building shadows blend the lit and shaded tones after the palette steps, so a whole fold
  cannot switch colours at once during a dive. The mist fades shadows from the moving eye
  in the light’s plane, even when the shadow map moves by a full grid step.
  A steady view reuses the cloud colour and depth until the camera, lighting, paint,
  resolution or building shadows change. The renderer measures camera rotation from the last cloud draw
  so it can ignore tiny vibrations under 1/32 of a pixel while still following a slow pan.
  The WebGL checks at `/test/cloud-edges.html` compare every preset and a wide brush against the
  same untextured fold. They also check motion, reuse, building contact and flight through overlapping
  clouds with a wall or a sharp change in haze between them.
- **Brushed shadows** (`src/brushstroke.ts`). A broad wash and a finer layer of crossed brush marks break up
  the boundary between the light, half-tone and cool shadow. The marks stay fixed in the cloud as the camera
  turns. **Brush width** and **Brush softness** control the painted transition.
- **Bounce light** lifts the shaded folds with sky colour. Reflected light catches the lower
  edges and wraps into the shade beside sunlit crests. **Cloud occlusion** keeps sheltered creases cool.
  Each look pairs lighter shadows with a reflected tint, from apricot in Golden hour to ice blue in
  Storm light. **Bounce strength** controls the lift and **Bounce colour** sets the tint. Use the
  **Bounce texture** slider under **Clouds** to blend in the pattern from **Brushed shadows**.
  At 0% the bounce follows the lower curves smoothly. At 100% it carries the full pattern along colour breaks.
- **Brush strokes** adds bristle marks along the same boundaries as the wash. Both passes use the original
  smooth colours to find those boundaries. Set the width to zero to leave just the washes. **Stroke softness**
  blends the ends of the strokes. **Silhouette line** and **Edge softness** control the
  outline. On high-density displays, WebGPU and WebGL draw the cloud banks at up to one pixel per CSS pixel
  by default. Enable **Quality → Resolution → Native cloud resolution** to use the full drawing buffer for
  clouds too. Adaptive resolution resizes the cloud buffers while keeping the geometry stable.
- **Moving shadows.** `src/actorShadows.ts` renders the characters from the sun each frame, independently of the cached building maps. Fey keeps a 1024 × 1024 tile. Three more tiles cover the soldiers, their props and fallen bodies at increasing distances. On the same surface, the deeper of the building and character shadows determines how much sunlight reaches the paint. Overlaps keep the same value. The material applies one watercolour wash to the combined edge before computing the shadow colour and reflections.
- **Step contact.** The close map records the sunlit faces of solid buildings. On a low step the upper tread blocks the light all the way to the foot of the riser. The wash follows the outer edge of the shadow and leaves solid shade intact.
- **Near shadows.** Two shadow maps for the one sun, as cascaded shadow maps have it (Microsoft's "Cascaded Shadow Maps"; Valient's stable cascades: each box moved in whole texels so edges don't crawl): the far one as it was (4096 over Shadow reach, about half a metre a texel at 1,000 m), and a near one close about the camera (`sunNear` in `src/main.ts`: 4096 over 144 m either way, about 7 cm a texel). Within 100 m of the camera the world's lit by the near sun, past 116 m by the far, between by a share of each (the split's in every lit material: `soarCascade` in `src/takram.ts`). Each map's made again only when its own box steps (the near one's every 36 m), the sun moves, or what casts changes.
- **Building depth.** The world uses logarithmic depth so distant windows, slabs and walls stay in the right order. The cloud mask writes the same depth. Postprocessing reads projection depth and see-through objects decode the depth texture in `src/cloudDepth.ts`. The shadow filter uses fixed taps.
- **[Contact shading](http://localhost:5181/test/ambient-occlusion.html).** Ambient occlusion rotates its 12 depth samples per pixel and keeps each rotation fixed across frames. Up close, the sampling radius approaches 10% of the image height to keep shading near the feet.
- **Legacy buildings** ([`?ruins=0`](http://localhost:5181/?ruins=0)). Where the world has a rock or its tower (a box, in `world.ts`) there's a building (`src/city.ts`): one of the nine in `public/city/buildings.glb`, fitted to the box's footprint, and where one isn't as tall as the box, one stood on another to the top, each storey of the stack picked afresh from the three buildings nearest the box's shape and turned to fit. The same colour wash continues across all the storeys. They're ruins, broken off unevenly at the top, so each sits on the one below where that one's outer walls still stand most of the way round (measured from the model when it loads), its broken top inside the one above. Each building is kept three times (nearly as modelled within 900 m, a third of that to 2,600 m, a tenth beyond; the Building detail option scales those), drawn as instances, one version dissolving into the next over a moment, and nothing past the draw distance drawn. **The buildings are what's solid** (`src/solid.ts`): each storey's walls are a triangle mesh in the physics engine (Rapier), and the flight, her feet, the gunners' feet and the ragdoll (which tumbles in that same physics world) ask it, in place of the boxes; so she can stand on a ruin's floors, fall down its shafts and fly through its holes. Only the storeys within 320 m of her are in the engine, put in one a frame as she comes and taken out behind her. She starts on the tower's building where there's most level floor, facing the nearest edge to run off. `scripts/bake-city.mjs` makes the file from the pack ("Post-Apocalyptic City Buildings", a Sketchfab download: the pack and the baked file aren't in the repository). The game requires the baked file. If it fails to load, the loading screen offers a retry. **Edges**: low-poly models have knife-sharp corners where real ones are rounded and catch the light, so as a stand-in for bevels each building's exposed edges (outside corners of at least 30°, and the open rims of its broken tops and holes) are found once as it loads, each with the way a bevel along it would face (halfway between its two faces), and drawn as pencil lines on the storeys near the camera. Each line takes the colour of the building's texture where it runs (as rich as the buildings are drawn) and is lit as the walls are (Lambert, by the sun, the sky's light and the shadows) but facing its bevel's way, so it's the colour a rounded corner there would be. The pencil is a drawn stroke, a texture laid along the edge (`public/edges/pencil.png`: four strokes, one to a row, white with the graphite in the alpha, made by `scripts/make_pencil_texture.py`; swap in a scan of a real one), in up to three passes that taper at the corners and lift off now and then. The wobble is in the world (metres off the edge, both ways square to it, keyed to the distance along it), so it shrinks with distance and stays put on the building as you move. The pencil pass in `src/takram.ts` tests the centre and visible width of each stroke against the world and clips the stroke against clouds. Where strokes cross, only the nearest pencil mark contributes colour. **Debug → Red debug lines** shows the sketchy pencil in bright red, without the wobble, exactly on the edges. The Edges section turns lines on or off and sets the line width, line opacity, wobble (m), sketchiness and the distance (300 m, fading out over its last third; never past where buildings are drawn in full).
- **Debug → Frame rate** shows frames per second, average and slowest frame times, and the pixel ratio.
- **Options** (`src/panel.ts`, `src/panel.css`). Collapse the panel with its arrow, drag its edge to resize it and open a section to adjust its controls. Display preferences persist between visits. The frame rate, position and animation readouts start hidden.
- **Sound** (`src/sound.ts` and `src/actionSounds.ts`). Sound starts on the first key or click. Press **M** to mute or unmute, or adjust **Sound → Volume**. The game saves your choices and goes quiet when paused.
  - **Ambient sound** defaults to **Auto**. As **Rainfall** increases, stereo rain rises over the wind. Choose **Wind** or **Rain** to keep that background across looks. **Off** silences the background while keeping flight sounds and effects. The rain loop combines a distant wash with scattered drops hitting leaves and concrete.
  - Wind over the city grows brighter with altitude. Speed adds the rush of a glide, then a stereo roar above 35 m/s that builds up to 150 m/s (540 km/h). It follows her speed through a pullout. The brake briefly catches more air, and both layers fade on touchdown. The two wind recordings from OpenGameArt and their synthesized stand-ins are matched by average power.
  - Footsteps play when a heel or toe reaches the ground. Running makes the steps stronger and crouching softens them. A jump makes a single low whoosh at takeoff. Walking off an edge is quiet. Rolls follow the palms, shoulder, hips and first boot back on the roof. Climbing and mounting use their own contact poses.
  - The [HL2SFX](https://hl2sfx.com/) recordings in `public/audio` supply steps, impacts, swings, shots and near misses. Melee swings follow the final part of each strike, including a lunge with a longer approach. Robot armour gives a short metallic knock on contact. A visible near miss within 8 m sweeps across the stereo field and drops in pitch. Distant sounds lose volume and high frequencies. During a tumble, the two hardest impacts each frame play as knocks or slams.
  - When a laser strikes a surface, a white flash surrounded by red throws sparks away from the surface and leaves a wisp of smoke. A short electric snap comes from the direction of the hit and fades with distance. When several bolts hit in the same step, each flashes and the nearest one supplies the sound.
  - The game synthesizes the high-speed wind and fills in any missing recordings. A soft limiter controls peaks when effects overlap. See [audio credits](public/audio/CREDITS.md) for sources and the project's restriction on public use of the Valve clips.
- **Climbing.** `src/wallClimb.ts` probes the collision geometry at the torso and around each limb. The surface normal defines the movement axes. Intersecting adjacent faces gives the pivot for a corner. `src/ledge.ts` checks support across the landing plane and `src/wallPose.ts` solves arm and leg positions from the holds. The movement design draws on [Unity’s climbing controller](https://github.com/Unity-Technologies/CharacterControllerSamples/blob/master/_Documentation/Samples/PlatformerSample/CharacterStates/climbing.md) and [Catlike Coding’s wall movement tutorial](https://catlikecoding.com/unity/tutorials/movement/climbing/). [UpRoom Games’ procedural climbing article](https://www.uproomgames.com/dev-log/procedural-climbing) describes coordinating the body and limb targets.
- **Footing.** Fey can run 12 cm past a block edge to cross a seam between roofs and step down drops of up to 60 cm. When rooftop props leave a gap too tight for her 70 cm wide collision capsule, she lands on the highest rim under her feet and can walk across. Wider passages and open edges still let her drop through.
- **Melee and paid animation packs.** The seven ground strikes and their contact times are in `ATTACKS` in `flight.ts`. The jumping spin kick and ground punches are keyed on her rig. Both ground punches are haymakers. Fey draws her elbow back, swings wide and follows through across her body. She lands the standing punch at shoulder height and reaches up from a low lunge on the move. The front kick, elbow and crescent kick use curves in `airKicks.ts` with separate grounded and airborne poses. The damage values in `GUNNER_DAMAGE` in `src/npcs.ts` apply to ground and airborne soldiers alike. Kevin Iglesias's paid Human Basic Motions, Human Melee Animations and Human Soldier Animations packs supply her aerial punches, uppercut, spinning kick, landing roll and flinch. `scripts/bake-moves.sh` bakes the skeleton and clips into `public/animations/moves.glb` for this non-commercial project and corrects single-frame flips at angle wraps. Without this file she uses the hand-keyed roll and strikes. The original packs are sold separately.
- **Robot motion.** `src/gunnerMotion.ts` poses the soldier directly on the Quaternius skeleton. Its back, neck and head are tipped from the way the body was modelled, which is standing straight, by the small angles in `POSTURE`, and each collar bone is swung from where it was modelled by `COLLAR`, keeping its own twist: whole angles, as these once were for the robot, hunched this body's back and pushed its neck out ahead of it. The visor leads turns and scans independently of the shoulders. Strides follow distance travelled, with separate timing for patrol and running. Standing, a soldier comes about one way whatever it's for (looking round, following her with a weapon up, facing the way it's about to go, turning back to its post), and a turn is one thing, begun and finished: the hips sweep round once, slow to start and to finish, carried by two long steps (three past 97°), the boot on the side it's turning to swung out to the new heading and the other brought round after it. Anything short of a turn is taken up in the back, the visor and the weapon over boots that stay where they are: a turn begins only when the heading wanted is 29° off the hips (37° with nothing to hurry for), or has been 8° off for over a second (`TURN_AT` and the constants beside it), so it doesn't shuffle after every small change. It takes 0.34 s and 0.15 s more per radian, and ends a little ahead of a heading that's still going round. A soldier also faces the way it goes: sent somewhere 1 rad (`ABOUT_FACE`, `src/npcs.ts`) or more off the way it faces, standing or already running, `afoot` holds its feet where they are for the 0.4 to 0.65 s (`TURN_TIME`) the turn takes, while its mind goes on, and the turn is made in that time (`striding` is its speed with that hold taken out, and `turningYaw` where it faces part-way round, for the stand-ins). Anything less its stride carries round as it goes. Every gun but a launcher is aimed and fired down its sights (`SIGHT_GRIP`): brought up to the centreline with the visor behind it. A raised weapon is laid exactly on the line from where it's held to her, swinging to it at up to 7 rad/s and as far as 63° off the way the hips face (`AIM_SWING`, `AIM_REACH`), with the chest and head turned all the way with it and the boots staying put until it's a turn's worth off, then stepped round. A run is its own gait, not a fast walk (`RUN_TIP` and the constants beside it): the whole body tipped forward in a line from the hips, both boots off the roof between steps, the heel thrown up behind and the knee brought through bent. Two-bone inverse kinematics keeps the boots on the roof and both gauntlets on the moving prop until the support hand releases. Each weapon follows its own recoil and reload times. A hop along a navigation leap sinks to spring, folds the legs through the air and sinks again on landing. The blade is carried point-up at the shoulder, raised over it with both hands and brought down through the stroke. A gun used at arm's length is drawn back beside the hip and driven forward level, the shoulders turning into it. When there are more soldiers than animated bodies (`BODIES`, and the Animated NPCs setting), `src/gunnerBody.ts` gives the bodies to the nearest, counting a soldier on the move as three times nearer than it is (`MOVER`), and for 1.5 s after it stops: a stand-in can't walk, so one sliding across a roof shows from much further off than one standing too still. The game no longer loads the older `soldier.glb` clips.
- **Soldier falls.** Each nonlethal hit pushes the soldier back, leaving room to follow up. When its health reaches zero, `src/gunnerFall.ts` starts a Rapier ragdoll from the soldier’s current pose. Rising blows launch it higher, and a fast dropkick carries it farthest. The wrists relax and the fingers open as the dropped prop tumbles separately. The game steps the city once per physics tick, even when several soldiers and the player fall together. Settled soldiers keep their final pose after the physics bodies are freed.
- `src/main.ts`: input, the loop (paused by Esc), the chase camera (on foot it turns about the upright; flying it has a frame of its own with no pole to flip at: it looks the way you're going, carries its own up along through climbs and loops, levels to the horizon where there is one, rolls a little with the bank and widens with speed; a tick box in the Camera settings switches to motion sickness mode, locked to her body, roll and all) and the HUD. `window.soar` has the flyer, world and camera to poke at in the console.

Tuning lives at the top of `flight.ts` (`K_AREA`, the lift and drag coefficients, the angles of attack, the bank, the attitude's stiffness and damping), in `world.ts` beside `streamAt` (`LINE_GRIP`, `LINE_PULL`), and in `makeWorld` and `makeUpdraft` (placement, width, speed and rotation).

## The painted look

The aim is a painting you can fly through: the brushwork of a hand-painted Ghibli
background, in Soar’s own palettes. [Painting the frame](../.claude/skills/gamedev/references/painting.md)
describes that brushwork for clouds, concrete, plants, effects and characters. To compare
a change from fixed cameras, see [Review a change](RENDERING.md#review-a-change).

See [Light, colour and depth in Soar](RENDERING.md) for how light, shadow,
reflections and atmosphere work together and how to check them in flight.

**Contour strokes follow cloud shapes.** Check the outer silhouette and the curves where
one puff overlaps another. Swing the sun across a puff to check that the stroke stays
on its rim. Broad areas of light and shade should stay smooth and free of visible grain.

**Colour boundary strokes** is a separate switch in **Style → Clouds**. Turn it on for
longer strokes along changes in light and shade. **Colour stroke opacity** starts at 40%
and can be adjusted from 0% to 100%. The brush follows the colours before the short dabs
are applied. Its projected width and texture detail decrease with distance.

Every preset gives the shadow and half-tone transitions 30% more width around their
original centres. The transition into the lightest colour keeps its original width.
Custom gradients use the widths you set in the gradient editor.

Use **Clouds → Texture strength** to adjust all the cloud brushwork together. At 0% the
colour transitions are smooth. Each preset starts at 100%. Raise it to 200% for stronger
marks along the same boundaries. The slider also scales silhouette grain.
Your individual brush settings stay in place when you turn the strength down.

Use **Clouds → Texture size** for finer marks at 25% or broader marks at up to 400%.
Each preset starts at 100%. The size changes the spacing and scale of the brushwork.
The transition width and texture strength stay the same.

The [debug mode](http://localhost:5181/?debug=1) sidebar holds **Style**, **Quality** and **Debug**. Click a heading to
fold or expand its panel. **Debug** starts folded and groups the readouts,
movement tools and rendering checks, including **Flow tubes** and **Red debug lines**.

Drag a heading to reorder panels or drop it at a side edge for columns.
You can also focus a heading and press **Alt + an arrow key**. Open panels
stack temporarily if the window is too narrow for columns.

Drag a divider or focus it and use the arrow keys to resize the panels on
either side. Double-click it to split their space evenly. **Esc** cancels a drag.
The sidebar remembers the layout and each panel scrolls independently.

In **Style** and **Quality**, drag a number sideways to slide across its range,
use the arrow keys to step, or click to type an exact value. Press **Esc** to
cancel a drag or edit.

**Style** has three tabs. Use the left and right arrow keys on a focused tab
to switch. The camera stays still and the two views blend as you turn.

- **General** holds the shared art settings, gameplay controls and sound.
- **Towards** edits the view facing the sun.
- **Away** edits the view with the sun behind you.

In **Quality**, choose **Low**, **Medium** (default), **High** or **Ultra**,
then expand a section to adjust individual settings.

**Clouds and haze → Nearby clouds** sets the distance for High cloud detail.
**Medium** keeps High detail through 2,000 m and fades back to its usual
cloud settings by 3,000 m. Set the distance to **0 m** to turn the override off.

To keep the original building geometry at every distance, set **Buildings → Triangle reduction**
to **Off**. Both 80% options use **Baked façades** by default for distant walls.
Turn the switch off to compare the original far mesh. The URL keeps that choice.
Use **Style → General → Picture → Brushwork** to adjust the painted strokes
on concrete, including the baked façades.
See [Rendering quality](RENDERING.md#rendering-quality) for the tradeoffs.

Each preset shows **Custom** when you change one of its values.
Style applies to both directions. Neither preset changes resolution.

Each direction has its own **Sky**, **Haze**, **Cloud-top mist**,
**Cloud gradient** and **Buildings**. Older saves start with copies of their original
haze and mist on both sides. You can now give one side a clear skyline and the other
a thick mist without changing the preset's overall lighting.

**Cloud gradient** maps incoming light to colour. Under **Cloud colour**, the
black-to-white scale runs from 0% in deep shadow to 100% in full light. Each
point shows the paint at that light value. To change the brightest crests with
the sun behind you, open **Away → Cloud gradient**, select the 100%
point and pick a colour or enter a hex code. The thin strip previews the blends
before bounce, skylight, mist and grading. The renderer limits shadow brightness
if a darker point would outshine a lighter one.

Click the scale to add a point, up to eight. Drag an interior point, use the
arrow keys or type its percentage to move it. **Remove** or Delete joins its
neighbours. You can recolour both endpoints, which stay at 0% and 100%.
Unpainted points follow the preset and sun height. **Follow sun** relinks a
colour. **Bounce light** has its own scale for the light reflected onto lower
folds. Each direction keeps its own points, transitions and brushes for both.

The line under the preview marks the active blend. Use the arrows beside the percentages
to step between pairs. **Softness** ranges from a sharp step to a continuous gradient.
**Bleed** spreads the lighter paint into the darker band. Each pair can be smooth or
use dabs, streaks or grain with its own amount and mark size. The overall cloud
texture controls still scale all the brushes. Editing the gradient replaces
the preset's shadow steps and internal strokes. The silhouette keeps its own wash.

Use **Show preset** or select another look to see the preset shading.
Use **Restore edits** to reuse your points before editing the new scale.
**Reset cloud gradient** and **Reset bounce gradient** each restore just that
gradient for the selected direction at the current sun height.

Drag **Clouds → Cloud roundness** to change the shape of the outline. At 0% the
clouds keep their original corners. The default 50% rounds off the tips while
keeping the larger bumps. Move toward 100% to soften those bumps too.
**Edge softness** controls how blurry the outline looks.

**Blend overlaps** controls how much neighbouring puffs share their lighting.
Medium, High and Ultra also mix the colours along nearby joins. Low skips this
extra blend. Large puffs use rounded geometry on the low deck and in floating banks.

**Bleed width** sets the maximum stroke thickness. At the preset 7% on a full-size
view, the brush can reach about 5 pixels into the sky and 16 pixels across a nearby
sunlit overlap. Shaded joins get a wider wash.
**Bleed width jitter** varies that reach along the contour. The default 55%
allows narrow traces and broad pools on the same edge. **Wash variation** lets the
brush run dry along parts of the curve. Set both to 0% for an even stroke.

**Edge texture size** changes the size of the drops within that band. **Edge blur**
softens their rims. **Edge size jitter** and **Edge blur jitter** vary those two
properties independently along each cloud.
**Edge softness** still controls the underlying silhouette, even with the wash off.

**Style preset** sets weather, sky colours, building strokes, cloud outlines,
brushwork, lighting and grading. Selecting the style again restores those values.
Quality, camera, HUD, controls and sound stay as you set them.

Choose **Rain** for silver-blue light under an overcast sky or **Sunshower** for
light rain in golden sunlight. Turn around on the launch tower to see the sky
catch in puddles between the flowers. Under **General → Weather**,
**Rainfall** controls the number of drops and **Surface wetness** controls the sheen on buildings,
plants, characters, animals and props. Set rainfall to zero to leave the city wet after the shower.
With **Sound → Ambient sound** on **Auto**, the rain fades back to wind as the sky clears.
Both controls start at zero in the other looks.

**Specularity** scales building glints, wet reflections and any enabled cloud sheen together.
Watercolour dabs break up the glints and puddle reflections. The marks stay on the surface
as the highlight moves. **Picture → Brushwork** controls how pronounced they are.
Try 0% **Specularity** to remove the shine while the rain keeps falling, 100% for the
preset or 200% for brighter reflections. The building and cloud settings keep their individual values.

**Ground haze** softens the low clouds and tower bases when you look down from high up.
In **Weather**, **Flight threshold** sets how high you must fly for it to appear.
By default it stays off through 1,150 m and reaches full strength at 1,900 m.
**Ground haze ceiling** sets the top of the hazy part of the city, also 1,150 m by default.
The deeper you look below that height, the more detail recedes. Set **Ground haze**
to 0% to switch it off or 86% to restore the preset strength.

**Upper atmosphere** adds haze above **Start altitude** in both directions. Try 35% at
650 m to soften the tallest towers and the overhead sky while leaving the lower streets
clear. The layer thickens over 800 m as you climb. All presets start with it at 0%.

All presets use **Bank mist**. The mist thins to clear air 335 m above each
cloud bank. The 83% height falloff keeps most of it around the lower floors.
Strength increases from 24% within 60 m of the player to 73% at 500 m.
Each direction keeps its own tint, shadow response and distance curve.
You can adjust either mist layer independently.

The table gives the sky contrast and the **Towards** haze settings.
Extra sunlight applies to distant buildings.

| Look | Lighting | Directional sky / haze | Extra sunlight | Shadow fade ends |
| --- | --- | ---: | ---: | ---: |
| Clear day | Warm limestone over pale blue banks | 58% / 52% | 100% | 3,000 m |
| Blood dawn | Scarlet light over burgundy shadows and crimson mist | 100% / 100% | 108% | 2,380 m |
| First light | Rose light above violet shade | 78% / 72% | 125% | 2,460 m |
| Morning mist | Green-blue folds dissolving into pearl | 36% / 32% | 110% | 1,800 m |
| High summer | Crisp sunlight against a deep blue sky | 74% / 64% | 104% | 3,800 m |
| Storm light | Gold rims on slate clouds | 72% / 82% | 106% | 2,220 m |
| Rain | Silver highlights under blue-grey overcast | 46% / 42% | 124% | 1,810 m |
| Golden hour | Amber reflections against blue haze | 80% / 87% | 105% | 2,740 m |
| Last embers | An orange horizon fading to violet | 90% / 94% | 150% | 2,700 m |
| Blue hour | Cool skylight under a pink afterglow | 52% / 56% | 0% | 2,340 m |
| Wind garden | Ivory crests and teal shade around planted roofs | 56% / 46% | 98% | 1,900 m |
| Apricot sky | Warm yellow crests over blue-violet banks | 100% / 100% | 95% | 2,620 m |
| Porcelain | Ivory crests above powder-blue folds | 53% / 46% | 112% | 2,920 m |
| Jade tide | Gold light over deep teal banks | 88% / 82% | 125% | 2,580 m |
| Wild rose | Peach light across raspberry clouds | 94% / 86% | 135% | 2,450 m |
| Moonstone | A pale disc casting silver light over indigo clouds | 90% / 78% | 100% | 2,770 m |
| Sunshower | Golden light through rain over wet rooftops | 97% / 91% | 135% | 2,320 m |
| Wisteria | Cream light and pink cloud edges in lavender mist | 74% / 67% | 114% | 2,760 m |
| Polar glow | Mint twilight above blue mist | 83% / 72% | 0% | 2,420 m |

Facing away, the colour of the sky above the skyline changes independently of the mist
among the towers. The **Away** tab edits the following defaults.

| Look | Away sky and clouds | Directional haze |
| --- | --- | ---: |
| Clear day | Pale azure fading to deep blue above white cloud tops | 48% |
| Blood dawn | Scarlet horizon above plum folds and coral crests | 46% |
| First light | A pink band above a lavender skyline, with cool periwinkle shade | 47% |
| Morning mist | Warm pearl above a deep layer of pale blue mist | 36% |
| High summer | Cobalt sky and cool white crests above a low cyan mist | 68% |
| Storm light | Blue-grey rain light and amber edges against slate | 64% |
| Rain | Slate-blue folds and a cool line of mist | 38% |
| Golden hour | Mauve horizon, blue shadows and peach-gold light | 60% |
| Last embers | Rose afterglow over indigo banks with copper edges | 50% |
| Blue hour | A trace of lilac above the towers, fading into deep blue | 53% |
| Wind garden | Mint horizon and turquoise sky over sunlit cream clouds | 38% |
| Apricot sky | Peach and rose fading to slate blue above violet mist and orange cloud tops | 26% |
| Porcelain | A blush horizon and periwinkle shadows | 40% |
| Jade tide | Emerald sky and golden crests above turquoise mist | 54% |
| Wild rose | Pink fading into plum above violet banks | 52% |
| Moonstone | Lilac horizon with silver edges against midnight blue | 53% |
| Sunshower | A thin band of peach beneath the blue storm clouds | 58% |
| Wisteria | Peach cloud tops against a lilac sky | 50% |
| Polar glow | Turquoise horizon above violet mist | 46% |

Every preset enables rooftop vegetation. You can turn it off under **Picture → Roof gardens**.

- **Away → Cloud gradient → Directional clouds** blends the sunward colours into the
  opposite gradients as you look away from the sun. At 0% the sunward colours apply
  in every direction. **Sun height** tracks both palettes and keeps hand-picked colours.
- **Away band softness** softens the transitions inside each cloud while keeping its outline.
  **Bounce light** colours the reflected light underneath. In **Apricot sky**, turn away from
  the sun to see soft orange crests above violet folds and a peach horizon.
  In **Golden hour**, look away from the sun to see peach crests above lilac half-tones.
- **Half-tone width** widens the transition into sunlight on the opposite side of the sky.
  **Directional skylight** fills exposed folds there with colour from the sky.
  **Cloud shadow softness** softens shadows cast by clouds and towers onto the cloud deck.
  Use **Clouds → Edge softness** separately to change the outer silhouettes.
- **Distant cloud contrast** sets how much contrast remains between folds at **Cloud fade
  distance**, before haze and mist. In **Golden hour** the first 366 m stay clear of this
  fade. Contrast falls to 66% at 2,440 m and keeps falling beyond it. Set contrast to 0%
  to merge both light and shade into the sky at that distance, or 100% to turn off the extra
  fade. **First light** retains 85% at 2,350 m so the distant banks stand out against the sunrise.
  **Reset cloud lighting** restores the shared lighting and softness. It keeps your colour points.
- **Picture → Roof gardens** grows beds of wild oats, daisies, poppies and flowering sage (about shin high: `PLANT_SIZE` in `src/gardenShade.ts`, and the same factor in `src/gpu/mesh.wgsl`)
  along the rooftop margins, leaving a clear run to the parapet. Low fern fronds arch over
  the short grass and golden buttercups. Broad dock leaves fold along their midribs.
  Oat grains hang from curved branches, and raised flower centres stay visible from the side.
  Each plant takes its base green from the moss at its root. A smooth gradient
  brightens toward the leaf tips by a different amount on each plant. Light comes
  through the dry brush edges as the leaves bend in the wind.
  Moss spreads from roof edges and window sills in broad, uneven patches.
  Each wall gets its own projection, so growth can turn a corner and trail
  down several floors. Where rooftop equipment touches a bed, moss climbs
  from the contact area and tapers off as it rises.
  **Picture → Brushwork** controls the dabs where greens meet
  and the little tufts along the moss edges. **Picture → Plant shadows** blends a soft
  shadow from the moss up each stem and along the leaves. It starts off in every preset.
  The map stores no plants. As a roof comes into view, its position seeds the scatter over
  moss on intact slabs. Returning to the roof brings back the same patches. The plants fade
  out by 48 m, leaving the painted moss visible. They’re decorative and leave collisions unchanged.
- **Clouds → Dry highlights** adds small touches of sunlit paint where cloud colours meet.
  The marks follow the cloud as you fly past. All presets start at 32%.
  Set this to zero to see the underlying light and shadow.

Unedited saves open with the new settings for the same look. Older saves from Sunset fire,
Violet dusk, Dreamscape and Emerald world open as Last embers, Blue hour, First light and
High summer respectively. Custom looks retain their settings, including disabled haze curves.
Select a preset to adopt the new lighting and mist.

- **Sky** on each direction tab has its own gradient from the horizon (0°) to overhead
  (90°). Click the strip to add a stop, up to ten. Drag an interior stop, use the arrow keys
  or type its **Elevation**. Choose a swatch or enter a six-digit hex colour. **Follow sun**
  links a stop to the preset at the current sun height. **Reset** restores just that gradient.
  The two sides meet overhead and mirror below the horizon. The preview shows the paint
  before the sun halo, brushwork, exposure compensation and final grade.
- **General → Shared sky settings** lets you use **Single colour** and **Flat sky colour**
  without losing either gradient. **Shared colours for linked stops** controls the base
  horizon, middle sky and overhead colours. **Sun–shade contrast** brightens linked
  colours toward the sun and deepens them facing away. Adjust **Sunward tint** and
  **Away tint** in their respective tabs to colour the linked sky and atmosphere.
- **General → Shared sky settings → Sunward spread** controls how far the bright side extends around the skyline.
  Try 32° in Golden hour for a narrow glow or 66° in Morning mist for softer light.
  Haze follows the same spread. The disc size stays fixed.
- **Horizon band height** sets how far the horizon colours climb into the sky and
  extend below it in the reflected gradient. Lower it to keep more blue above a sunset.
  Golden hour uses 76%. The physical height of the cloud-top mist is independent.
- **Haze → Directional haze** applies that change to the distance curve’s tints and to
  cloud-top mist, including mist against open sky. Untinted distance haze takes its colour
  from the sky itself. With **Single colour** on, the slider still changes mist brightness.
  Density, height and blur stay fixed as you turn.
- **Towards → Sun disc and glare → Sun disc colour** sets the disc and tints the optional **Sun glare**, even with **Single colour** on.
  Try the pale cyan of **High summer**, the gold of **Golden hour** or the orange of **Last embers**.
  A hand-picked colour stays put as the sun moves. **Lighting → Sunlight colour** controls
  the light on buildings and characters.
- **Disc diameter** changes the diameter from 0 to 500%. The default 100% spans 1.7°.
  At 0% the disc and halo disappear while the city stays lit.
- **Halo strength** controls the halo from 0 to 300%. The glow follows the size of the
  disc and varies with the preset. Set it to 0% for a clean edge. **Sunward tint** tints
  the halo even in **Single colour** mode. The glow works with **Bloom** and **Sun glare** off.
- **Haze → Thin haze with height** thins distance haze in high air. **Half-density height**
  sets how far you climb to halve the density, tint strength and blur in a level view.
  Lower values clear the air faster. **Last embers** starts with this on at 1,200 m
  and **Blood dawn** at 2,200 m.
  Look up from the launch tower to see the whale’s fins against the sunset. Looking down,
  the lower city still shows through a thicker layer of air. This works with the single
  haze percentage and the distance curve. Cloud-top mist stays independent.
- **Haze → Haze by distance** opens the preset’s editable curve. All curves start with
  a clear stretch in front of the camera. Each sets opacity and colour with distance. Some
  also soften distant edges with blur.
  Click the graph to add a point, then drag it sideways for distance or vertically for opacity.
  Each point can also tint the haze and blur the view at that distance. Leave **Tint strength** at
  zero to use the sky behind the surface. Set **Haze in shadows** to zero for even haze on sun and shade.
  **Smooth** eases between points, **Linear** changes evenly and **Step** holds each value until
  the next point. **Haze range** stretches the curve in metres from the camera, up to 20,000 m.
  The last point holds beyond the range. **Quality → View distances → Draw distance** still limits visibility.
  Turning the curve off keeps the points. After switching presets, **Restore custom curve**
  brings back the last curve you edited in this direction. **Reset distance haze** restores this side’s preset curve and haze controls. **Reset curve from density**
  rebuilds the curve from the current percentage and draw distance.
- **Cloud-top mist** adds mist just above the low cloud sea. It follows the
  banks and thins as you climb. From above, you can still see mist around tower bases
  when you look down. **Layer height** sets where the mist clears (335 m by default).
  Raise **Height falloff** to keep more of the mist close to the clouds.
  **Near strength** applies within **Near distance** of the player (24% within 60 m).
  It blends smoothly to **Far strength** at **Far distance** (73% from 500 m on).
  Both use the opacity through 500 m of air at the cloud surface before shadow weighting.
  Set the near strength to zero for clear air nearby, or match the strengths for
  the same density at every distance. With **Tint mix** at zero, the mist follows the
  cloud gradient at 66% light as you turn. At 100% the **Layer tint**
  supplies the base colour. **Directional haze** applies to both.
  Switching the layer off keeps your edits. **Reset cloud-top mist** restores the selected
  preset’s layer and leaves the distance curve alone.
- **Picture → Brushwork** controls the strokes in Fey’s hair, the fine plaster texture on nearby walls and roofs, the paint
  on rooftop equipment, updraft wisps, watercolour shadow edges and strokes on nearby cloud contours.
  With **Painted buildings** on, it also controls broad strokes across distant façades and
  the roughness of their silhouettes. The marks stay on each tower as you fly past and
  fade into finer plaster up close. The broad building colours have their own controls.
  Morning mist uses 40%, Clear day uses 75% and Storm light uses 80%. **Clouds → Bounce texture**
  controls the reflected light separately. **Brush strokes**, **Bounce texture** and **Transition noise**
  start at zero. When enabled, they follow colour boundaries and leave broad patches smooth.
- **Clouds → Cloud specular** adds a soft sheen to sunlit folds as you fly past. It follows
  the gradient’s 100% colour across nearby billows and the distant cloud sea, fading as the sun sets.
  **Fold wash** brings out the dabs along the edges of the sheen while leaving broad fills smooth.
  **Rain** enables it at 42%. The other looks leave it off with **Specular strength** set to 22%.
  The slider keeps your chosen value when you switch the effect off and back on.
- **Building lines** (`src/city.ts`, `src/takram.ts`). The pencil follows open rims and creases
  where the face normals differ by at least 30°. An outside corner catches light like a narrow bevel,
  using the normal halfway between the two face normals after scaling. A silhouette needs a
  visible face and a drop in depth on the exposed side. Inside corners get their definition
  from wall occlusion. At crossings the nearest stroke wins wherever it deposits graphite.
  The pencil texture controls pressure and grain.
  All looks start with a 5 px line width and zero wobble. **Line width** sets the
  width up to 5 m from the camera. More distant endpoints get thinner. The stroke
  tapers evenly between its endpoints on screen while the pencil grain stays the same size.
  In painted mode the rust on exposed bars shows through up close. The muted steel
  undercoat grows stronger from 70 to 480 m so individual spots recede with the tower.
  **Line opacity** fades the pencil from invisible at 0% to its original strength at 50%.
  At 100% each stroke has a solid centre and keeps its textured fringe and distance fade.
  **Sketchiness** adds passes and breaks within the same endpoints. Set it to 0% for one continuous stroke.
  Raise **Wobble** for a looser stroke. The pencil and the walls receive the same cast shadows
  before cloud cover and haze. Characters, the shawl, roof plants and exposed rebar mark their
  samples in the stencil buffer. The pencil checks their depth at each sample, so they cover a
  stroke only where they are in front of it.
  Open [the pencil test](http://localhost:5181/test/building-lines.html)
  on the dev server to check bevel lighting, silhouettes, inward corners and overlapping strokes. It also
  checks fixed stroke endpoints, opacity, shadow coverage and clipping against a bar on either side
  of the line at three pixel ratios, moving soldier shadows at 4, 40 and
  160 m, and the colour and contrast of a shaded ledge and a cast shadow at five distances from 4 to 780 m.
  It compares sunlit concrete, shaded walls and cast shadows through each haze layer and both together.
  It checks that reflections soften as haze thickens and that skyline light stays distinct from shade.
  For each preset it compares character, building and overlapping shadows on the same roof
  and checks zero strength. It also tests the wash controls and contact at a low step in daylight and low sun.
  It compares lit and shaded concrete at 4 m, halfway through the shadow transition and at its far end.
  It also checks shaded walls and cast shadows against the same paint in light across all presets,
  including dark and saturated surfaces through the skyline fade. The cloud test turns the sun
  across a fixed fold and checks that the shaded side stays darker after the colour grade.
  The shadow test puts two towers behind the camera. Each shadow map draws only the storeys in its own view
  and stays cached when a tower outside that view disappears. A distant tower can shade a nearby cloud
  along a low sun ray. The near map uses full detail and the wide map uses the detail at 55% of its reach.
  Both keep the same silhouettes as the camera crosses building detail bands.
- **Interior light** (`src/shelter.ts`). At load time, the renderer projects the slabs of each building
  model from above and estimates how much sky reaches a point under them. The shade deepens gradually
  from an opening into the room, and the underside of a building's base stays open. All instances and levels of
  detail share that model's volume. The shadow maps decide where direct sunlight reaches nearby floors.
  As the wide map fades, the renderer samples that volume toward the sun to estimate which rooms
  stay shaded. Exposed roofs and edges can still catch light. Beyond the map this estimates cover
  within one building section and cannot cast a shadow from one tower onto another.
  [The room test](http://localhost:5181/test/interior-light.html) checks a covered floor, exposed concrete
  and a low sun shining in through an opening, including the transition to distant shade.
- **General → Building lighting → Facade contrast** gives neighbouring walls different brightness
  in both sunlight and shade. Presets start at 42%. Turn it down to 0% to remove the extra contrast.
  Try **Apricot sky** and turn the sun across a corner. Both faces stay warm while they catch
  sunlight. When the sun moves behind the building, the corner should still read in grayscale.
  A recessed window edge receives direct light only through its opening.
- **Away → Buildings → Directional buildings** blends in the **Away** settings as you look
  away from the sun. At 0% the regular settings apply everywhere. In **Golden hour**, turn
  your back to the sun and check the concrete edges against the shaded rooms.
  - **Away sun tint** filters the direct light. **Away shade tint** colours local shadows.
    Use **Away sunlight**, **Away facade bounce** and **Away reflections** to scale the
    corresponding light sources. At 100% each keeps its regular strength. Cast shadows
    still determine which surfaces receive direct light.
  - **Window depth** and **Away window depth** set how much indirect light a covered
    floor loses. This includes structures under the base of the next section
    of a tower. Raise them to separate openings from the surrounding concrete.
    **Window fade distance** defaults to 440 m. Reduce it to let the openings blend together sooner.
    **Reset building lighting** restores the selected look’s lighting settings, including facade contrast.
- **Wall occlusion** adds a wash where nearby walls, ledges and floors meet. **Wall AO** switches
  between **Off**, **Smooth** and **Painted**. Every look starts with Painted, 90% strength,
  a 132 cm reach and **Neutral** pigment. This darkens the reflected light in its existing
  colour. Choose a different **Pigment** to tint the wash. **Wash reach** sets how far the shade spreads across
  each surface. Strokes run vertically on walls and follow the joins on floors. **AO brushwork**
  controls how broken the transition looks, and **AO brush size** changes the size of the marks.
  **Picture → Brushwork** scales the marks along with the rest of the painting.
  In **Debug → Rendering**, try **AO only** to see the wash against white or **Grayscale** to check the final values.
  Both views clear on reload. **Reset wall occlusion** restores the look's settings for this section.
  **Lighting → Sun height** changes the direct light across the same joints.
  **Picture → Ambient occlusion** controls the separate screen-space shading for contacts in the scene.
- **Picture → Painted buildings** uses Grab3D’s [Cozy Concrete](https://grab3d.com/textures/concrete-tiles/cozy-concrete/)
  colour and normal maps (CC0). The normal map follows the kit’s downward V axis.
  [Soft Light](https://github.com/jamieowen/glsl-blend/blob/master/soft-light.glsl) blends a broad wash
  across each tower in `src/plaster.ts` and `src/gpu/materials.wgsl`.
  A soft layer of warm and cool colour spans the full height of each building. It wraps around
  corners and carries across inset storeys. **Wash width** sizes the brush strokes over that
  layer relative to the footprint. **Wash strength** controls the contrast of both washes.
  **Brushwork** controls the medium strokes, which use 35% of the original strength and fade from 20 to 145 m.
  The pores and their relief fade between 4 and 26 m. Turning off **Painted buildings** restores the
  photographic maps. See [material credits and licenses](public/city/paint/concrete-credits.txt).
  The steel and rebar still use the maps from `scripts/paint_textures.py`.
  The [building test](http://localhost:5181/test/building-lines.html) checks the wash controls and
  the detail transition by holding a patch of wall in frame as the camera moves.
- **Paint filter** (takram.ts `PaintEffect`; *Paint filter*, *Paint from*): the same filter over the finished
  picture, after the tone curve and before the antialiasing, falling away to nothing near the camera so she's a cel
  on a painted background. A far tower's windows go to brush dabs. The shader uses precomputed weights for
  29 samples across eight sectors. The presets use a radius of 1–1.5 pixels to keep
  narrow towers clear against distant clouds. Set **Paint filter** to 0 to skip this pass.
- **Lighting** (Options → Lighting). **Shadow strength** controls the shadows cast by buildings, the character
  and clouds. At 0% the forms still have a shaded side. Raise **Light softness** to fill that side with
  skylight and broaden the transition into sunlight across the clouds. Each preset sets both controls.
  All presets enable cast shadows, with strength ranging from 85% in First light to 100% in Blood dawn.
  Blood dawn combines this with 80% local shadow depth to keep Fey's shadow visible on the red rooftop.
  Morning mist uses 91% to keep saturated paint darker in shade through the haze.
  Lower **Sun height** in **Last embers** to see light reach beneath the banks. The sunward folds
  catch the light where the path to the horizon is clear. High banks keep it briefly after sunset.
  Cloud shadows on the city and in the mist follow the sun down to the horizon. Building and character
  shadows keep a minimum projection angle of 16° to stay visible on rooftops through dusk.
  Custom settings persist between visits.
- **Lighting → Sunlight colour** sets the hue of direct light on the city, characters and haze.
  **Ambient bounce colour** sets the indirect light that fills local shade and mist.
  Clear day uses a pale blue (`#e5edff`) at 65% so nearby limestone keeps its warmth in shade.
  A roof receives the sky above. A wall picks up light from the cloud deck below and a broad
  patch of sky to one side of the sun. This brings out corners even in full shade.
  Turn **Even shadows** up to soften these differences. At 100% all faces receive the roof's
  skylight. Each preset mixes both
  colours with the natural light at its hour. Set either mix to 0% for natural light alone.
  Picking a colour with its mix at zero brings it in at 50%.
  At 100% the chosen hue takes over while the light level still follows the sun. These controls
  leave the sky, cloud palette and exposure meter alone. **Cloud gradient → Bounce light** is separate.
- **Reset light and shade** restores the selected preset's values for the **Light and shade** controls.
  - **Watercolour shadows** is on by default for both characters and buildings. **Shadow wash strength**
    controls how far pigment spreads at the edge (0–200%, initially 80%). **Dab size** changes the
    diameter of the marks (25–400%, initially 100%). **Dab softness** blends the rims of neighbouring
    dabs (0–100%, initially 65%). **Dab variation** (0–100%, initially 90%) groups the marks into
    irregular clusters with broader pools between them. At 0% the spacing stays regular.
    Turn off the wash to keep the settings and see the smooth shadow.
    On WebGPU the same controls also sway the outline of shadows on buildings, as a hand
    would draw them. **Shadow wash strength** sets how far and **Dab size** how broad the sway is.
    Plants, cloth and characters receive shadows in place.
    The cloud **Contour strokes** controls work independently.
  - **Sun intensity** sets direct light on buildings, characters and haze from 0 to 200% (123% in Clear day).
    The exposure meter and cloud palette stay fixed. **Cloud shadow strength** sets how much of the
    sun a cloud can block on surfaces and in the intervening air from 0 to 100% (30% in Clear day).
    Golden hour uses 26% so the blue-violet fill on shaded balconies stays visible under cloud.
  - **Distant sunlight** adds 0 to 400% more direct sunlight to building faces that catch the sun.
    The extra light starts at 60 m and reaches full strength at 55% of **Draw distance**, where
    the skyline begins to fade. Clear day uses 100%, doubling the direct sunlight at 3,850 m.
    Shaded faces keep their colour. In Blue hour and Polar glow the sun is below the horizon,
    so skylight and haze light the distant towers. The slider still works with **Blend surfaces with sky** off.
  - **Cloud colour in shadows** brings nearby and distant building shadows toward the two
    cloud colours at 0% and 32% light. With the sun behind you, **Directional clouds** blends in
    the opposite gradient at the same brightness. Turn it down to
    keep more of the material colour. Clear day uses 8%. Both this tint and ambient bounce
    affect local shadows even before the fade toward the sky begins.
  - **Specular highlights** controls reflected sunlight on buildings from 0 to 200% (74% in Clear day).
    Try **Last embers** or **Golden hour** and fly past a sunlit wall. Narrow glints travel across
    the facade while roofs catch a softer sheen. Reflections follow the visible sun all the way
    to the horizon and fade out as it sets. Set the slider to zero to see the diffuse light alone.
  - **Facade bounce** returns skylight to shaded concrete: walls, ramps and floors under
    a cast shadow alike, so they share one value. The colour follows the opposite
    sky and the cloud shade palette. Window reveals and rooms receive less light than
    exposed ledges, and faces turned downward less still. Golden hour uses 67% and Clear
    day uses 68%. At 0% the original local shadow remains. The control leaves sky
    brightness and sunlit roofs alone.
  - **Local shadow depth** adds contrast to near shadows from 0 to 100% (56% in Clear day).
    At zero, natural shading remains. **Shadow fade start** sets how far local colour holds
    before blending toward the sky. It starts at 1,500 m in Clear day and stays at least 20 m below the end distance.
  - **Light blend distance** sets where sunlit surfaces reach the full **Sky tint in sunlight**
    amount. Set it from 100 to 20,000 m independently of the shadow fade.
  - With **Tint by world height** on, raise **Sky shadow contrast** (48% in Clear day) to separate
    distant faces catching different amounts of sun. Lower **Sky shadow fill** (94% in Clear day)
    to deepen dark materials and recesses. Both sliders run from 0 to 100%.
  - **Sky colour in haze** sets how much of the sky behind a building colours the air in front
    of it. All presets use 100% so the same sunward glow and cooler opposite horizon
    reach both city and clouds. At 0% the sky contributes only brightness over the city.
    Hand-edited older looks start there. The distance curve can still tint the result.
  - **Highlight fade** softens bright cloud crests and reflections as they recede into
    haze. Raise it to keep distant highlights from competing with the foreground.
    At 0% only the usual haze attenuation applies. Golden hour uses 58%.
  - **Haze lift limit** caps the extra light that **Haze in shadows** can add across both layers
    from 0 to 10% of daylight (4% in Clear day). Lower it if distant shade looks washed out.
    At zero, the base haze still applies.
- **General → Shared sky settings → Shadow fade end** sets how far from the camera shadows finish changing from the
  surface's own colour to the sky colour. Set it between 100 and 20,000 m. In Clear day,
  shadows are fully local through 1,500 m, half local and half sky at 2,250 m, and fully sky at 3,000 m.
  The preset raises distance haze from 7% to 27% over that range so nearby materials stay distinct
  in shade. You can edit the haze curve independently.
  Raise the distance to keep local colour longer. Shaded walls and shadows cast by buildings,
  figures and clouds use the same smooth transition. **Draw distance** still controls visibility.
- **Local shadow opacity** sets the strength of the near shadow (98% in Clear day).
  **Darken distant shade** darkens the far shadow (34% in Clear day). **Tint by world height**
  uses the horizon colour near the clouds and deeper sky colour toward the roofs, preserving
  surface detail. Turn it off to sample the painted sky behind the surface. With that gradient off,
  the sky may be brighter than the paint. Increase **Darken distant shade** until the shadow
  stays below its light in grayscale.
  **Sky tint in sunlight** separately tints sunlit surfaces from 60 to 1,080 m in Clear day, reaching 8%.
  Turning off **Blend surfaces with sky** keeps shadows local at all distances and switches off the light
  blend without resetting any sliders.
- **Haze in shadows** (`src/hazeLighting.ts`) makes shadows lose contrast sooner than lit faces.
  At 100%, the haze colour uses 45% of the base density across the surface. When the air is
  brighter, the extra lift in deep shade can bring its brightness up to the equivalent of
  160% density without adding more tint. At 0%, both receive the same density. The city uses brightness
  relative to daylight at the current hour. Clouds carry their shade from the lighting pass.
- **Light in the air.** Distance haze, ground haze, cloud-top mist and upper atmosphere add together along the view to each
  visible surface. The same air softens diffuse colour and specular highlights before bloom.
  Sunlight scatters more strongly looking toward the sun. Buildings and clouds block some
  of that light along the view, while skylight continues to fill the mist. Distance haze
  samples the sky along the camera ray without the sun disc. The sky already
  contains atmospheric scattering, so only mist crossed by the view is added over open sky.

### Raster memory

The city and the WebGPU park cap full-size attachments at a logical budget of 1408 MiB on desktop and 160 MiB on touch layouts. The city retains its 540,000 pixel mobile limit. Shadow maps, model buffers and the cloud volumes have separate costs. The limit preserves the requested sharpness when a smaller viewport fits again. In a debug session, `soar.picture.frameTextures` on WebGPU reports current logical bytes and cumulative texture allocations.
