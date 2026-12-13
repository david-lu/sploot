import type { Vector3 } from 'three';
import { floorBelow, type Vec3, type World } from './world';

const FLOOR_CLEARANCE = 0.4, CAMERA_RADIUS = 0.3;

/** Follow the jump with the same easing as the eye. Otherwise every change
 * in vertical speed pitches the view, especially when the eye is pinned
 * under a ceiling. Keep her in frame on long drops and reset on teleports. */
export function chaseAimHeight(previous: number, height: number, follow: number) {
  const gap = height - previous;
  if (Math.abs(gap) > 1) return height;
  return height - Math.max(-0.25, Math.min(0.25, gap * (1 - follow)));
}

/** Correct the eased position itself, so the next frame also starts clear. */
export function keepCameraClear(world: World, target: Vector3, eye: Vector3, feet?: number) {
  // A fast tilt can put the eye a whole storey below the roof. Look down from
  // her height, and keep her footing as a lower bound even out past the edge.
  if (eye.y < target.y + FLOOR_CLEARANCE) {
    let floor = floorBelow(world, eye.x, target.y, eye.z);
    // Her feet ease up a step over several frames. The step is already there.
    if (feet !== undefined) floor = Math.max(floor, feet, floorBelow(world, target.x, target.y, target.z));
    eye.y = Math.max(eye.y, floor + FLOOR_CLEARANCE);
  }

  // A raised lip can still lie between two clear endpoints. Sweep from her
  // every frame so even a single-frame swing stops on the near side.
  if (!world.solid) return;
  const from: Vec3 = [target.x, target.y, target.z], to: Vec3 = [eye.x, eye.y, eye.z];
  let hit = world.solid.sweep(from, to, CAMERA_RADIUS);
  if (!hit) return;

  // At the top of a jump the aim point can be closer to the ceiling than
  // the camera's radius. Find the underside from just below in that case.
  const overhead = hit.fraction === 0
    ? world.solid.sweep([from[0], from[1] - CAMERA_RADIUS, from[2]], from, CAMERA_RADIUS)
    : hit;
  if (overhead && overhead.normal[1] < -0.7 && overhead.point[1] > target.y) {
    // Keep the chase distance by sliding both ends below the ceiling's
    // plane, even on a slope. Don't follow a bevel down through the floor.
    const { point: p, normal: n } = overhead;
    for (const end of [from, to]) {
      const along = (end[0] - p[0]) * n[0] + (end[2] - p[2]) * n[2];
      // Absorb small variations in the contact normal on level triangles.
      const limit = p[1] + (CAMERA_RADIUS + Math.max(0.01, 0.002 - along)) / n[1];
      end[1] = Math.min(end[1], Math.max(target.y - CAMERA_RADIUS, limit));
    }
    // There may still be a wall between her and the lowered eye.
    hit = world.solid.sweep(from, to, CAMERA_RADIUS);
  }
  // If she's pressed up against a wall, the sphere may already overlap it.
  if (hit?.fraction === 0) hit = world.solid.sweep(from, to, 0.05);
  if (hit && hit.fraction > 0) for (let i = 0; i < 3; i++) to[i] = from[i] + (to[i] - from[i]) * hit.fraction;
  eye.set(...to);
}
