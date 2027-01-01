import { dabPlan, dabVertex } from './webgpu-dabs.mjs';
import { depthProjection, featherStroke, projectionSources } from './webgpu-projection.mjs';
// Generate WGSL offline. The browser never ships a compiler. Both renderers
// use the same brush equations, rules, scan sampling and character paint.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import init from '@webgpu/glslang';
import * as sploot from '../src/shaders.ts';
import * as mesh from '../mesh/shaders.ts';

const compiler = init();
const temp = mkdtempSync(resolve(tmpdir(), 'sploot-shader-'));
const naga = resolve('node_modules/naga-wasi-cli/bin/naga.mjs');
const read = (file) => readFileSync(file, 'utf8');
// Monet's source modules import browser-only assets. Only read their
// shader literals, substituting the same named includes as the GL build.
const includes = { MAX_TEXTURES: read('monet/src/rig.ts').match(/const MAX_TEXTURES = (\d+)/)[1] };
includes.RANK_TABLE = read('src/layers.ts').match(/const RANK_TABLE = (\d+)/)[1];
includes.COV_SCALE = read('src/pack.ts').match(/const COV_SCALE = (\d+)/)[1];
function shader(file, key) {
  const marker = 'const ' + key + ' = /* glsl */ `';
  const body = read(file === 'layers' ? 'src/layers.ts' : 'monet/src/' + file + '.ts')
    .split(marker)[1]
    ?.split('`')[0];
  if (!body) throw Error('Missing shader ' + key);
  return body
    .replaceAll('${MAX_TEXTURES - 1}', String(includes.MAX_TEXTURES - 1))
    .replaceAll('${RANK_TABLE.toFixed(1)}', includes.RANK_TABLE + '.0')
    .replaceAll('${RANK_TABLE - 1}', String(includes.RANK_TABLE - 1))
    .replaceAll('${COV_SCALE.toFixed(1)}', includes.COV_SCALE + '.0')
    .replace(/\$\{(\w+)\}/g, (_, k) => {
      if (!includes[k]) throw Error('Unknown shader include ' + k);
      return includes[k];
    });
}
for (const [file, key] of [
  ['effects', 'GRADE_GLSL'],
  ['sidelight', 'LIGHT_BLEND_GLSL'],
  ['strokes', 'NOISE'],
  ['strokes', 'EDGE_GLSL'],
])
  includes[key] = shader(file, key);

function translate(src, stage, label) {
  try {
    const binary = compiler.compileGLSL(src, stage, true);
    writeFileSync(temp + '/shader.spv', binary);
    execFileSync(process.execPath, ['--no-warnings', naga, '--keep-coordinate-space', 'shader.spv', 'shader.wgsl'], {
      cwd: temp,
    });
    // Naga elides the return after discard. WGSL still requires it in
    // paint variants whose last branch discards an unused brush family.
    const result = read(temp + '/shader.wgsl').replace(
      /(fn paint\(\) -> vec4<f32> \{[^]*?\n    discard;)\n\}/,
      '$1\n    return vec4f(0);\n}'
    );
    return (
      (stage === 'fragment' ? 'diagnostic(off, derivative_uniformity);\n' : '') + result.replace(/[ \t\r]+$/gm, '')
    );
  } catch (e) {
    console.error(
      label,
      stage,
      src
        .split('\n')
        .map((x, i) => i + 1 + ' ' + x)
        .join('\n')
    );
    throw e;
  }
}

