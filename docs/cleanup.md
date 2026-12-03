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
4. **Floaters:** connected components of the occupancy grid (the idea behind splat-transform's `--filter-cluster`).
   - A grid cell is occupied when its splats hold at least 0.5 total opacity.
   - 26-connected occupied cells form pieces. Pieces lighter than `floaterSize` (default 1%) of the largest piece are floaters.
   - A splat stays if its cell, or a neighbouring cell, belongs to a kept piece.

   Unlike a per-splat neighbour test, this also catches clumps of floaters that hold each other up, and opaque floaters. On the bicycle scan it finds about 67k floaters (the old neighbour test found 2.9k of 6.1M splats).
5. **Layered drawing:** background and bleed splats go in a back layer.
   - The depth sort draws the back layer first (far to near), then everything else (far to near), so foreground strokes always paint over sky.
   - When the camera is outside the scene's core sphere, back-layer splats between the camera and the core are not drawn at all: the near side of the sky dome is cut away, like the open front of a dollhouse.

Floaters are dropped by default (`floaters: 'remove'`); `floaters: 'background'` puts them in the back layer instead and `'keep'` leaves them. Bleed can be dropped too (`bleedMode: 'remove'`). `viewer.setCleanup(false | options)` re-runs or disables the cleanup on the loaded scene.

## Survey of other approaches

A short survey of post-hoc cleanup for trained 3DGS scenes, November 2026. Links come from a literature search; papers marked † were not checked beyond their abstracts.

### Work on the splats alone (practical in a browser)

- **Attribute filters:** drop NaNs, near-zero opacity, extreme scale or anisotropy.
  - PlayCanvas [splat-transform](https://github.com/playcanvas/splat-transform) exposes these as `--filter-nan` and `-V column,op,value`.
  - Caveat: opacity-only thresholds also delete thin structures such as wires.
- **Voxel / connected-component filters:**
  - splat-transform `--filter-floaters` voxelises the scene and removes splats that don't contribute to any solid voxel.
  - `--filter-cluster` keeps only the connected component containing a seed point.
  - sploot's floater test is the second, keeping every large piece instead of one seeded piece.
- **Statistical outlier removal** (k-nearest-neighbour distance more than α·σ above the mean) on a hash grid: a classic point-cloud filter. Affordable, but it misses tight clumps of floaters.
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
