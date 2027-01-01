import type { FrameParams, SplatData, SplatSurface, WebGPUPipeline, WebGPUTarget } from '../src';
import { link } from '../src/renderer';
import { stride, type ImageMap, type Model, type Primitive } from './model';
import { Matrix4, Vector3 } from 'three';
import type { MeshOptions } from './sample';
import { composite, vertex, fragment } from './shaders';
import { domeCount, domeWidth, domeHeight } from './lighting';

const sizes = [3, 3, 4, 2, 1, 4];
const offsets = [0, 3, 6, 10, 12, 13];
const layout: GPUVertexBufferLayout = {
  arrayStride: stride * 4,
  attributes: (['float32x3', 'float32x3', 'float32x4', 'float32x2', 'float32', 'float32x4'] as GPUVertexFormat[])
    .map((format, i) => ({ format, shaderLocation: i, offset: offsets[i] * 4 })),
};

// Index with the same token as a stroke, even after sorting, merging,
// creating the far copy or expanding a brush into multiple dabs.
function pointTexture(data: SplatData) {
  const height = Math.max(1, Math.ceil(data.count / 1024));
  const words = new Uint32Array(height * 1024 * 4);
  const floats = new Float32Array(words.buffer);
  for (let i = 0; i < data.count; i++) {
    for (let j = 0; j < 3; j++) floats[i * 4 + j] = data.positions[i * 3 + j];
    words[i * 4 + 3] = data.surfaceIds![i];
  }
  return { words, height };
}

const shadowSize = 2048;
const shadowSpan = 3.6; // every orientation of the normalized model fits

function lighting(o: MeshOptions, f: FrameParams) {
  const yaw = o.azimuth * Math.PI / 180, pitch = o.elevation * Math.PI / 180;
  const eye = new Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)).multiplyScalar(4);
  const lightView = new Matrix4().lookAt(eye, new Vector3(), new Vector3(0, 1, 0)).setPosition(eye).invert();
  const r = shadowSpan / 2;
  const world = new Matrix4().fromArray(f.view).invert().scale(new Vector3(1 / f.proj[0], 1 / f.proj[5], 1));
  return {
    view: lightView.elements,
    projection: new Matrix4().makeOrthographic(-r, r, r, -r, .1, 8).elements,
    world: world.elements,
    ambient: o.light > 0 && o.occlusion > 0 && o.view !== 'lines',
    shadow: o.light > 0 && o.shadows > 0 && o.view !== 'lines' ? o.azimuth + '/' + o.elevation : '',
  };
}

function paintParams(f: FrameParams, o: MeshOptions, sun: ReturnType<typeof lighting>, floor: number) {
  const rgb = parseInt(o.ink.slice(1), 16);
  return {
    uLighting: [o.light, o.shadows, o.gloss, shadowSpan], uLightView: sun.view, uWorld: sun.world,
    uStudio: [o.fill, o.occlusion, o.softness, 2 ** o.exposure],
    uFloor: [floor, o.ground, o.relief],
    uInk: [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, o.outlines || o.view === 'lines' ? o.strength : 0],
    uEdge: [o.width * f.pxScale, o.crease, 2 / (f.height * f.proj[5])],
    uPencil: [o.pressure, o.wobble, o.grain, f.pxScale],
    uBase: o.base, uShow: o.view === 'paint' ? 0 : o.view === 'mesh' ? 1 : 2, uClipPaint: +(o.clip !== 'off'),
  };
}

const material = (p: Primitive) => [...p.wrap, p.cutoff];

