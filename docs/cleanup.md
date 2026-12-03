# Cleaning up trained splat scenes

Painting splats as strokes makes artefacts that are invisible in a normal 3DGS render very visible:

- **Faint splats get solid.** A Gaussian with 10% opacity is a barely-there smudge, but stroke rendering gives it a stroke-sized area of paint.
- **Strokes are bigger than Gaussians.** Strokes are stretched to a minimum aspect ratio and get ragged edges, so a splat spills past where its Gaussian would have faded out.
- **Sky "bleeds" onto silhouettes.** The trainer places faint, sky-coloured splats right at object edges (sky seen past a roof from some training camera). In the train scan, the sky-coloured splats along the roof line sit at the same depth as the train (median 5.2 vs 5.0) with a median opacity of 0.14. As strokes they paint a white haze over the roof.

## What sploot does (`cleanupSplats`, run by `viewer.load()`)

It needs only the splats: no training cameras, images or segmentation model. It runs in a Web Worker and takes about 0.35 s for the 1M-splat train scan.

1. **Opacity floor:** splats under `minOpacity` (default 0.02) are dropped. In the train scan that is 21% of splats.
2. **Background shell:** splits off the far surroundings.
   - Robust centre = per-axis median of the splats.
   - The threshold is an Otsu split of the opacity-weighted histogram of log distance from that centre, i.e. the valley between "the scene" and "the surroundings".
   - Everything beyond it is background: about 12% of the train scan (sky, distant trees, far ground).
   - Only when there is a shell: the far side must sit at least 4× as far out as the near side on average (opacity-weighted, in log distance). Outdoor scans with sky put it 11-17× out; an object scan (a figurine on a phone, nothing around it) splits itself at 2-2.4×, and Otsu would have called most of the object background. Without a shell there's no background, no sky palette (so no bleed), and the floater grid spans the whole scene (all but its farthest 0.5% of opacity).
3. **Sky bleed:** a faint splat (opacity under 0.5) inside the scene counts as bleed when all three hold:
   - its colour is almost exactly one of 8 background colours (k-means on the background splats),
   - it is clearly unlike the opacity-weighted average of the solid splats in its 3×3×3 grid neighbourhood,
   - it is brighter than them.

   The `bleed` option (0–1) loosens all three thresholds at once. Requiring all three keeps the train's blue-grey paint, which is close to sky colours, out of it.
