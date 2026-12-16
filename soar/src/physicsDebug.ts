import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Vec3 } from './world';

/** Draw only active colliders near the player. Distant crew roofs can
 * already be loaded, and disabled building meshes stay in Rapier's cache. */
export class PhysicsDebug extends THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> {
  private readonly nearby = new Set<number>();
  private readonly centre = new THREE.Vector3();
  private readonly reach = new THREE.Vector3(160, 160, 160);

  constructor() {
    super(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
      color: new THREE.Color(.01, 1.4, 1.1), transparent: true, opacity: .8, depthWrite: false,
    }));
    this.name = 'Nearby physics objects';
    this.frustumCulled = false;
    // Bias lines slightly toward the eye so they clear their own surface
    // while remaining hidden behind nearer walls.
    this.material.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        mvPosition.xyz *= 1.0 - min(0.04, 4.0 / max(0.01, -mvPosition.z));
        gl_Position = projectionMatrix * mvPosition;
      `);
    };
  }

  update(world: RAPIER.World, at: Vec3) {
    this.nearby.clear();
    world.collidersWithAabbIntersectingAabb(this.centre.fromArray(at), this.reach, collider => {
      if (collider.isEnabled()) this.nearby.add(collider.handle);
      return true;
    });
    const { vertices } = world.debugRender(undefined, c => this.nearby.has(c.handle));
    let position = this.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!position || position.array.length < vertices.length) {
      this.geometry.dispose();
      const capacity = THREE.MathUtils.ceilPowerOfTwo(Math.max(1, vertices.length / 3));
      position = new THREE.BufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute('position', position);
    }
    position.set(vertices);
    position.needsUpdate = true;
    this.geometry.setDrawRange(0, vertices.length / 3);
  }
}
