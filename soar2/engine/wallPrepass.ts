import * as THREE from 'three';

/** Lay down the depth of the nearby walls before shading any of them. The
 * storeys of one kind share a draw, so the far side of a tower can come
 * before the near side and run the whole concrete shader for nothing.
 * The proxies join the world's own opaque list, ahead of everything else. A
 * render of their own would end by writing out and resolving all four
 * samples of colour, depth and stencil, only for the world to load them. */
export class WallPrepass {
  private readonly group = new THREE.Group();
  private readonly proxies = new Map<THREE.InstancedMesh, THREE.InstancedMesh>();

  private readonly material = new THREE.MeshBasicMaterial({ colorWrite: false });

  constructor(scene: THREE.Scene) {
    this.group.name = 'Soar2 · wall depth';
    this.group.matrixAutoUpdate = this.group.matrixWorldAutoUpdate = false;
    scene.add(this.group);
    this.material.customProgramCacheKey = () => 'soar2:wall-prepass';
    this.material.onBeforeCompile = shader => {
      // Both passes must land on the same depth, sample for sample.
      shader.vertexShader = 'invariant gl_Position;\nattribute vec4 fade;\nvarying vec3 vSpan;\n'
        + shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        vSpan = mvPosition.xyz * (2.0 / projectionMatrix[1][1]);
        // A storey dissolving between LODs leaves holes for the other one.
        if (fade.x < 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`);
      // distantPaint frays the outline from 145 m across the frame. Leave
      // that range out, or its gaps would show nothing behind them. One
      // tower can reach from the camera to the horizon, so cut per pixel.
      shader.fragmentShader = 'varying vec3 vSpan;\n' + shader.fragmentShader
        .replace('void main() {', 'void main() {\n  if (dot(vSpan, vSpan) > 140.0 * 140.0) discard;');
    };
  }

  update(walls: readonly THREE.InstancedMesh[], enabled: boolean) {
    this.group.visible = enabled;
    if (!enabled) return;
    for (const wall of walls) {
      let proxy = this.proxies.get(wall);
      const on = wall.visible && wall.count > 0;
      if (on && !proxy) this.proxies.set(wall, proxy = this.add(wall));
      if (!proxy) continue;
      proxy.visible = on;
      if (!on) continue;
      proxy.count = wall.count;
      proxy.instanceMatrix = wall.instanceMatrix;
      proxy.matrixWorld.copy(wall.matrixWorld);
    }
  }

  private add(wall: THREE.InstancedMesh) {
    const { geometry } = wall;
    const proxy = new THREE.InstancedMesh(geometry, this.material, 0);
    proxy.frustumCulled = false;
    proxy.matrixAutoUpdate = proxy.matrixWorldAutoUpdate = false;
    proxy.renderOrder = -1e6;
    proxy.raycast = () => {};
    this.group.add(proxy);
    return proxy;
  }
}