// Each scalar/vector takes one 16-byte lane. This also makes the stride of
// arrays explicit and identical in WGSL, std140, and the JS uniform writer.
function program(label, sources, defines = []) {
  const varyings = new Map(),
    fields = {},
    bindings = {},
    decls = [],
    macros = [];
  let words = 0;
  const bind = (name, decl) => {
    bindings[name] = Object.keys(bindings).length + 1;
    return 'layout(set=0,binding=' + bindings[name] + ') ' + decl + ';\n';
  };
  let resources = '';
  const inputs = Object.entries(sources).map(([stage, text]) => {
    let src = text
      .replace(/unpack8/g, 'unpackColor8')
      .replace(/^#version.*|^precision .*;|\/\/.*$/gm, '')
      .replace(/\b(highp|mediump|lowp)\s+/g, '');
    if (sources.vertex === sploot.strokeVert) src = featherStroke(src, stage);
    if (stage === 'vertex' && defines.includes('S_DABS')) {
      resources += bind('dabIDs', 'readonly buffer Dabs { uint dabIDs[]; }');
      src = dabVertex(src);
    }
    if (defines.includes('S_DABS')) {
      // Dabs can change colour, opacity, size and seed at each step. Retain
      // these values instead of reading the original splat in the fragment.
      // Pack four flat floats together to leave room for the two dab inputs.
      src = src
        .replace(/flat (in|out) float vWhole;/g, 'flat $1 vec4 vStrength;')
        .replace(/flat (in|out) float v(Blur|Gain|Falloff);/g, '')
        .replace(/\bvWhole\b/g, 'vStrength.x')
        .replace(/\bvBlur\b/g, 'vStrength.y')
        .replace(/\bvGain\b/g, 'vStrength.z')
        .replace(/\bvFalloff\b/g, 'vStrength.w');
    }
    if (label === 'gauss' && stage === 'vertex')
      resources += bind('gaussianExtra', 'readonly buffer Extra { uvec2 extra[]; }');
    if (label === 'dabPlan') {
      resources +=
        bind('order', 'readonly buffer Sort { uvec2 order[]; }') +
        bind('visibleCount', 'readonly buffer Visible { uint visibleCount; }') +
        bind('plans', 'buffer Plans { uvec2 plans[]; }') +
        bind('offsets', 'buffer Offsets { uint offsets[]; }');
    } else if (label === 'ellipses') {
      const image = (name, target, format = 'rgba32ui') =>
        bind(name, 'writeonly uniform uimage2D ' + target).replace('layout(', 'layout(' + format + ',');
      resources +=
        image('stroke0', 'axesOut') +
        image('stroke1', 'colorOut') +
        image('history', 'centreOut', 'rg32ui') +
        image('uCovariance', 'covOut') +
        bind('gaussianExtra', 'buffer Extra { uvec2 extra[]; }');
    } else if (label === 'pseudo') {
      // Transform feedback becomes one compute invocation per surface sample.
      resources +=
        bind('samples', 'readonly buffer Points { float point[]; }') +
        bind('bones', 'readonly buffer Bones { uvec4 bone[]; }') +
        bind('weights', 'readonly buffer Weights { vec4 weight[]; }') +
        bind('packed', 'writeonly uniform uimage2D packedSplats').replace('layout(', 'layout(rgba32ui,');
      src =
        'uniform int uBase;\n' +
        src
          .replace(/layout\(location = \d\) in /g, '')
          .replace(/outerProduct\((a\d), (a\d)\)/g, 'mat3($1*$2.x, $1*$2.y, $1*$2.z)')
          .replace(/flat out uvec4/g, 'uvec4')
          .replace('gl_Position = vec4(0.0);', '')
          .replace(/gl_VertexID/g, 'int(gl_GlobalInvocationID.x)')
          .replace('void main()', 'void samplePoint()');
      src += `
layout(local_size_x=128) in;
vec3 read3(int i){return vec3(point[i],point[i+1],point[i+2]);}
void main(){
  int i=int(gl_GlobalInvocationID.x);
  if(i>=uCount)return;
  int k=i*16;
  aPos=read3(k); aNormal=read3(k+3); aTan=read3(k+6);
  aColor=read3(k+9); aUV=read3(k+12); aRand=point[k+15];
  aBones=bone[i]; aWeights=weight[i];
  samplePoint();
  int j=i+uBase;
  ivec2 p=ivec2((j&1023)*2,j>>10);
  imageStore(packedSplats,p,vT0);
  imageStore(packedSplats,p+ivec2(1,0),vT1);
}`;
    } else if (stage === 'compute') {
      // One invocation per splat, including the padding of the last row.
      src = src
        .replace(/layout\(location = \d\) out uvec4/g, 'uvec4')
        .replace(/gl_FragCoord/g, 'vec4(gl_GlobalInvocationID,1.0)')
        .replace(/void main\(\)/, 'void project()');
      resources +=
        bind('stroke0', 'writeonly uniform uimage2D stroke0').replace('layout(', 'layout(rgba32ui,') +
        bind('stroke1', 'writeonly uniform uimage2D stroke1').replace('layout(', 'layout(rgba32ui,') +
        bind('history', 'writeonly uniform uimage2D history').replace('layout(', 'layout(rg32ui,');
      src +=
        '\nlayout(local_size_x=128) in; void main(){ project(); ivec2 p=ivec2(gl_GlobalInvocationID.xy); imageStore(stroke0,p,o0); imageStore(stroke1,p,o1); imageStore(history,p,o2); }';
    }
    if (stage === 'vertex') {
      // Texture row zero stays GL's bottom row until the final presentation.
      src = src
        .replace('void main()', 'void vertexMain()')
        .replace(/gl_VertexID/g, 'gl_VertexIndex')
        .replace(/gl_InstanceID/g, 'gl_InstanceIndex');
      src +=
        '\nvoid main(){vertexMain(); gl_Position.y=-gl_Position.y; gl_Position.z=0.5*(gl_Position.z+gl_Position.w);}';
      if (src.includes('uniform usampler2D uOrder;')) {
        resources +=
          bind('order', 'readonly buffer Sort {uvec2 order[];}') +
          bind('ranges', 'readonly buffer Draws {ivec2 ranges[];}');
        // The indirect packet's baseVertex selects a range. Low nine bits
        // index the quad template, even when the preceding range was empty.
        src = src
          .replace('uniform usampler2D uOrder;', '')
          .replace(/texelFetch\(uOrder,.*?\)\.rg/g, 'order[slot]')
          .replace(/uniform int u(First|Last);/g, '')
          .replace(/\buFirst\b/g, 'ranges[gl_VertexIndex >> 9].x')
          .replace(/\buLast\b/g, 'ranges[gl_VertexIndex >> 9].y')
          .replace(/gl_VertexIndex >> 2\)/g, '(gl_VertexIndex & 511) >> 2)');
      }
    }
    src = src.replace(/^(flat )?(in|out) (\w+) (\w+);/gm, (decl, flat, io, type, name) => {
      const varying = (stage === 'vertex') === (io === 'out');
      if (varying && !varyings.has(name)) varyings.set(name, varyings.size);
      return 'layout(location=' + (varying ? varyings.get(name) : 0) + ') ' + decl;
    });
    src = src.replace(/^uniform (\w+) ([^;]+);/gm, (_, type, vars) => {
      for (const variable of vars.split(',')) {
        const [, name, count] = variable.trim().match(/^(\w+)(?:\[(\d+)\])?$/);
        if (fields[name] || bindings[name]) continue;
        if (type.includes('sampler')) {
          resources += bind(name, 'uniform ' + type.replace('sampler', 'texture') + ' t' + name);
          resources += bind(name + 'Sampler', 'uniform sampler s' + name);
          macros.push('#define ' + name + ' ' + type + '(t' + name + ',s' + name + ')');
        } else {
          const width = Number(type.at(-1)) || 1;
          const matrix = type.startsWith('mat');
          const kind = /^(i|bool)/.test(type) ? 'i' : type.startsWith('u') ? 'u' : 'f';
          fields[name] = [words, width, kind];
          const lane = (kind === 'f' ? '' : kind) + 'vec4';
          decls.push((matrix ? type : lane) + ' p' + name + (count ? '[' + count + ']' : '') + ';');
          const access = 'p' + name + (matrix ? '' : '.' + 'xyzw'.slice(0, width));
          if (!count) macros.push('#define ' + name + ' ' + (type === 'bool' ? '(' + access + ' != 0)' : access));
          words += 4 * (matrix ? width : Number(count) || 1);
        }
      }
      return '';
    });
    return [stage, src];
  });
  const head =
    [
      '#version 450',
      ...defines.map((k) => '#define ' + k),
      resources,
      words ? 'layout(std140,set=0,binding=0) uniform Params { ' + decls.join(' ') + ' };' : '',
      ...macros,
    ].join('\n') + '\n';
  const stages = {};
  for (let [stage, src] of inputs) {
    for (const name of Object.keys(fields)) {
      const re = new RegExp('\\b' + name + '\\[([^\\]]+)\\]', 'g');
      src = src.replace(re, 'p' + name + '[$1].' + 'xyzw'.slice(0, fields[name][1]));
    }
    stages[stage] = translate(head + src, stage, label);
  }
  // GLSL conditionals can leave holes above the WebGPU varying limit.
  if (sources.vertex === sploot.strokeVert) {
    const slots = [...stages.vertex.matchAll(/@location\((\d+)\)/g)].map((m) => m[1]);
    for (const stage in stages)
      stages[stage] = stages[stage].replace(/@location\((\d+)\)/g, (s, n) =>
        slots.includes(n) ? '@location(' + slots.indexOf(n) + ')' : s
      );
  }
  // An auto pipeline layout only has bindings referenced by the entry point.
  // In particular, texelFetch has no sampler.
  for (const [name, id] of Object.entries(bindings)) {
    if (
      !Object.values(stages).some((src) => {
        const symbol = src.split('@binding(' + id + ')')[1]?.match(/var(?:<[^>]*>)? (\w+):/)?.[1];
        return symbol && src.match(new RegExp('\\b' + symbol + '\\b', 'g')).length > 1;
      })
    )
      delete bindings[name];
  }
  return { fields, bindings, words, ...stages };
}

