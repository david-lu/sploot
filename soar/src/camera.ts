import type { Vector3 } from 'three';
import { floorBelow, type Vec3, type World } from './world';

const FLOOR_CLEARANCE = 0.4, CAMERA_RADIUS = 0.3;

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
  // If she's pressed up against a wall, the sphere may already overlap it.
  if (hit?.fraction === 0) hit = world.solid.sweep(from, to, 0.05);
  if (hit && hit.fraction > 0) eye.lerp(target, 1 - hit.fraction);
}