function glModel(gl: WebGL2RenderingContext, model: Model) {
  const raster = link(gl, vertex, fragment);
  const screen = link(gl, `#version 300 es
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2. - 1., 0., 1.);
    }`, composite);
  function texture(filter: number) {
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }
  gl.activeTexture(gl.TEXTURE0);
  const images = new Map<ImageMap, WebGLTexture>();
  function upload(map: ImageMap) {
    const { width, height, data } = map;
    let image = images.get(map);
    if (!image) {
      image = texture(gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      images.set(map, image);
    }
    return image;
  }
  const batches = model.primitives.map(part => {
    const maps = [part.map, part.metalRough, part.normalMap].map(upload);
    const vao = gl.createVertexArray(), vertices = gl.createBuffer(), indices = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, part.vertices, gl.STATIC_DRAW);
    sizes.forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride * 4, offsets[i] * 4);
    });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.indices, gl.STATIC_DRAW);
    return { part, vao, vertices, indices, maps };
  });
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  function target(shadow: boolean) {
    const fbo = gl.createFramebuffer(), depth = gl.createRenderbuffer(), tex = texture(gl.NEAREST);
    let w = 0, h = 0;
    return {
      tex,
      bind(width: number, height: number) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        if (w !== width || h !== height) {
          w = width; h = height;
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, shadow ? gl.R32UI : gl.RGBA32UI, w, h, 0,
            shadow ? gl.RED_INTEGER : gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
          gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
          gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        }
        gl.viewport(0, 0, width, height);
        gl.clearBufferuiv(gl.COLOR, 0, [0, 0, 0, 0]);
        gl.clearBufferfv(gl.DEPTH, 0, [1]);
      },
      dispose() {
        gl.deleteTexture(tex);
        gl.deleteRenderbuffer(depth);
        gl.deleteFramebuffer(fbo);
      },
    };
  }
  const hits = target(false), shadow = target(true), dome = target(true), points = texture(gl.NEAREST);
  let last: SplatData | undefined, shadowKey = '', ambientReady = false;
  function rasterize(view: Float32List, proj: Float32List, pass = 0) {
    const { u } = raster;
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniform1i(u.uMap, 0);
    gl.uniform1i(u.uMetalRough, 1);
    gl.uniform1i(u.uNormalMap, 2);
    gl.uniform1i(u.uPass, pass);
    for (const { part, vao, maps } of batches) {
      gl.uniform3fv(u.uMaterial, material(part));
      gl.uniform4fv(u.uFinish, part.finish);
      gl.uniform4fv(u.uDetailWrap, part.detailWrap);
      maps.forEach((map, i) => {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, map);
      });
      gl.bindVertexArray(vao);
      gl.drawElementsInstanced(gl.TRIANGLES, part.indices.length, gl.UNSIGNED_INT, 0, pass === 2 ? domeCount : 1);
    }
    gl.activeTexture(gl.TEXTURE0);
  }
  return {
    draw(f: FrameParams, data: SplatData, o: MeshOptions) {
      gl.activeTexture(gl.TEXTURE0);
      if (data !== last) {
        const { height, words } = pointTexture(data);
        gl.bindTexture(gl.TEXTURE_2D, points);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 1024, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words);
        last = data;
      }
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.useProgram(raster.program);
      const sun = lighting(o, f);
      if (sun.shadow && shadowKey !== sun.shadow) {
        shadow.bind(shadowSize, shadowSize);
        rasterize(sun.view, sun.projection, 1);
        shadowKey = sun.shadow;
      }
      if (sun.ambient && !ambientReady) {
        dome.bind(domeWidth, domeHeight);
        rasterize(sun.view, sun.projection, 2);
        ambientReady = true;
      }
      hits.bind(f.width, f.height);
      rasterize(f.view, f.proj);
      const pixels = hits.tex;
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.disable(gl.DEPTH_TEST);
      return {
        pixels, points,
        composite(paint: WebGLTexture) {
          const a = screen.u, params = paintParams(f, o, sun, model.bounds.min.y);
          gl.useProgram(screen.program);
          gl.uniformMatrix4fv(a.uWorld, false, params.uWorld);
          gl.uniformMatrix4fv(a.uLightView, false, params.uLightView);
          gl.uniform4fv(a.uLighting, params.uLighting);
          gl.uniform4fv(a.uStudio, params.uStudio);
          gl.uniform3fv(a.uFloor, params.uFloor);
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, sun.ambient ? dome.tex : pixels);
          gl.uniform1i(a.uDome, 3);
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, sun.shadow ? shadow.tex : pixels);
          gl.uniform1i(a.uShadow, 2);
          gl.uniform4fv(a.uInk, params.uInk);
          gl.uniform4fv(a.uPencil, params.uPencil);
          gl.uniform3fv(a.uEdge, params.uEdge);
          gl.uniform1f(a.uBase, params.uBase);
          gl.uniform1i(a.uShow, params.uShow);
          gl.uniform1i(a.uClipPaint, params.uClipPaint);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, pixels);
          gl.uniform1i(a.uHits, 1);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, paint);
          gl.uniform1i(a.uPaint, 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        },
      };
    },
    dispose() {
      for (const b of batches) {
        gl.deleteVertexArray(b.vao);
        gl.deleteBuffer(b.vertices);
        gl.deleteBuffer(b.indices);
      }
      for (const image of images.values()) gl.deleteTexture(image);
      gl.deleteTexture(points);
      hits.dispose();
      shadow.dispose();
      dome.dispose();
      gl.deleteProgram(raster.program);
      gl.deleteProgram(screen.program);
    },
  };
}

