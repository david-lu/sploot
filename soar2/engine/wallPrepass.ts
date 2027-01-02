import * as THREE from 'three';

/** Lay down the depth of the nearby walls before shading any of them. The
 * storeys of one kind share a draw, so the far side of a tower can come
 * before the near side and run the whole concrete shader for nothing.
 * The proxies join the world's own opaque list, ahead of everything else. A
 * render of their own would end by writing out and resolving all four
 * samples of colour, depth and stencil, only for the world to load them.
 *
 * Without a scene the same proxies draw on their own, and write how far they
 * are from the eye in metres. The world's depth is reversed and this one is
 * not. Three keeps the first program it compiles for a material, so each use
 * needs proxies and a material of its own. */
export class WallPrepass {
  readonly group = new THREE.Group();
  private readonly proxies = new Map<THREE.InstancedMesh, THREE.InstancedMesh>();

  // One pixel of slope further back, on top of the bias in the shader.
  private readonly material = new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1 });

  constructor(scene?: THREE.Scene) {
    this.group.name = 'Soar2 · wall depth';
    // Three sorts by the order of the nearest group before anything else.
    this.group.renderOrder = -1e6;
    this.group.matrixAutoUpdate = this.group.matrixWorldAutoUpdate = false;
    scene?.add(this.group);
    // Three remembers the offset but not its sign, which depends on the
    // direction of the depth. Use none here, or the world would get this one.
    this.material.polygonOffset = !!scene;
    this.material.colorWrite = !scene;
    this.material.customProgramCacheKey = () => scene ? 'soar2:wall-prepass' : 'soar2:wall-distance';
    this.material.onBeforeCompile = shader => {
      // Both passes work out the same position, and `invariant` asks for the
      // same bits. Don't depend on it: a wall a rounding error behind its own
      // depth would leave holes. Lay the depth 0.4% further from the eye.
      shader.vertexShader = 'invariant gl_Position;\nattribute vec4 fade;\nvarying vec3 vSpan;\n'
        + shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        vSpan = mvPosition.xyz * (2.0 / projectionMatrix[1][1]);
        #ifdef USE_REVERSED_DEPTH_BUFFER
          gl_Position.z *= 0.996;
        #else
          gl_Position.z += 0.004 * (gl_Position.w - gl_Position.z);
        #endif
        // A storey dissolving between LODs leaves holes for the other one.
        if (fade.x < 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`)
        .replace('#include <logdepthbuf_vertex>', `
        #include <logdepthbuf_vertex>
        #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
          vFragDepth *= 1.004;
        #endif`);
      // distantPaint frays the outline from 145 m across the frame. Leave
      // that range out, or its gaps would show nothing behind them. One
      // tower can reach from the camera to the horizon, so cut per pixel.
      shader.fragmentShader = 'varying vec3 vSpan;\n' + shader.fragmentShader
        .replace('void main() {', 'void main() {\n  if (dot(vSpan, vSpan) > 140.0 * 140.0) discard;');
      if (scene) return;
      shader.vertexShader = shader.vertexShader.replace('varying vec3 vSpan;', 'varying vec3 vSpan, vFromEye;')
        .replace('vSpan = mvPosition', 'vFromEye = mvPosition.xyz;\n        vSpan = mvPosition');
      shader.fragmentShader = shader.fragmentShader.replace('varying vec3 vSpan;', 'varying vec3 vSpan, vFromEye;')
        .replace('#include <dithering_fragment>', 'gl_FragColor = vec4(length(vFromEye), 0.0, 0.0, 1.0);');
    };
  }

  update(walls: readonly THREE.InstancedMesh[], enabled: boolean) {
    this.group.visible = enabled;
    if (!enabled) return;
    for (const proxy of this.proxies.values()) proxy.visible = false;
    for (const wall of walls) {
      let proxy = this.proxies.get(wall);
      if (!wall.visible || !wall.count) continue;
      if (!proxy) this.proxies.set(wall, proxy = this.add(wall));
      proxy.visible = true;
      proxy.geometry = wall.geometry;
      proxy.count = wall.count;
      proxy.instanceMatrix = wall.instanceMatrix;
      proxy.matrixWorld.copy(wall.matrixWorld);
    }
  }

  private add(wall: THREE.InstancedMesh) {
    const proxy = new THREE.InstancedMesh(wall.geometry, this.material, 0);
    proxy.frustumCulled = false;
    proxy.matrixAutoUpdate = proxy.matrixWorldAutoUpdate = false;
    proxy.raycast = () => {};
    this.group.add(proxy);
    return proxy;
  }
}
