# soar's sounds

The game loads recordings fetched by `scripts/fetch-sounds.sh`. In `src/sound.ts` it synthesizes the jump, cloth movement, high-speed stereo wind, roll scrape, impacts on robot armour and stand-ins for missing recordings.

The sky walrus uses [Balloon Hit 09 M](https://www.soundsnap.com/balloon_hit_09_m_wav) from Soundsnap when a downloaded copy is present at `soar/src/balloon_hit_09_m.wav` or `soar/src/balloon_hit_09_m.mp3`. Vite bundles the recording with the game. The source file stays out of Git. Without it the game synthesizes the balloon hit.

| File | What | From | Licence |
|---|---|---|---|
| `wind-loop.ogg` | The wind bed, always there | "Wind Loop" by AntumDeluge, from Jonathan Shaw (InspectorJ)'s recording (https://freesound.org/people/InspectorJ/sounds/376415/) — https://opengameart.org/content/wind-loop | CC BY 3.0: credit "Wind by InspectorJ (freesound.org), looped by AntumDeluge" |
| `wind-woosh-loop.ogg` | The rush of air with speed | "wind whoosh loop" by SketchMan3 — https://opengameart.org/content/wind-whoosh-loop | CC0 |
| `jump.mp3` | Former jump sound, no longer loaded | Mixkit "Short wind swoosh" (1461) | Mixkit Sound Effects Free License |
| `hl2-step-*.mp3` | Footsteps, landings and the step out of a roll | Half-Life 2: `player/footsteps/concrete1–4` | © Valve |
| `hl2-shot-0.mp3` | A gunner's bolt and the attack of a launch | Half-Life 2: `weapons/ar2/fire1` | © Valve |
| `hl2-whiz-*.mp3` | A bolt going past her, on the screen | Half-Life 2: `weapons/fx/nearmiss/bulletltor03–14` (made mono) | © Valve |
| `hl2-hurt-*.mp3` | A bolt finding her | Half-Life 2: `physics/flesh/flesh_impact_bullet1–5` | © Valve |
| `hl2-hit-*.mp3` | Former strike sound, no longer loaded | Half-Life 2: `physics/flesh/flesh_impact_hard1–6` | © Valve |
| `hl2-swing-0.mp3` | Melee swings | Half-Life 2: `weapons/iceaxe/iceaxe_swing1` | © Valve |
| `hl2-bump-*.mp3` | Soft impacts, hand plants, mounting and rolls | Half-Life 2: `physics/body/body_medium_impact_soft1–7` | © Valve |
| `hl2-slam-*.mp3` | Heavy impacts | Half-Life 2: `physics/body/body_medium_impact_hard1–6` | © Valve |
| `hl2-concrete-*.mp3` | Hard impacts and debris in an explosion | Half-Life 2: `physics/concrete/concrete_impact_hard1–3` | © Valve |

The Half-Life 2 sounds (via https://hl2sfx.com) are Valve's, not licensed for reuse: fine to play with locally, but they'd need replacing before soar is put up anywhere public (gsploot.com/soar). Mixkit's licence lets its sounds be used in a game, but not handed on as sound files in their own right.