4. **Floaters,** by one of six methods (`floaterMethod`; see [Floater methods](#floater-methods) for how they compare):
   - `components` (default): connected components of the occupancy grid (the idea behind splat-transform's `--filter-cluster`). A grid cell is occupied when the splats covering it hold at least 0.5 total opacity: a splat counts in every cell its 1σ ellipsoid reaches (up to 8 cells either side of its centre), not only the one holding its centre, so a wall or floor made of a few big splats is as solid as one made of many small ones; 26-connected occupied cells form pieces; pieces lighter than `floaterSize` (default 1%) of the largest piece are floaters. A splat stays if its cell, or a neighbouring cell, belongs to a kept piece. It catches clumps of floaters that hold each other up, and opaque floaters. On the bicycle scan it finds about 67k floaters (the old neighbour test found 2.9k of 6.1M splats).
   - `local`: local density, in the spirit of the local outlier factor ([LOF](https://en.wikipedia.org/wiki/Local_outlier_factor)). Each splat's density is how much Gaussian there is around it: opacity × size³ summed over it and its 10 nearest neighbours, over the cube of the distance to the farthest of them (or of the splat's own 2σ reach, if that's bigger). A splat's size is √(largest × middle scale), the radius of the disc it spans, so flat splats on a surface count for the area they cover. That is compared with the typical (geometric mean) density over the 3×3×3 regions around it (regions are 1/32 of the core radius). A see-through splat (under 0.5 opacity) whose density is below `floaterDensity` (default 5%) of its surroundings' is a floater. Opaque splats are exempt: one with sparse neighbours is a big flat piece of a real surface (sand, a wall), and opaque clumps afloat are `components`' to find.
   - `combined`: `components`, then `local` on what's left.
   - `support`: splat-transform's `--filter-floaters` on the CPU. Every splat's density (opacity × Gaussian falloff at the point of each voxel nearest its centre, out to 3σ) is summed into a sparse voxel grid three times the median splat's largest axis; a voxel is solid when 1 − e^−density reaches `floaterSupport` (default 0.1). A splat stays if its centre is in a solid voxel or it adds at least 1/255 to one.
   - `statistical`: statistical outlier removal as in PCL / Open3D: mean distance to the 20 nearest neighbours, floater past the scene's mean + `floaterStd` (default 2) standard deviations.
   - `radius`: radius outlier removal as in PCL / Open3D: fewer than 8 others within `floaterRadius` (default 3) times the scene's typical spacing (the median distance to the 8th neighbour).

   The neighbour searches run on a stack of sparse hash grids, the cell doubling per level (finest 1/1024 of the core radius), so a query starts fine and climbs until its 3×3×3 cells hold enough splats.
5. **Layered drawing:** background and bleed splats go in a back layer.
   - The depth sort draws the back layer first (far to near), then everything else (far to near), so foreground strokes always paint over sky.
   - When the camera is outside the scene's core sphere, back-layer splats between the camera and the core are not drawn at all: the near side of the sky dome is cut away, like the open front of a dollhouse.

Floaters are dropped by default (`floaters: 'remove'`); `floaters: 'background'` puts them in the back layer instead and `'keep'` leaves them. Bleed can be dropped too (`bleedMode: 'remove'`). `viewer.setCleanup(false | options)` re-runs or disables the cleanup on the loaded scene.

## Floater methods

Measured December 2026 on the demo's scenes at about 1.2M splats each (M5 Pro, in the worker), at each scene's opening view and, for Ginkgo, the path view with a haze column over the ground:

| Scene | components | local | combined | support | statistical | radius |
| --- | --- | --- | --- | --- | --- | --- |
| Ginkgo tree | 0.35%, 0.13 s | 0.39%, 1.8 s | 0.72%, 1.8 s | 0.55%, 3.1 s | 4.8%, 2.2 s | 13.8%, 1.1 s |
| Train yard | 1.8%, 0.4 s | 1.0%, 3.0 s | 2.7%, 2.8 s | 1.1%, 1.2 s | 1.9%, 4.6 s | 7.4%, 1.9 s |
| Calico Tanks | 3.4%, 0.3 s | 0.02%, 3.7 s | 3.5%, 3.3 s | 0.2%, 1.9 s | 1.2%, 4.0 s | 8.2%, 1.2 s |
| Ko Yao Yai beach | 3.1%, 0.3 s | 0.45%, 1.7 s | 3.5%, 1.6 s | 0.34%, 4.5 s | 2.1%, 2.1 s | 9.8%, 0.9 s |
| Jerash | 0.21%, 0.13 s | 0.03%, 0.7 s | 0.24%, 0.7 s | 0.01%, 0.7 s | 0.3%, 0.9 s | 1.0%, 0.5 s |

(Shares of splats dropped as floaters, and cleanup time, at the defaults. Measured before `components` and `local` counted splats by size; see below.)

### Counting splats by size

Until December 2026 both `components` and `local` counted each splat once, at its centre, whatever its size: a cell's opacity was that of the splats whose centres were in it, and `local` density came from the spacing between centres. Big splats have far-apart centres, so a wall, floor or coat made of big splats looked sparse and was cut away. On SuperSplat scene 7bc46213 (a palace room, 1M splats), `components` removed 26k splats with a median size 9× the scene's, washing out the floor tiles, a wall and the ceiling; on splatmania's Cyborg girl it took patches of her coat. Counting each splat over the space it covers, it removes 12k on the palace and 627 (from 8.5k) on Cyborg, with nothing visible lost, and still clears the haze in front of the train. It costs about a third of a second more on a 1M-splat scene.

`local`, by size, now flags splats of typical size in empty space instead of big ones, and leaves the beach's sand alone: the old measure flagged many of the big faint splats it's made of, the new one none. It is stricter per splat, so its default rose from 1.5% to 5%: Ginkgo 4.0k (4.7k before), beach 4.3k (5.3k), train 17k (10k), palace 3.9k (15k). It leaves a little more of Ginkgo's faint canopy haze than before.

What the pictures showed:

- **components** clears the big haze in front of the train, but leaves Ginkgo's haze column, which touches the ground and so joins the main piece (its cells are 0.9 m across there).
- **local** (before it counted splats by size) clears Ginkgo's haze (one faint wisp is left at the default 1.5%) and leaves the far wall, houses and hedge. Alone it misses the train's haze: a dense clump looks normal from inside. Before opaque splats were exempt it also took big, solid sand splats on the beach, and at 3.7% (spacing 3× the typical) it still cuts holes in the sand where it's made of big faint splats; at 1.5% it doesn't.
- **combined** gets both, and looked the same as `components` on Calico and Jerash, which have few floaters.
- **support** catches only very faint splats: any splat over about 0.1 opacity makes its own voxel solid, so it changed nothing visible.
- **statistical** and **radius** use one threshold for the whole scene, but splats thin out with distance from the capture: on Ginkgo they took the far wall and houses (radius most of the background) along with some of the haze.

## Survey of other approaches

A short survey of post-hoc cleanup for trained 3DGS scenes, November 2026. Links come from a literature search; papers marked † were not checked beyond their abstracts.

### Work on the splats alone (practical in a browser)

- **Attribute filters:** drop NaNs, near-zero opacity, extreme scale or anisotropy.
  - PlayCanvas [splat-transform](https://github.com/playcanvas/splat-transform) exposes these as `--filter-nan` and `-V column,op,value`.
  - Caveat: opacity-only thresholds also delete thin structures such as wires.
- **Voxel / connected-component filters:**
  - splat-transform `--filter-floaters` voxelises the scene and removes splats that don't contribute to any solid voxel.
  - `--filter-cluster` keeps only the connected component containing a seed point.
  - sploot's `components` test is the second, keeping every large piece instead of one seeded piece; `support` is the first.
- **Statistical and radius outlier removal** ([Open3D](https://www.open3d.org/docs/release/tutorial/geometry/pointcloud_outlier_removal.html), PCL): classic point-cloud filters, sploot's `statistical` and `radius`. Affordable, but they miss tight clumps of floaters, and one scene-wide threshold also takes far, naturally sparse parts.
- **Local outlier factor** ([Breunig et al. 2000](https://dl.acm.org/doi/10.1145/342009.335388)): density against the neighbours' own, so sparse far parts aren't outliers; sploot's `local` is a region-based version of it.
- **Distance-shell sky split:** outdoor 3DGS methods model the sky as splats on a far sphere.
  - [WildGaussians](https://arxiv.org/abs/2407.08447) sets the scene radius to the 97th-percentile distance from the centre.
  - [Hierarchical 3DGS](https://arxiv.org/abs/2406.12080) uses a skybox of splats at 10× the scene diameter.
  - sploot picks the radius from the data (Otsu) instead of a fixed percentile.
- **Merging / level of detail** (sploot's `simplifySplats` is the one-pass grid version of this):
  - splat-transform `--decimate`: mass-preserving pairwise merges.
  - NanoGS†: training-free moment-matching merges.
  - Runnalls-style Gaussian mixture reduction.

  These are relevant to "merge similar blotches", but probably too slow to run interactively on 1M splats.

### Need training cameras (score) and usually images (fine-tune)

- **Contribution pruning:** score each splat by how much it contributes across the training views, prune the low scorers, then fine-tune.
  - [LightGaussian](https://arxiv.org/abs/2311.17245): global significance.
  - [PUP-3DGS](https://arxiv.org/abs/2406.10219): Fisher sensitivity.
  - [Mini-Splatting](https://arxiv.org/abs/2403.14166), [EfficientGS](https://arxiv.org/abs/2404.12777), [Taming 3DGS](https://arxiv.org/abs/2406.15643).

  The scoring could be approximated with virtual cameras; the fine-tune can't be done without images.
- **Multi-view masks:** Clean-GS† keeps splats whose centres fall inside object masks in at least 2 of 3 views. TIDI-GS† and GVGS† use cross-view visibility as a training-time term. The search found no published post-hoc check that uses only virtual cameras.

### Need images and a segmentation model

- [Gaussian Grouping](https://arxiv.org/abs/2312.00732), [SAGA](https://arxiv.org/abs/2312.00860), [Feature 3DGS](https://arxiv.org/abs/2312.03203) and [GaussianCut](https://arxiv.org/abs/2411.07555) segment splats by lifting 2D masks or features into 3D.
- Sky-specific models such as [Street Gaussians](https://arxiv.org/abs/2401.01339) (cubemap sky) are trained with the scene.

## Possible next steps

- **Virtual-camera contribution score:** render 16–64 orbit views and accumulate each splat's peak blend weight; prune splats that never matter (LightGaussian's score without the fine-tune).
- **Hemisphere prior for sky:** with a known up axis, treat background splats above the horizon as sky and below it as ground, and give the bleed test a sky-only palette.
