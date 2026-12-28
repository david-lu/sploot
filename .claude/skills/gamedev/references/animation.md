# Animation

Ghibli's motion fits its paintings: weight, clear poses, held moments, and cloth and hair that follow late. Take that. **Don't drop frames** to imitate film: the game stays smooth, and brush marks stay on their surfaces.

## Symptom to technique

| Looks | Usual cause | First try |
|---|---|---|
| robotic | everything starts and stops together | easing, **overlapping action**, parts offset by a few frames |
| weightless | no wind-up, no settle | **anticipation**, **follow-through**, overshoot once |
| stiff idle | frozen pose | breathing, weight shifts, wind in hair and shawl |
| feet slide | clip speed differs from move speed | **stride warping**, **foot locking** |
| pops between clips | hard switch | crossfade, **inertialization** |
| snaps round | heading assigned | cap the turn rate |

## Rules here

- **NPCs never turn instantly.** Keep what they intend apart from where they face, and step the facing at a capped rate (`comeRound` and `turnRate` in `soar/src/npcs.ts`). What sees, fires and is drawn uses the facing. Set a facing directly only at spawn or reset.
- The simulation has a fixed step. Springs and timers must not depend on frame rate.
- Test cloth and hair by what is seen (mesh crossing mesh), not by a stand-in number.

## Craft

- One readable pose per action. Hold it long enough to be seen, move fast between holds.
- Arcs, not straight lines. Hips lead, then chest, arms, cloth, hair.
- Flight: bank before the turn, the body answers air with small corrections, the shawl shows speed.
- Landing: reach, contact, compress, rise. Dust as one brushed puff on the contact frame.
- Impacts add an **impulse** to a spring (values in `recipes.md`).
- Reloads in beats: show the part, old one out, new one seated with a hard stop, settle. Ammo changes at the seat.
- **Smears** suit this look: a stretched stroke for one or two frames on a fast swing.
- **Animation events** fire sound and effects on the exact frame.
- Camera kick is smaller than body kick, with an option to reduce it.

## Check

From the player's camera, at `soar.timeScale = 0.25` and at full speed. Pause on five random frames: is each a pose a painter would have chosen? Look for clipping, teleporting parts, sliding feet and marks that swim.
