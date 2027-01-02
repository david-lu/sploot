import * as THREE from 'three';
import { ShaderPass } from 'postprocessing';

// Cloud rays to a side of each cell.
const CELL = 4;
// Cells around each cell that its distance speaks for. At least 12 rays then
// lie between a skipped ray and the nearest place that could show its cloud.
// The cloud brush reaches up to 10 of them, the stroke guide up to 4.
const RIM = 3;

const vertexShader = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

/** How far the nearby walls reach around each part of the picture, in metres.
 * Every ray around a cell must end at a wall, or the distance is zero and
 * nothing in it can be skipped. The world pass clears the walls buried behind
 * opaque clouds while it still has four samples of each, so the clouds have to
 * come first, and the walls are drawn here once more by distance alone. */
export class WallCover {
  private readonly walls = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, format: THREE.RedFormat, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter,
  });
  private readonly cells = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, format: THREE.RedFormat, depthBuffer: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter,
  });
  private readonly spread = this.cells.clone();
  private readonly farthest = pass(this.walls.texture, /* glsl */ `
    ivec2 from = ${CELL} * ivec2(gl_FragCoord.xy);
    for (int y = 0; y < ${CELL}; ++y) for (int x = 0; x < ${CELL}; ++x) {
      float wall = texelFetch(tFrom, min(from + ivec2(x, y), last), 0).r;`);
  private readonly around = pass(this.cells.texture, /* glsl */ `
    ivec2 at = ivec2(gl_FragCoord.xy);
    for (int y = -${RIM}; y <= ${RIM}; ++y) for (int x = -${RIM}; x <= ${RIM}; ++x) {
      float wall = texelFetch(tFrom, clamp(at + ivec2(x, y), ivec2(0), last), 0).r;`);
  get texture() { return this.spread.texture; }

  render(renderer: THREE.WebGLRenderer, nearWalls: THREE.Object3D, camera: THREE.Camera, width: number, height: number) {
    this.walls.setSize(width, height);
    this.cells.setSize(Math.ceil(width / CELL), Math.ceil(height / CELL));
    this.spread.setSize(this.cells.width, this.cells.height);
    renderer.setRenderTarget(this.walls);
    renderer.clear(true, true, false);
    renderer.render(nearWalls, camera);
    for (const [pass, target] of [[this.farthest, this.cells], [this.around, this.spread]] as const) {
      renderer.setRenderTarget(target);
      renderer.clear(true, false, false);
      pass.render(renderer, null, target);
    }
  }

  dispose() {
    for (const thing of [this.walls, this.cells, this.spread, this.farthest, this.around]) thing.dispose();
  }
}

function pass(from: THREE.Texture, each: string) {
  return new ShaderPass(new THREE.ShaderMaterial({
    name: 'WallCover', depthWrite: false, depthTest: false, vertexShader, uniforms: { tFrom: { value: from } },
    fragmentShader: /* glsl */ `
      uniform highp sampler2D tFrom;
      void main() {
        gl_FragColor = vec4(0.);
        ivec2 last = textureSize(tFrom, 0) - 1;
        float most = 0.;
        ${each}
          if (wall <= 0.) return;
          most = max(most, wall);
        }
        gl_FragColor.r = most;
      }`,
  }));
}

/** The farthest wall around a ray, or a great distance where one is missing. */
export const WALL_COVER_GLSL = /* glsl */ `
  uniform highp sampler2D tWallCover;
  uniform bool wallsKnown;
  float wallCover() {
    float wall = wallsKnown ? texelFetch(tWallCover, ivec2(gl_FragCoord.xy) / ${CELL}, 0).r : 0.;
    return wall > 0. ? 1.003 * wall : 1e9;
  }
`;
