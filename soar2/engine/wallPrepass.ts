import * as THREE from 'three';

/** Lay down the depth of the nearby walls before shading any of them. The
 * storeys of one kind share a draw, so the far side of a tower can come
 * before the near side and run the whole concrete shader for nothing. */
export class WallPrepass {
  private readonly scene = new THREE.Scene();
  private readonly proxies = new Map<THREE.InstancedMesh, THREE.InstancedMesh>();

  private readonly material = new THREE.MeshBasicMaterial({ colorWrite: false });

  constructor() {
    this.scene.matrixWorldAutoUpdate = false;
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

  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, walls: readonly THREE.InstancedMesh[]) {
    let any = false;
    for (const wall of walls) {
      let proxy = this.proxies.get(wall);
      const on = wall.visible && wall.count > 0;
      if (on && !proxy) this.proxies.set(wall, proxy = this.add(wall));
      if (!proxy) continue;
      proxy.visible = on;
      if (!on) continue;
      any = true;
      proxy.count = wall.count;
      proxy.instanceMatrix = wall.instanceMatrix;
      proxy.matrixWorld.copy(wall.matrixWorld);
    }
    if (any) renderer.render(this.scene, camera);
  }

  private add(wall: THREE.InstancedMesh) {
    const { geometry } = wall;
    const proxy = new THREE.InstancedMesh(geometry, this.material, 0);
    proxy.frustumCulled = false;
    proxy.matrixAutoUpdate = proxy.matrixWorldAutoUpdate = false;
    this.scene.add(proxy);
    return proxy;
  }
}