const programs = {};
const full = (name) => (programs[name] = program(name, { fragment: sploot[name + 'Frag'] }));
try {
  programs.project = program('project', { compute: depthProjection(sploot.projectFrag) });
  programs.dabPlan = program('dabPlan', { compute: dabPlan(sploot.strokeVert) });
  const shared = projectionSources(sploot);
  programs.ellipses = program('ellipses', { compute: shared.prepare });
  const gaussian = { vertex: shared.vertex, fragment: sploot.occludeFrag };
  programs.gauss = program('gauss', gaussian, ['OMIT_UNDERPAINT']);
  programs.gaussWhole = program('gauss', gaussian);
  programs.projectShared = program('projectShared', { compute: depthProjection(shared.projection) });
  const styles = [
    'S_PROCEDURAL',
    'S_GAUSS',
    'S_WATERCOLOR',
    'S_CUTOUT',
    'S_PENCIL',
    'S_SCANNED',
    'S_STAMP',
    'T_CUSTOM',
    'M_BLEND',
    'T_ANY',
    'T_DOTS',
    'T_SQUARES',
    'T_LINES',
    'T_CHARCOAL',
    'T_NOISE',
    'M_HALFTONE',
    'M_MULTIPLY',
    'M_MARKS',
  ];
  const variants = {};
  for (const [base, features] of Object.entries({
    scan: ['S_SCANNED', 'T_ANY', 'T_CHARCOAL', 'M_HALFTONE'],
    splat: ['S_GAUSS'],
    paint: styles,
    dabs: [...styles, 'S_DABS', 'S_DUAL', 'S_FINISH'],
  })) {
    for (const slim of base === 'dabs' ? [false] : [false, true]) {
      for (const pixel of base === 'splat' ? [false] : [false, true]) {
        const name = base + (slim ? 'Slim' : '') + (pixel ? 'Pixel' : '');
        const flags = [...features];
        if (slim) flags.push('V_SLIM');
        if (!pixel && base !== 'splat') flags.push('T_DERIV');
        const target = slim || pixel ? variants : programs;
        const sources = { vertex: sploot.strokeVert, fragment: sploot.strokeFrag };
        if (name === 'scan') {
          flags.push('SKIP_UNUSED_HALFTONE');
          programs.scanSharp = program('scanSharp', sources, [...flags, 'SCAN_SHARP']);
        }
        target[name] = program(name, sources, flags);
      }
    }
  }
  for (const name of [
    'grade',
    'surfaceBlur',
    'surfaceHalve',
    'paper',
    'markOpaque',
    'gapComposite',
    'ao',
    'aoBlur',
    'gapSeed',
    'jumpFlood',
    'gapFar',
    'gapNear',
    'gapReachInit',
    'gapReach',
    'gapMask',
  ])
    full(name);
  programs.skin = program('skin', { vertex: shader('skinned', 'vert'), fragment: shader('skinned', 'frag') });
  programs.shadow = program('shadow', {
    vertex: shader('skinned', 'vert'),
    fragment: shader('skinned', 'shadowFrag')
      .replace('void main()', 'layout(location=0) out vec4 depth; void main()')
      .replace(' discard;', ' discard; depth=vec4(gl_FragCoord.z);'),
  });
  programs.ribbon = program('ribbon', {
    vertex: shader('strokes', 'strokeVert'),
    fragment: shader('strokes', 'strokeFrag'),
  });
  programs.fold = program('fold', { fragment: shader('strokes', 'foldFrag') });
  programs.voxel = program('voxel', { vertex: shader('voxels', 'voxelVert'), fragment: shader('voxels', 'voxelFrag') });
  programs.mesh = program('mesh', {
    vertex: shader('layers', 'meshVert').replace(
      /^in vec3 a(\w+);/gm,
      (decl, name) => 'layout(location=' + ['Pos', 'Normal', 'Color'].indexOf(name) + ') ' + decl
    ),
    fragment: shader('layers', 'meshFrag'),
  });
  programs.pseudo = program('pseudo', { compute: shader('splats', 'vert') });
  programs.surfaceMap = program('surfaceMap', { vertex: mesh.vertex, fragment: mesh.fragment });
  programs.surfacePaint = program('surfacePaint', { fragment: mesh.composite });
  const out = 'src/webgpu';
  mkdirSync(out, { recursive: true });
  for (const [file, table] of Object.entries({ programs, variants })) {
    const content = Object.entries(table)
      .map(
        ([name, { fields, bindings, words, ...stages }]) =>
          name +
          ': {\n  fields: ' +
          JSON.stringify(fields) +
          ',\n  bindings: ' +
          JSON.stringify(bindings) +
          ', words: ' +
          words +
          ',\n' +
          Object.entries(stages)
            .map(([k, v]) => '  ' + k + ': `' + v + '`,')
            .join('\n') +
          '\n},'
      )
      .join('\n');
    writeFileSync(
      out + '/' + file + '.ts',
      '// Generated by scripts/compile-webgpu.mjs. Edit the shared GLSL sources.\nimport type { Program } from "./pipeline";\nexport const ' +
        file +
        ': Record<string, Program> = {\n' +
        content +
        '\n};\n'
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
