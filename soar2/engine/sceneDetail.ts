import type * as THREE from 'three';

/** Materials pick texture detail and fade their finest marks by the size of a
 * pixel. In a scene drawn smaller than the canvas, measure by the canvas's
 * pixels instead, or plaster, moss and cloth would lose a level of paint.
 * The uniform reads zero in a program this has not reached yet, which leaves
 * the derivatives as they are. */
const CANVAS_DERIVATIVES = /* glsl */ `
#define SHADER_SCENE_DETAIL
uniform highp float sceneCoarse;
#define dFdx(p) (dFdx(p) * (1. - sceneCoarse))
#define dFdy(p) (dFdy(p) * (1. - sceneCoarse))
`;

export class SceneDetail {
  private readonly slots = new WeakMap<object, { at: WebGLUniformLocation | null; value: number }>();

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    const gl = renderer.getContext(), source = gl.shaderSource;
    gl.shaderSource = (shader, text) => {
      // Lit meshes only. Full-screen passes take their steps on purpose.
      const header = /#define SHADER_TYPE Mesh(?:Lambert|Standard|Physical|Phong|Toon|Basic)Material\n/;
      if (/\b(?:dFd[xy])\b/.test(text) && text.includes('pc_fragColor') && header.test(text)) {
        text = text.replace(header, line => line + CANVAS_DERIVATIVES);
      }
      source.call(gl, shader, text);
    };
  }

  /** Canvas pixels per scene pixel, as the share of each derivative to drop. */
  set(ratio: number) {
    const coarse = 1 - ratio, gl = this.renderer.getContext();
    for (const program of this.renderer.info.programs ?? []) {
      const handle = program.program as WebGLProgram;
      let slot = this.slots.get(handle);
      if (!slot) {
        // A program still compiling in the background has no uniforms yet.
        if (!(program as unknown as { isReady(): boolean }).isReady()) continue;
        this.slots.set(handle, slot = { at: gl.getUniformLocation(handle, 'sceneCoarse'), value: 0 });
      }
      if (!slot.at || slot.value === coarse) continue;
      (this.renderer.state as unknown as { useProgram(program: WebGLProgram): void }).useProgram(handle);
      gl.uniform1f(slot.at, coarse);
      slot.value = coarse;
    }
  }
}