function gpuModel(device: GPUDevice, model: Model) {
  function buffer(data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage: number) {
    const b = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  }
  function texture(width: number, height: number, format: GPUTextureFormat, data: Uint8Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) {
    const tex = device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: data.byteLength / height }, [width, height]);
    return tex;
  }
  const images = new Map<ImageMap, GPUTexture>();
  function upload(map: ImageMap) {
    if (!images.has(map)) images.set(map, texture(map.width, map.height, 'rgba8unorm', map.data));
    return images.get(map)!.createView();
  }
  const batches = model.primitives.map(part => {
    return {
      part, vertices: buffer(part.vertices, GPUBufferUsage.VERTEX), indices: buffer(part.indices, GPUBufferUsage.INDEX),
      maps: { uMap: upload(part.map), uMetalRough: upload(part.metalRough), uNormalMap: upload(part.normalMap) },
    };
  });
  let last: SplatData | undefined, points: GPUTexture;
  let shadowKey = '', lastShadow: GPUTexture | undefined, lastDome: GPUTexture | undefined;
  function rasterize(p: WebGPUPipeline, target: WebGPUTarget, depth: WebGPUTarget, view: ArrayLike<number>, proj: ArrayLike<number>, mode = 0) {
    const pass = p.pass([target], false, depth, true);
    for (const b of batches) {
      const values = { uView: view, uProj: proj, uPass: mode, uMaterial: material(b.part),
        uFinish: b.part.finish, uDetailWrap: b.part.detailWrap };
      p.render('surfaceMap', [target.tex.format], values, b.maps, undefined, 'write', [layout])(pass);
      pass.setVertexBuffer(0, b.vertices);
      pass.setIndexBuffer(b.indices, 'uint32');
      pass.drawIndexed(b.part.indices.length, mode === 2 ? domeCount : 1);
    }
    pass.end();
  }
  return {
    draw(p: WebGPUPipeline, f: FrameParams, data: SplatData, o: MeshOptions) {
      if (last !== data) {
        const { height, words } = pointTexture(data);
        points?.destroy();
        points = texture(1024, height, 'rgba32uint', words);
        last = data;
      }
      const hits = p.target('visible surface', f.width, f.height, 'rgba32uint');
      const depth = p.target('surface depth', f.width, f.height, 'depth24plus');
      const sun = lighting(o, f);
      const shadow = sun.shadow ? p.target('shadow map', shadowSize, shadowSize, 'r32uint') : hits;
      if (sun.shadow && (shadowKey !== sun.shadow || shadow.tex !== lastShadow)) {
        const z = p.target('shadow depth', shadowSize, shadowSize, 'depth24plus');
        rasterize(p, shadow, z, sun.view, sun.projection, 1);
        shadowKey = sun.shadow;
        lastShadow = shadow.tex;
      }
      const dome = sun.ambient ? p.target('ambient visibility', domeWidth, domeHeight, 'r32uint') : hits;
      if (sun.ambient && dome.tex !== lastDome) {
        const z = p.target('ambient depth', domeWidth, domeHeight, 'depth24plus');
        rasterize(p, dome, z, sun.view, sun.projection, 2);
        lastDome = dome.tex;
      }
      rasterize(p, hits, depth, f.view, f.proj);
      return {
        pixels: hits.view, points: points.createView(),
        composite(paint: WebGPUTarget, paper: WebGPUTarget) {
          p.screen('surfacePaint', paper, paintParams(f, o, sun, model.bounds.min.y),
            { uHits: hits.view, uPaint: paint.view, uShadow: shadow.view, uDome: dome.view }, 'over');
        },
      };
    },
    dispose() {
      points?.destroy();
      for (const b of batches) { b.vertices.destroy(); b.indices.destroy(); }
      for (const image of images.values()) image.destroy();
    },
  };
}

export class MeshSurface implements SplatSurface {
  private gl?: ReturnType<typeof glModel>;
  private gpu?: ReturnType<typeof gpuModel>;
  readonly reach: number;
  constructor(readonly model: Model, readonly options: MeshOptions, spacing: number) {
    this.reach = spacing * Math.max(5, 4 * options.size);
  }
  get mode() { return this.options.clip === 'parts' ? 2 : this.options.clip === 'silhouette' ? 1 : 0; }
  webgl(gl: WebGL2RenderingContext, f: FrameParams, data: SplatData) {
    return (this.gl ??= glModel(gl, this.model)).draw(f, data, this.options);
  }
  webgpu(p: WebGPUPipeline, f: FrameParams, data: SplatData) {
    return (this.gpu ??= gpuModel(p.device, this.model)).draw(p, f, data, this.options);
  }
  dispose() {
    this.gl?.dispose();
    this.gpu?.dispose();
    this.gl = this.gpu = undefined;
  }
}
