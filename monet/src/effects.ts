/**
 * The character's own colour effects: the same stack as the whole picture's
 * (sploot's `ColorEffect`s: exposure, curves, hue and saturation, tint,
 * posterize…), for her alone. Like the picture's, the stack is baked into
 * one 3D lookup table, but it's applied as her colours are made, in each of
 * her shaders: the painted figure's, her pseudo-splats' and her lines'. So
 * it changes her and nothing behind her, and the picture's own effects
 * still go over the lot after, as an adjustment layer goes over a layer's
 * own effects.
 */
import { bakeEffectsLUT, effectPresets, isIdentity, upgradeEffects, type ColorEffect } from 'sploot';

/** The texture unit the table's on, in each of her programs (none of them uses it otherwise). */
export const GRADE_UNIT = 7;

/** Her effects, for a shader: `grade(c)`, the colour through them (as it is when there are none). */
export const GRADE_GLSL = /* glsl */ `
uniform highp sampler3D uGrade;
uniform float uGradeSize;  // the table's size (0: no effects)
vec3 grade(vec3 c) {
  if (uGradeSize < 2.0) return c;
  return textureLod(uGrade, clamp(c, 0.0, 1.0) * ((uGradeSize - 1.0) / uGradeSize) + 0.5 / uGradeSize, 0.0).rgb;
}
`;

const SIZE = 33;

export class CharacterEffects {
  /** The stack, applied top first (see `set`). Treat as read-only. */
  effects: ColorEffect[] = [];
  get table() { return this.lut; }
  private lut: Uint8Array | null = null;
  private version = 0;
  private gpu = new WeakMap<WebGL2RenderingContext, { tex: WebGLTexture; version: number }>();

  /** The stack, or a name from sploot's `effectPresets`; null clears it. */
  set(effects: ColorEffect[] | string | null) {
    if (effects === null) this.effects = [];
    else if (typeof effects === 'string') {
      const preset = effectPresets[effects];
      if (!preset) throw new Error(`monet: unknown effects preset "${effects}"`);
      this.effects = preset();
    } else this.effects = upgradeEffects(structuredClone(effects));
    this.lut = isIdentity(this.effects) ? null : bakeEffectsLUT(this.effects, SIZE);
    this.version++;
  }

  /** Puts the table on GRADE_UNIT (the active unit left at 0) and gives its size for `uGradeSize` (0: none). */
  bind(gl: WebGL2RenderingContext): number {
    if (!this.lut) return 0;
    let g = this.gpu.get(gl);
    if (!g) {
      const tex = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + GRADE_UNIT);
      gl.bindTexture(gl.TEXTURE_3D, tex);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
      g = { tex, version: -1 };
      this.gpu.set(gl, g);
    }
    gl.activeTexture(gl.TEXTURE0 + GRADE_UNIT);
    gl.bindTexture(gl.TEXTURE_3D, g.tex);
    if (g.version !== this.version) {
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, SIZE, SIZE, SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.lut);
      g.version = this.version;
    }
    gl.activeTexture(gl.TEXTURE0);
    return SIZE;
  }

  /** Each program's `uGrade` pointed at GRADE_UNIT, once after linking. */
  static link(gl: WebGL2RenderingContext, prog: WebGLProgram) {
    const loc = gl.getUniformLocation(prog, 'uGrade');
    if (!loc) return;
    const was = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
    gl.useProgram(prog);
    gl.uniform1i(loc, GRADE_UNIT);
    gl.useProgram(was);
  }
}
