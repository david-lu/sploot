# Fey’s talent trees

[Illustrated guide](fey-talents.pdf) · [Techie](tech-tree.png) · [Warrior](combat-tree.png) · [Nimble](mobility-tree.png) · [Level 50 build](rooftop-hunter.png)

Fey has **38 talents** to choose from. At level 50 she can buy **49 of 116 ranks**. These are design mocks. Skills such as executions, wall leaps and in-flight stamina recovery already exist in Soar. The mock explores unlocking them through progression. The game is unchanged.

## Reading the trees

- Fey starts at level 1 with zero points and earns one point at each level from 2 through 50. She may spend points in any tree or save them.
- One point buys one rank. The number beside each icon is the rank limit. Slash-separated values show the total effect at successive ranks. For example, rank 3 of Spare Cells grants three extra charges per ability.
- **Spent** counts points already invested in that tree. Where several arrows meet, one rank in **any one** of the listed prerequisites is enough once the spending requirement is met.
- Each final talent takes at least 25 points including the purchase itself. The earliest one is available at level 26. Reaching two would take 50 points.

| Tree | Talents | Ranks available | Final talent |
|---|---:|---:|---|
| [Techie](#techie) | 12 | 36 | Full Recharge |
| [Warrior](#warrior) | 14 | 44 | Blood Rage |
| [Nimble](#nimble) | 12 | 36 | Light as a Feather |

## Techie

[View the Techie tree](tech-tree.png)

Wear the matching gear to activate a talent. Your belt upgrades all tech charges. Swapping gear pauses the affected talents and preserves their ranks.

| Spent | Talent | Ranks | Requires one rank in | Equipment | Effect by rank |
|---:|---|---:|---|---|---|
| 0 | [Quick Charge](tech/quick-charge.png) | 5 | — | Belt | Cut recharge time for all tech abilities by **5 / 10 / 15 / 20 / 25%**. |
| 0 | [Borrowed Eyes](tech/borrowed-eyes.png) | 3 | — | Lens | See through a guard’s eyes and mark its visible crewmates for **4 / 6 / 8 s**. |
| 0 | [Skyhook](tech/skyhook.png) | 3 | — | Bracers | Grapple a roof edge within **12 / 18 / 24 m**. Release into a glide without losing speed. |
| 5 | [Salvager](tech/weapon-pickup.png) | 1 | Quick Charge or Skyhook | Bracers | Pick up and wield weapons dropped by fallen enemies. |
| 5 | [Afterimage](tech/afterimage.png) | 3 | Borrowed Eyes | Lens | See guards through cover for **2 / 4 / 6 s** after losing sight of them. |
| 10 | [Spare Cells](tech/extra-utility-charge.png) | 3 | Salvager | Belt | Each tech ability can store **1 / 2 / 3** extra charges. |
| 10 | [Jammer](tech/jammer.png) | 3 | Afterimage | Lens | Delay a guard’s alert to its crew by **1 / 2 / 3 s**. |
| 10 | [Spare Rounds](tech/spare-rounds.png) | 3 | Salvager | Bracers | Salvaged weapons come with **25 / 50 / 75%** more ammo. |
| 16 | [Pack Mule](tech/pack-mule.png) | 5 | Spare Cells | Belt | Increase carrying capacity by **10 / 20 / 30 / 40 / 50%**. |
| 16 | [Blackout](tech/blackout.png) | 3 | Jammer | Belt or lens | Opening the wingsuit breaks tracking for **1 / 2 / 3 s**. Cooldown is **15 s**. |
| 16 | [Disruptor](tech/disruptor.png) | 3 | Spare Rounds | Bracers | A salvaged weapon’s first hit jams the target’s gun for **1 / 2 / 3 s**. |
| 24 | [Full Recharge](tech/full-recharge.png) | 1 | Pack Mule or Blackout or Disruptor | Belt | When every tech ability runs out of charges, instantly refill them all. Cooldown is **60 s**. |

Fey can equip grip bracers, a scout lens and a utility belt together. The active tech powers each spend one charge per use. The belt modifies all of them. Removing equipment leaves points and prerequisites intact.

**A rooftop approach.** Use Borrowed Eyes on a sentry facing its crew. The guards it sees stay marked even when Fey ducks out of sight. Aim Skyhook at a roof edge, swing past it, then release into a glide at the same speed. If that grapple spends the last charge across all equipped powers, Full Recharge restores every charge, including the extras from Spare Cells.

## Warrior

[View the Warrior tree](combat-tree.png)

Start with Might, then choose archery, executions or survival. Long Reach and Chain Execution each lead to Midair Execution. All three paths lead to Blood Rage.

| Spent | Talent | Ranks | Requires one rank in | Effect by rank |
|---:|---|---:|---|---|
| 0 | [Might](combat/power.png) | 5 | — | Increase all damage dealt by **5 / 10 / 15 / 20 / 25%**. |
| 1 | [Critical Shot](combat/critical-shot.png) | 1 | Might | Bow shots have a **15%** chance to deal **double damage**. |
| 1 | [Vitality](combat/max-health.png) | 5 | Might | Raise maximum health by **10 / 20 / 30 / 40 / 50%**. |
| 5 | [Execution](combat/execution.png) | 1 | Might | Unlock executions against marked enemies on the ground. |
| 5 | [Quick Draw](combat/quick-draw.png) | 3 | Critical Shot | Reduce time between bow shots by **10 / 20 / 30%**. |
| 5 | [Iron Skin](combat/iron-skin.png) | 3 | Vitality | Below half health, take **10 / 20 / 30%** less damage from enemy bolts. |
| 6 | [Long Reach](combat/long-reach.png) | 5 | Execution | Add **10 / 20 / 30 / 40 / 50 m** to execution range, including each leap in a chain. |
| 6 | [Chain Execution](combat/triple-execution.png) | 5 | Execution | Add **1 / 2 / 3 / 4 / 5** follow-ups to the first execution, for up to **6 targets**. |
| 6 | [Pinning Shot](combat/pinning-shot.png) | 3 | Quick Draw | A body shot holds a grounded guard in place for **0.5 / 1 / 1.5 s**. |
| 14 | [Midair Execution](combat/midair-execution.png) | 1 | Long Reach or Chain Execution | Execute a marked airborne enemy while Fey is in flight. |
| 14 | [Dead Calm](combat/dead-calm.png) | 3 | Pinning Shot or Long Reach | Aim without draining stamina for **2 / 4 / 6 s** after a headshot or execution. |
| 14 | [Deflection](combat/deflection.png) | 3 | Iron Skin or Chain Execution | A jump kick reflects incoming bolts for **0.3 / 0.5 / 0.7 s**. |
| 16 | [Replenish](combat/life-steal.png) | 5 | Chain Execution or Midair Execution | Each execution restores **10 / 20 / 30 / 40 / 50%** of max health and max stamina. |
| 24 | [Blood Rage](combat/blood-rage.png) | 1 | Replenish or Dead Calm or Deflection | Below **20% health**, take **95% less damage** and deal **100% more damage**. |

**Three routes to Blood Rage.** Invest in archery through Dead Calm, executions through Replenish, or survival through Deflection. Long Reach and Chain Execution are siblings. Either leads to Midair Execution, and Chain Execution also leads straight to Replenish.

**Range and recovery.** Long Reach adds to the normal execution range. For a chain leap with an 8 m base, the five ranks give 18, 28, 38, 48 and 58 m. The first kill counts toward the chain limit. Replenish restores a percentage of each full bar after every successful execution, capped at that bar’s maximum.

**Blood Rage.** The effect lasts while current health is strictly below 20% of current max health. At 150 max HP, it activates below 30 HP and ends upon reaching 30 HP. Replenish can end it mid-chain. At full ranks, Iron Skin and Blood Rage together leave 3.5% of incoming bolt damage under a multiplicative stacking rule.

## Nimble

[View the Nimble tree](mobility-tree.png)

Sprint, sneak or ride faster. Leap from walls and recover stamina in flight. Travel below half your carrying capacity to halve stamina drain.

| Spent | Talent | Ranks | Requires one rank in | Effect by rank |
|---:|---|---:|---|---|
| 0 | [Endurance](mobility/endurance.png) | 5 | — | Reduce all stamina drain by **5 / 10 / 15 / 20 / 25%**. |
| 0 | [Thermal Lift](mobility/thermal-lift.png) | 3 | — | Gain **10 / 20 / 30%** more upward speed inside updrafts. |
| 3 | [Swift Feet](mobility/sprint-speed.png) | 5 | Endurance | Increase max sprint, sneak and mount speeds by **5 / 10 / 15 / 20 / 25%**. |
| 5 | [Wall Leap](mobility/wall-leap.png) | 1 | Swift Feet | Jump while climbing, either along the wall or away from it. |
| 5 | [Long Glide](mobility/long-glide.png) | 3 | Thermal Lift | Glide **5 / 10 / 15%** farther per metre of altitude lost in still air. |
| 10 | [Quick Strikes](mobility/attack-speed.png) | 5 | Wall Leap | Increase attack speed by **5 / 10 / 15 / 20 / 25%**. |
| 10 | [High Hold](mobility/high-hold.png) | 3 | Wall Leap | Extend climbing leaps from 1.8 m to **2 / 2.2 / 2.4 m**. |
| 12 | [Air Recovery](mobility/catch-breath.png) | 1 | Quick Strikes or Long Glide | Allow stamina to recover in flight at **4%** of the bar per second. |
| 16 | [Soft Landing](mobility/soft-landing.png) | 5 | Air Recovery | Raise safe landing speeds and reduce impact damage, both by **5 / 10 / 15 / 20 / 25%**. |
| 16 | [Wall Catch](mobility/wall-catch.png) | 2 | Long Glide | Grab a wall from flight at up to **130 / 150 km/h**, up from 108 km/h. |
| 16 | [Vault](mobility/vault.png) | 2 | High Hold | Vault over a ledge and sprint without spending stamina for **3 / 6 s**. |
| 24 | [Light as a Feather](mobility/reduced-stamina-cost.png) | 1 | Soft Landing or Wall Catch or Vault | Carry less than **50%** of your capacity to reduce stamina drain by **50%**. |

**Travel weight.** Count equipped and carried gear against current carrying capacity, including Pack Mule. With a base capacity of 100 and Pack Mule at rank 5, the limit is 150. Light as a Feather then applies below 75 units and turns off at 75.

**Stamina.** Endurance applies to movement, climbing, aiming, attacks and executions. Light as a Feather halves the remaining cost. A 16% execution costs 12% with Endurance at rank 5, then 6% below half weight with Light as a Feather. Air Recovery uses the existing in-flight regeneration rate when Fey is free to recover.

## Rooftop Hunter at level 50

[View the 49-point build](rooftop-hunter.png)

Mark the crew for six seconds with Borrowed Eyes. Hook a ledge within 12 m, release into a glide and start a chain of up to six executions. Each leap reaches 18 m. Each execution costs 12% stamina and restores 50% of each bar on success.

| Levels | Points | Purchase order |
|---|---:|---|
| 2–26 | 25 Warrior | Might 5, Critical Shot 1, Vitality 5, Execution 1, Long Reach 1, Chain Execution 5, Midair Execution 1, Replenish 5, Blood Rage 1 |
| 27–39 | 13 Nimble | Endurance 5, Swift Feet 4, Wall Leap 1, Quick Strikes 2, Air Recovery 1 |
| 40–50 | 11 Techie | Quick Charge 5, Salvager 1, Borrowed Eyes 2, Afterimage 1, Skyhook 1, Spare Cells 1 |

### Two alternative ways to spend 25 Warrior points

Each option can replace the Warrior allocation above while keeping the other 24 points intact.

| Play style | Purchase order |
|---|---|
| Bow and survival | Might 5, Critical Shot 1, Vitality 5, Quick Draw 3, Pinning Shot 3, Dead Calm 2, Iron Skin 3, Deflection 2, Blood Rage 1 |
| Execution specialist | Might 5, Execution 1, Long Reach 5, Chain Execution 5, Midair Execution 1, Replenish 5, Dead Calm 2, Blood Rage 1 |

## Proposed tuning

- **Techie.** Borrowed Eyes marks targets for 4 / 6 / 8 seconds. Skyhook reaches 12 / 18 / 24 metres. Both take three ranks. Full Recharge checks the combined pool and can trigger once a minute.
- **Warrior.** Critical Shot uses a 15% chance of double damage. The bonus from Blood Rage doubles the result after Might. Damage reductions multiply.
- **Nimble.** Quick Strikes uses five ranks of 5% attack speed. Soft Landing raises both safe touchdown speed limits and reduces physics damage from falls and collisions by 5% per rank. Air Recovery is a one-rank unlock at 4% per second.
- **Progression.** The point gates, equipment requirements and balance values are proposals for playtesting. Standalone unlocks and final talents each cost one point.
