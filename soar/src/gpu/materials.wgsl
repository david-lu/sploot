// The same painted surfaces and probe coefficients used by the Three materials.
@group(1) @binding(8) var washField: texture_3d<f32>;
@group(1) @binding(9) var plaster: texture_2d<f32>;
@group(1) @binding(10) var mossDabs: texture_2d<f32>;

const invPi = .318309886;
fn irradiance(n: vec3f) -> vec3f {
  return f.probe[0].rgb*.886227
    + 1.023328*(f.probe[1].rgb*n.y+f.probe[2].rgb*n.z+f.probe[3].rgb*n.x)
    + .858086*(f.probe[4].rgb*n.x*n.y+f.probe[5].rgb*n.y*n.z+f.probe[7].rgb*n.x*n.z)
    + f.probe[6].rgb*(.743125*n.z*n.z-.247708)
    + f.probe[8].rgb*(.429043*(n.x*n.x-n.y*n.y));
}

fn washCoords(p: vec3f, facade: vec2f, height: f32) -> vec3f {
  let q = vec3f(facade.x,height,facade.y)*.135+p*.0088;
  return q+q.zxy*vec3f(.21,-.37,.29);
}
fn mossWash(uv: vec3f, dx: vec3f, dy: vec3f, far: f32) -> vec3f {
  let turn = 3.2*mat3x3f(.8,0,.6,0,1,0,-.6,0,.8);
  let broad = textureSampleGrad(washField,repeatLinear,uv,dx,dy).rg-.5;
  let small = textureSampleGrad(washField,repeatLinear,turn*uv,turn*dx,turn*dy).rg-.5;
  return vec3f(.70*broad.r/(1.+1.8*abs(broad.r))+mix(.50,.20,far)*small.r,broad.g,small.g);
}
fn mossGreen(value: f32) -> vec3f {
  let green = mix(vec3f(.024,.088,.039),vec3f(.063,.191,.042),smoothstep(-.26,.015,value));
  return mix(green,vec3f(.164,.336,.058),smoothstep(-.025,.255,value));
}
fn dabSample(cell: vec2f, uv: vec2f, dx: vec2f, dy: vec2f) -> vec2f {
  var h = fract(cell.xyx*vec3f(.1031,.1030,.0973));
  h += dot(h,h.yzx+33.33);
  let seed = fract((h.xxy+h.yzz)*h.zyx);
  let a = 6.2831853*seed.z;
  let turn = mat2x2f(cos(a),sin(a),-sin(a),cos(a));
  return textureSampleGrad(mossDabs,repeatLinear,turn*uv+seed.xy,turn*dx,turn*dy).rg-128./255.;
}
fn stipple(scale: f32, along: vec2f, dx: vec2f, dy: vec2f) -> vec2f {
  let uv = scale*along;
  let grid = mat2x2f(1,0,-.57735,1.1547)*uv*1.7;
  let cell = floor(grid);
  let k = fract(grid);
  let w = 1.-k.x-k.y;
  let corner = select(cell,cell+1.,w<0.);
  let t = vec3f(abs(w),select(k,1.-k.yx,w<0.));
  let weight = normalize(t*t);
  return weight.x*dabSample(corner,uv,dx*scale,dy*scale)
       + weight.y*dabSample(cell+vec2f(1,0),uv,dx*scale,dy*scale)
       + weight.z*dabSample(cell+vec2f(0,1),uv,dx*scale,dy*scale);
}
fn dabMarks(along: vec2f, dx: vec2f, dy: vec2f, far: f32) -> vec2f {
  var marks = vec2f(0);
  if far<1. { marks = stipple(.38,along,dx,dy); }
  if far>0. { marks = mix(marks,stipple(.043,along,dx,dy),far); }
  return marks;
}
// The bed's coordinates on walls facing x, on roofs and on walls facing z
// (MOSS_U and MOSS_V in moss.ts): p*mossAxes(i) is the position in the bed.
const mossAxesTable = array<mat2x3f,3>(
  mat2x3f(0,0,1.25,0,1.25,0),
  mat2x3f(1,1,-1,.57,-.22,1),
  mat2x3f(1.25,0,0,0,1.25,0),
);
// Written as a switch, this made every wall pixel three or four times slower
// on Apple GPUs, mossy or not (Debug → Optimizations → Moss axes from a table).
override mossTable: bool = true;
fn mossAxes(i: i32) -> mat2x3f {
  if mossTable { return mossAxesTable[i]; }
  switch i {
    case 0: { return mat2x3f(0,0,1.25,0,1.25,0); }
    case 1: { return mat2x3f(1,1,-1,.57,-.22,1); }
    default: { return mat2x3f(1.25,0,0,0,1.25,0); }
  }
}
// mossProjection.ts stores one roof and four elevations per building.
// Prop batches bind just the roofs, indexed by the model at each foot.
@group(1) @binding(11) var<storage,read> projections: array<u32>;
const bedWidth = 48u;
const bedArea = bedWidth*bedWidth;
fn gardenSample(uv: vec2f, layer: u32) -> vec2f {
  let at = clamp(uv*f32(bedWidth)-.5,vec2f(0),vec2f(f32(bedWidth)-1.00001));
  let t = fract(at);
  let a = layer*bedArea+u32(at.y)*bedWidth+u32(at.x);
  let b = a+bedWidth;
  let lo = mix(unpack4x8unorm(projections[a]),unpack4x8unorm(projections[a+1u]),t.x);
  let hi = mix(unpack4x8unorm(projections[b]),unpack4x8unorm(projections[b+1u]),t.x);
  let texel = mix(lo,hi,t.y);
  let height = (256.*texel.g+texel.b)/257.;
  return vec2f(texel.r*(2.-texel.a),height/max(texel.a,1e-5));
}
fn wallGrowth(uv: vec2f, depth: f32, side: u32) -> f32 {
  if abs(depth-.5)<=.18 { return 0.; }
  let bed = gardenSample(uv,side+select(0u,1u,depth>=.5));
  let gap = abs(min(depth,1.-depth)-bed.y);
  return bed.x*(1.-smoothstep(.018,.065,gap));
}
fn bedWash(v: Surface) -> vec3f {
  let facade = mat2x2f(v.axis,vec2f(-v.axis.y,v.axis.x))*(v.volume.xz-.5);
  return washCoords(v.p,facade,v.volume.y);
}
fn projectedGrowth(v: Surface, recess: f32, vertical: f32) -> f32 {
  let p = v.volume;
  var growth = 0.;
  if p.y>.60 {
    let roof = gardenSample(p.xz,0u);
    growth = roof.x*(1.-smoothstep(.003,.036,abs(roof.y-p.y)));
  }
  if vertical>0. {
    let wall = max(wallGrowth(p.zy,p.x,1u),wallGrowth(p.xy,p.z,3u));
    if wall>0. {
      let damp = textureSampleLevel(washField,repeatLinear,bedWash(v)*.48,0).r;
      growth = max(growth,wall*vertical*smoothstep(.12,.59,damp)*(1.-.86*recess));
    }
  }
  return growth;
}
fn mossCover(growth: f32, drift: vec3f, far: f32) -> f32 {
  let fringe = (smoothstep(-.19,.19,drift.b)-.5)*(1.-.20*far);
  let pool = growth+.48*(drift.g+fringe);
  let feather = mix(.10,.29,smoothstep(-.16,.18,drift.r));
  let cushion = smoothstep(.43-feather,.43+feather,pool+.38*drift.r);
  let base = .56*smoothstep(.27,.58,growth);
  return mix(base,1.,cushion)*smoothstep(0.,.15,growth);
}
fn mossPaint(v: Surface, recess: f32) -> vec4f {
  // Blend the projections as moss.ts does, so a 45-degree face doesn't
  // flicker between them with the noise in its derivatives.
  let sx = dpdx(v.p);
  let sy = dpdy(v.p);
  var face = abs(cross(sx,sy));
  face = pow(face/max(max(face.x,face.y),max(face.z,1e-30)),vec3f(8));
  var mossWeight = face*step(vec3f(.02),face);
  mossWeight /= mossWeight.x+mossWeight.y+mossWeight.z;
  var foot = 0.;
  for (var i = 0; i < 3; i++) {
    let dx = sx*mossAxes(i);
    let dy = sy*mossAxes(i);
    foot += mossWeight[i]*sqrt(.5*(dot(dx,dx)+dot(dy,dy)));
  }
  let far = smoothstep(.010,.052,foot);
  let prop = draw.charcoal.w==3.;
  let rise = max(0.,v.root.z);
  let root = washCoords(v.p-vec3f(0,v.root.z,0),v.root.xy,v.volume.y);
  let patchUV = select(bedWash(v),root+rise*vec3f(.015,.042,0),prop);
  let px = dpdx(patchUV);
  let py = dpdy(patchUV);
  let rx = dpdx(root);
  let ry = dpdy(root);
  var growth = 0.;
  var source = 1.;
  if prop {
    if v.axis.x<0. || rise>=2.5 || any(abs(v.volume.xz-.5)>vec2f(.5)) { return vec4f(0); }
    let bed = gardenSample(v.volume.xz,u32(v.axis.x));
    if bed.x<=0. || abs(bed.y-v.volume.y)>=.10*v.axis.y+.00001 { return vec4f(0); }
    let contact = mossWash(root,rx,ry,far);
    source = mossCover(bed.x,contact,far);
    let wet = smoothstep(-.23,.3,contact.b+.52*contact.g);
    let reach = .12+source*bed.x*(.45+1.89*wet);
    growth = bed.x*(1.-smoothstep(.12,1.,rise/reach));
  } else {
    growth = projectedGrowth(v,recess,mossWeight.x+mossWeight.z);
  }
  if growth<=0. || source<=0. { return vec4f(0); }
  let drift = mossWash(patchUV,px,py,far);
  var cover = min(source,mossCover(growth,drift,far));
  var value = drift.r+.23*(growth-.67);
  var dab = 0.;
  let paint = f.material.x*(1.-smoothstep(.22,.62,foot));
  if paint>0. && cover>0. {
    var marks = vec2f(0);
    for (var i = 0; i < 3; i++) {
      if mossWeight[i]>0. {
        let axes = mossAxes(i);
        marks += mossWeight[i]*dabMarks(v.p*axes,sx*axes,sy*axes,far);
      }
    }
    marks /= length(mossWeight);
    let edge = 1.-smoothstep(.055,.23,abs(value-.06));
    let rim = 4.*cover*(1.-cover);
    dab = paint*marks.x*mix(.26,1.,max(rim,edge))*(1.+.6*far);
    let tuft = cover+rim*(.56*marks.y+.58*marks.x-.10*far);
    let tip = smoothstep(.25,.70,tuft);
    value += paint*rim*(.29*marks.y-.12*(1.-tip));
    cover = mix(cover,tip,paint);
  }
  value += .18*dab;
  let crown = smoothstep(.008,.11,value)-.5;
  return vec4f(mossGreen(mix(value,.24*crown,.30*far))*(1.+.22*dab),cover);
}

// The plaster's pools, projected on the face's own plane: a wall by its run and height, a floor or roof (level:
// its normal more than .7 up, as ruinMeshes.ts lays its UVs) by x and z. The wall's projection on a roof barely
// moves along one diagonal and drags the pools into streaks.
fn plasterUV(paper: vec3f, level: bool) -> vec2f {
  return select(vec2f(paper.x-paper.z,paper.y),paper.xz+paper.y*vec2f(.31,.73),level);
}
fn broadUV(uv: vec2f) -> vec2f {
  return uv*vec2f(.32,1.12)+vec2f(.047,-.16)*uv.yx;
}
// Jamie Owen's Soft Light, with the blend centred at zero.
// MIT license in public/city/paint/concrete-credits.txt.
fn softLight(base: vec3f, ink: vec3f) -> vec3f {
  return base + 2.*ink*select(base-base*base,sqrt(base)-base,ink>=vec3f(0));
}
// Match Cozy Concrete's mean linear colour to the wall palette.
const concreteMean = vec3f(.560,.530,.492);
// A few soft colour pools over the height of the entire tower. Sampling
// in world space keeps the same pigment on both sides of a corner.
fn towerWash(p: vec3f) -> vec3f {
  let cell = washTurn*(p*vec3f(2.25,6.,2.25))+vec3f(6.34,11.75,9.27);
  let colour = washEased((cell+.5)/f32(textureDimensions(washField).x),0.);
  let pool = smoothstep(vec2f(.18),vec2f(.82),colour)-.5;
  return .34*pool.x+vec3f(.29,.01,-.33)*pool.y;
}
fn washGround(broad: vec4f, tower: vec3f) -> vec3f {
  // Subtract the fine pressure marks packed into red for the broad wash.
  let value = broad.r-.21*broad.a;
  let ink = towerWash(tower)+.28*value+vec3f(.16,-.025,-.18)*broad.g;
  return softLight(.38*concreteMean,f.wash.z*ink);
}
fn concreteGrain(base: vec3f, colour: vec3f, d: f32) -> vec3f {
  let fine = 1.-smoothstep(4.,26.,d);
  return select(base,mix(colour,base/concreteMean,fine),draw.features.w>0.);
}
const mediumStrength = .35;
fn concrete(v: Surface, base: vec3f, d: f32) -> vec4f {
  let level = v.projection.z>.7;
  let uv = plasterUV(v.p*v.paper.z,level);
  let broad = textureSampleBias(plaster,repeatLinear,broadUV(uv),.8)-.5;
  let polish = .16+.84*smoothstep(-.14,.16,broad.r-.21*broad.a);
  let paint = concreteGrain(base,v.colour.rgb,d)*washGround(broad,v.p*v.paper.xyx);
  // A second coat in metres, independent of the width of the tower.
  let p = plasterUV(v.p,level);
  let coat = textureSample(plaster,repeatLinear,p/select(12.,9.,level)).rgb-.5;
  let worn = smoothstep(.13,.34,coat.b);
  let tint = .72*coat.r+vec3f(.65,-.08,-.73)*coat.g+worn*vec3f(.16,.20,.24);
  let medium = mediumStrength*(1.-smoothstep(20.,145.,d));
  return vec4f(paint*(1.+f.wall.x*medium*tint),polish);
}

// shadowColour.ts paints the same rim on WebGL with the cloud dabs. This
// pass has no texture slot left for them, so the wall wash carries a
// small volume of the same round drops in blue. Turn its cells off the
// axes that walls and floors share.
// The wash's own noise creases along its cells under linear filtering.
// Ease between those samples where an outline follows them.
const washTurn = mat3x3f(.36,-.8,.48, .48,.6,.64, -.8,0.,.6);
fn washEased(q: vec3f, lod: f32) -> vec2f {
  let cells = f32(textureDimensions(washField).x);
  let x = q*cells-.5;
  let t = fract(x);
  let eased = (floor(x)+t*t*(3.-2.*t)+.5)/cells;
  return textureSampleLevel(washField,repeatLinear,mix(eased,q,saturate(lod)),lod).rg;
}
fn shadowWash(p: vec3f, footprint: f32) -> f32 {
  let soft = f.shadowBrush.z;
  let variation = f.shadowBrush.w;
  // The clouds' volume has three texels to each of these.
  let lod = max(0.,log2((max(1.,96.*footprint)+2.*soft*soft)/3.));
  // Bend the spacing in all three directions. A bounded offset keeps
  // dabs continuous around corners, even kilometres from the origin.
  let swell = sin(p*vec3f(2.9,2.1,2.6)+p.zxy*1.43-p.yzx*.93);
  let wet = sin(p*4.7+p.yzx*2.83+p.zxy*1.72+swell);
  let load = smoothstep(-.55,.55,dot(wet,vec3f(.56,-.47,.51)));
  let q = washTurn*(p+variation*.21*swell);
  let pool = textureSampleLevel(washField,repeatLinear,q,lod).b;
  let drop = textureSampleLevel(washField,repeatLinear,q.zxy*2.+.37,lod+.8).b;
  // Let clusters of little drops give way to broad patches of pigment
  // and quieter stretches. Only the shadow boundary sees this wash.
  let bloom = textureSampleLevel(washField,repeatLinear,q.yzx*.39+.19,max(0.,lod-.6)).b;
  var pigment = mix(pool,drop,.28);
  pigment = mix(pigment,bloom,variation*mix(.85,.18,load));
  return (pigment-.5)*mix(1.,.62+.94*load,variation);
}
// Perturb the transition in coverage, before applying shadow opacity, so
// reducing the strength never brings grain into a solid patch of shade.
fn brushedCast(cover: f32, rim: f32, p: vec3f, footprint: f32, far: f32) -> f32 {
  let amount = f.shadowBrush.x*smoothstep(0.,.08,rim);
  // Sample in metres so a wash wraps around a corner and stays put as
  // the eye moves. Crossfade two fixed sizes alongside the two maps.
  let scale = 1.5/max(.25,f.shadowBrush.y);
  var pigment = 0.;
  if far<1. { pigment += (1.-far)*shadowWash(p*scale,footprint*scale); }
  if far>0. { pigment += far*shadowWash(p*scale/16.,footprint*scale/16.); }
  // Bound the shift so coverage stays monotone even at a narrow tip.
  let drag = clamp(pigment*1.65*amount,-.24,.24);
  let pulled = cover+drag*(4.*cover*(1.-cover));
  let feather = mix(.18,.5,f.shadowBrush.z);
  return mix(pulled,smoothstep(.5-feather,.5+feather,pulled),min(1.,amount)*(1.-.6*f.shadowBrush.z));
}
// A brush doesn't rule a shadow's outline. Move the point the maps are
// read at by a hand's wobble: pools a brush wide, fixed in the world,
// one size for each map. Slide it along the surface so a wall never
// reads the map from inside itself.
fn handDrawn(p: vec3f, n: vec3f, footprint: f32, far: f32) -> vec3f {
  let size = max(.25,f.shadowBrush.y);
  var sway = vec2f(0);
  if far<1. {
    let uv = washTurn*p/(32.*size);
    sway += (1.-far)*.16*(washEased(uv,log2(max(1.,footprint/size)))-.5);
  }
  if far>0. {
    let uv = (washTurn*p).zxy/(256.*size)+.31;
    sway += far*.8*(washEased(uv,log2(max(1.,footprint/(8.*size))))-.5);
  }
  let offset = size*f.shadowBrush.x*vec3f(sway.x,sway.y-sway.x,-sway.y);
  return p+offset-n*dot(n,offset);
}
// The sun past the city and the actors, for a wall on screen. Rays
// traced for reflected light use castLight and keep the plain edge.
// Measure the footprint, in metres to a pixel, before any branch.
fn paintedCast(p: vec3f, n: vec3f, player: bool, footprint: f32) -> f32 {
  if f.sun.w<=0. { return 1.; }
  if f.shadowBrush.x<=0. { return mix(1.,castCover(p,n,true,player).x,f.sun.w); }
  let far = smoothstep(100.,116.,distance(f.eye.xyz,p));
  let light = castCover(handDrawn(p,n,footprint,far),n,true,player);
  var lit = light.x;
  if light.y>0. { lit = 1.-brushedCast(1.-lit,light.y,p,footprint,far); }
  return mix(1.,lit,f.sun.w);
}

// shadowColour.ts applies the local tint before borrowing light from the sky.
// The second call, for cloud cover, has no direct daylight contribution.
// keep is the paint's keepHue from shadeResponse.ts.
fn paintShadow(lit: vec3f, strength: f32, blocked: f32, ray: vec3f, d: f32, normalY: f32,
               recess: f32, daylight: f32, wall: bool, keep: f32) -> vec3f {
  var shade = smoothstep(0.,.65,strength);
  if wall { shade *= mix(blocked,1.,abs(normalY)); }
  var amount = select(0.,f.local.w*(1.-shade),daylight>0.);
  if strength<=0. && amount<=0. { return lit; }
  let light = max(1.-strength,0.);
  let localLight = mix(pow(light,1.+f.shade.x),light,recess);
  let below = .5*(1.-normalY)*(1.-recess);
  let bounce = mix(vec3f(1),f.gain.rgb*(1.+below*f.shift.rgb),blocked);
  var local = lit*mix(vec3f(1),localLight*bounce,f.local.z);
  let bearing = cloudAway(ray);
  let ink = mix(f.cloudInk.rgb,f.awayInk.rgb,bearing*f.awayInk.a);
  let matchCloud = f.cloudInk.a*shade;
  local = mix(local,shadeHue(local,ink,keep),matchCloud*f.local.z);
  if wall {
    // Anything that sees half the sky or more sees the bright opposite
    // bank: an open floor under a cast shadow as much as a wall or a ramp.
    // Faces that turn downward see less of it, and a soffit none.
    let open = saturate(1.+normalY);
    let available = saturate(dot(f.fill.rgb,luma)/max(daylight,1e-6));
    let away = f.shift.w*bearing;
    let gain = mix(1.,f.awayShade.w,away);
    let reflected = min(1.,f.surface.x*gain)*open*available*f.atmosphere.x;
    let value = dot(f.anti.rgb,luma);
    let opposite = select(vec3f(1),f.anti.rgb/max(value,1e-6),value>1e-6);
    let hue = mix(vec3f(1),mix(opposite,ink,f.cloudInk.a),.48);
    let y = dot(local,luma);
    local = mix(local,shadeHue(local,hue,keep),reflected*shade*f.local.z);
    let gap = max(dot(lit,luma)-y,0.);
    local += hue*(gap*.34*reflected*(1.-.76*recess));
    local = mix(local,shadeHue(local,f.awayShade.rgb,keep),.65*away*shade*f.local.z);
  }
  if (f.shadowStyle.x==0. || d<=f.local.x) && (amount<=0. || d<=60.) { return local; }
  var tint = max(f.fill.rgb,vec3f(0))*invPi;
  if f.atmosphere.x>0. {
    let h = f.eye.y+ray.y*d;
    let band = mix(.25,.80,smoothstep(0.,1000.,h));
    var painted = skyWithEdits(ray,.3*band/f.sky.x,mix(f.horizon.rgb,f.mid.rgb,band));
    if f.shadowStyle.y==0. { painted = skyLight(ray); }
    tint = mix(tint,painted,f.atmosphere.x);
  }
  var lightTint = tint;
  tint = mix(tint,ink*dot(tint,luma),matchCloud);
  if f.shadowStyle.y>0. || f.atmosphere.x<=0. {
    let value = dot(lit,luma);
    let skyValue = dot(tint,luma);
    let fill = f.shade.z*min(.11*skyValue,.35*value);
    tint *= min(1.-f.shade.w*strength,(value*light+fill)/max(skyValue,1e-6));
    lightTint *= min(1.,.4*daylight/max(skyValue,1e-6));
    amount *= .65*f.atmosphere.x;
  }
  let skyShadow = mix(lit*light,tint*(1.-f.shadowStyle.z),shade);
  let shadow = mix(local,skyShadow,f.shadowStyle.x*smoothstep(f.local.x,f.local.y,d));
  return mix(shadow,lightTint,amount*smoothstep(60.,f.shade.y,d));
}
// Three cells inside a straight edge the cover reaches 3/hypot(3,4),
// with the roof four cells up. A jamb changes by this much.
const jamb = .6;
// The 24 x 48 x 24 mask follows the five projections. Filter it in
// model space so reflected light through an opening falls off smoothly.
fn sideSlice(xy: vec2f, z: u32) -> f32 {
  let p = vec2u(xy);
  let t = fract(xy);
  let i = (5u+(z>>3u))*bedArea+p.x+24u*((z>>2u)&1u)+bedWidth*p.y;
  let j = i+bedWidth;
  let c = z&3u;
  let a = mix(unpack4x8unorm(projections[i])[c],unpack4x8unorm(projections[i+1u])[c],t.x);
  let b = mix(unpack4x8unorm(projections[j])[c],unpack4x8unorm(projections[j+1u])[c],t.x);
  return mix(a,b,t.y);
}
fn openSide(uv: vec3f) -> f32 {
  let size = vec3f(24,48,24);
  let p = clamp(uv*size-.5,vec3f(0),size-1.00001);
  return mix(sideSlice(p.xy,u32(p.z)),sideSlice(p.xy,u32(p.z)+1u),fract(p.z));
}
// A slab does not shelter its own underside. Read the cover from the air
// below it. Nothing covers the air under the model.
fn skyCover(volume: vec3f, n: vec3f) -> f32 {
  let slices = f32(textureDimensions(shelter).y);
  let y = volume.y*slices-1.5*max(0.,-n.y);
  return textureSampleLevel(shelter,clampLinear,vec3f(volume.x,y/slices,volume.z),0).r*saturate(y+1.);
}
fn wallLight(v: Surface, n: vec3f, facing: f32) -> vec2f {
  let vertical = 1.-abs(n.y);
  if vertical<=.001 { return vec2f(1); }
  let axis = mat2x2f(v.axis.x,-v.axis.y,v.axis.y,v.axis.x);
  let sun = axis*f.sun.xz;
  let plane = axis*n.xz;
  let tangent = vec2f(-plane.y,plane.x);
  let uv = tangent/v.extent.xz;
  let cells = length(uv*vec2f(textureDimensions(shelter).xz));
  let offset = vec3f(uv.x,0,uv.y)*(3./max(cells,1e-6));
  let change = clamp((textureSampleLevel(shelter,clampLinear,v.volume-offset,0).r
                     -textureSampleLevel(shelter,clampLinear,v.volume+offset,0).r)/jamb,-1.,1.);
  var value = facadeValue(plane,sun);
  if abs(change)<=.25 { return vec2f(mix(1.,value,vertical),1); }
  let recess = smoothstep(.25,.70,abs(change))*vertical;
  let opening = normalize(tangent)*sign(change);
  value = mix(value,facadeValue(opening,sun),recess);
  value = mix(1.,value,vertical)*(1.-.45*f.gain.w*recess);
  let aperture = saturate(dot(opening,sun)/max(facing,1e-5));
  return vec2f(value,mix(1.,aperture,recess));
}

// The plaster's alpha holds upright strokes. Keep both sizes on the same
// world-space plane, with the finer layer crossing at a shallow angle.
fn wallStroke(v: Surface) -> f32 {
  let footprint = max(length(dpdx(v.p)),length(dpdy(v.p)));
  if f.surface.z<=0. || f.material.x<=0. || footprint>=2. { return 0.; }
  let p = v.p;
  let uv = select(vec2f(p.x-p.z,p.y),p.xz,v.projection.z>.75);
  let texels = footprint*f32(textureDimensions(plaster).x);
  let body = textureSampleLevel(plaster,repeatLinear,uv/10.,log2(max(1.,texels/10.))).a;
  let tips = textureSampleLevel(plaster,repeatLinear,uv/3.7,log2(max(1.,texels/3.7))).a;
  let ink = body-.5+.55*(tips-.5);
  return f.material.x*(1.-smoothstep(.35,2.,footprint))*clamp(3.35*ink,-1.,1.);
}
fn brushedLobe(lobe: f32, stroke: f32) -> f32 {
  return lobe+.85*stroke*lobe*(1.-lobe);
}
fn wetReflection(n: vec3f, eye: vec3f, beam: vec3f, gloss: f32, stroke: f32) -> vec3f {
  let reflected = reflect(-eye,n);
  let edge = 1.-saturate(dot(n,eye));
  let fresnel = .044+.72*edge*edge*edge*edge;
  let open = smoothstep(-.55,.14,reflected.y);
  let shine = max(f.fill.rgb,vec3f(0))*(invPi*fresnel*open*(1.+.85*stroke*smoothstep(0.,.45,edge)));
  let side = smoothstep(0.,.12,dot(n,f.sun.xyz))*smoothstep(0.,.04,f.sun.y);
  let gap = reflected-f.sun.xyz;
  let lobe = brushedLobe(exp2(-12.*dot(gap,gap)),stroke);
  let core = lobe*lobe*lobe;
  let sun = beam*(side*(.055*lobe+.46*core*core)*(1.+3.*fresnel)*(1.+.85*stroke));
  return f.surface.z*f.surface.w*gloss*(shine+sun);
}
fn sunReflection(v: Surface, n: vec3f, eye: vec3f, sunlight: vec3f, polish: f32, stroke: f32) -> vec3f {
  let facing = min(dot(n,f.sun.xyz),dot(n,eye));
  if facing<=0. || f.sun.y<=0. { return vec3f(0); }
  let wall = 1.-smoothstep(.15,.75,abs(n.y));
  let tangent = vec2f(-n.z,n.x);
  let across = dot(v.projection.xy,tangent);
  let tilt = wall*tangent*across*(.28+1.5*across*across);
  let normal = normalize(n+vec3f(tilt.x,0,tilt.y));
  let gap = reflect(-f.sun.xyz,normal)-eye;
  let low = 1.-smoothstep(.08,.55,f.sun.y);
  let sheen = brushedLobe(exp2(-14.*dot(gap,gap)),stroke);
  let streak = brushedLobe(exp2(-90.*dot(gap.xz,gap.xz)-10.*gap.y*gap.y),stroke);
  let glint = streak*streak*streak*streak;
  let edge = 1.-facing;
  let fresnel = 1.+2.*edge*edge*edge;
  let visible = smoothstep(0.,.09,facing)*smoothstep(0.,.035,f.sun.y);
  let peak = max(max(sunlight.r,sunlight.g),max(sunlight.b,1e-5));
  let beam = sunlight*mix(vec3f(1),sunlight/peak,.85*low);
  let gloss = polish*smoothstep(.20,.43,dot(n.xz,v.projection.xy));
  return beam*visible*fresnel*(.026*sheen+wall*mix(.015,1.,low)*gloss*(1.+.85*stroke)*(.8*streak+8.*glint));
}

// The local volume ends below the next storey. Its floor blocks sky
// fill, while the sun shadow map still admits light from the sides.
// It hides x/hypot(x,gap) of the sky at x metres inside its nearest
// edge and gap metres below it, as a roof in the volume does.
fn slabShelter(v: Surface) -> f32 {
  let gap = (v.slab.x-v.volume.y)*v.extent.y;
  if v.slab.y<=0. || gap<0. { return 0.; }
  let inset = (v.slab.y-abs(v.volume.xz-.5))*v.extent.xz;
  let edge = max(0.,min(inset.x,inset.y));
  return edge/max(length(vec2f(edge,gap)),1e-6);
}
// Sun glints and bare-wall exposure stop within three cells of an opening.
fn recessed(cover: f32) -> f32 {
  return smoothstep(0.,jamb,cover);
}
fn paintedSurface(v: Surface, n: vec3f, plane: vec3f, base: vec3f, d: f32, ray: vec3f,
                  occluded: f32, recess: f32, joint: vec3f, polish: f32, bare: f32, stroke: f32, keep: f32) -> vec3f {
  let wall = draw.uv1.w>0.;
  let away = f.shift.w*cloudAway(ray);
  var sun = f.beam.rgb;
  var facing = saturate(dot(n,f.sun.xyz));
  var facade = vec2f(1);
  if wall {
    let filterRGB = f.awaySun.rgb*(dot(sun,luma)/max(dot(sun*f.awaySun.rgb,luma),1e-6));
    sun *= mix(vec3f(1),filterRGB*f.awaySun.w,away);
    facade = wallLight(v,plane,facing);
    facing *= facade.y;
  }
  let beam = max(f.sun.y,facing);
  var blocked = 1.-facing/max(beam,1e-6);
  if wall { blocked = mix(1.-smoothstep(0.,.10,facing),blocked,abs(plane.y)); }
  let daylight = max(f.fill.rgb+beam*sun,vec3f(0));
  let lit = base*daylight*invPi;
  let direct = base*sun*(facing*invPi);
  var received = direct*(1.-occluded);
  if draw.flags.x==2. {
    let t = saturate(v.uv.x);
    var thin = select(smoothstep(.34,.94,t),t,v.uv1.x<1.5);
    if abs(v.uv1.x-2.)<.5 { thin = 0.; }
    let toward = max(0.,dot(ray,f.sun.xyz));
    received *= 1.+vec3f(.68,.43,.06)*thin*(.45+.55*abs(v.uv.y))*toward*toward;
  }
  let bounce = base*indirectAt(v.p,n);
  let indirect = base*irradiance(n)*invPi;
  let depth = mix(f.windows.x,f.windows.y,away);
  let fade = smoothstep(.35,1.,d/max(1.,f.windows.z));
  var shelterAmount = recess;
  if wall {
    shelterAmount = max(recess,slabShelter(v));
    if shelterAmount>0. { shelterAmount *= 1.-.88*openSide(v.volume); }
  }
  let cover = mix(depth,.46,fade)*shelterAmount;
  let lost = max(direct-received,vec3f(0));
  // Performance walls combine cloud cover with the cast shadow. Inferring
  // indirect light from that combined loss would darken unshadowed windows
  // when only the city shadow is switched off.
  var fill = indirect;
  if !fastLighting || !wall {
    fill += min(received,lost*((1.-f.sun.w)/max(f.sun.w,.35)));
  }
  let shaded = received+indirect-cover*fill;
  let strength = max(.5*occluded,saturate((dot(lit,luma)-dot(shaded,luma))/max(dot(lit,luma),1e-6)));
  blocked = mix(blocked,1.,occluded);
  var c = paintShadow(lit,strength,blocked,ray,d,n.y,shelterAmount,dot(daylight,luma)*invPi,wall,keep);
  let share = min(vec3f(1),(1.-cover)*fill/max(shaded,vec3f(1e-6)));
  // A local return may spend part of the remaining gap to daylight.
  // Apply the painter's bounce control and the same recessed-wall mask.
  let gainGI = select(.45,f.surface.x,wall)*(1.-cover);
  c += min(max(lit-c,vec3f(0))*.55,bounce*gainGI*(1.+1.45*f.luminous));
  if f.luminous>0. {
    let key = saturate(facing*1.6)*(1.-occluded)*(1.-recessed(shelterAmount));
    let sky = mix(vec3f(.72,.80,.98),vec3f(1),smoothstep(120.,1450.,d));
    c *= mix(sky,vec3f(1.20,1.09,.98),key);
    // Light passes through thin leaves near their tips.
    if draw.flags.x==2. {
      let tip = smoothstep(.36,.96,v.uv.x);
      let back = smoothstep(.2,.93,dot(ray,f.sun.xyz));
      c += base*sun*vec3f(.46,.29,.085)*invPi*tip*back*(1.-occluded);
    }
  }
  c *= 1.-share*(1.-joint);
  let exposed = (1.-recessed(recess))*(1.-occluded);
  let gain = f.surface.y*smoothstep(60.,.55*f.air.y,d);
  c += direct*gain*exposed;
  if wall {
    let normal = normalize(mix(plane,n,.2));
    let reflection = f.wall.w*mix(1.,f.windows.w,away)*facade.y*bare;
    c += f.surface.z*reflection*exposed*sunReflection(v,normal,-ray,sun,polish,stroke);
    if f.surface.w>0. {
      let gloss = mix(.22,.34+1.25*polish,bare)*(1.-recessed(recess));
      c += wetReflection(normal,-ray,sun*(1.-occluded)*reflection,gloss,stroke);
    }
  }
  return c*facade.x;
}

// The charcoal materials bind paper and the actor brush to the two
// texture slots available on the concrete pass.
fn charcoalSample(p: vec3f, weights: vec3f) -> f32 {
  let flat = textureSample(bump,repeatLinear,p.xy).r;
  if draw.charcoal.w==0. { return flat-.5; }
  let yz = textureSample(bump,repeatLinear,p.zy).r;
  let xz = textureSample(bump,repeatLinear,p.xz).r;
  return dot(weights,vec3f(yz,xz,flat))-.5;
}
fn actorStroke(uv: vec2f) -> vec2f {
  return textureSampleBias(garden,repeatLinear,uv,.85*select(0.,1.,draw.features.x==1.)).rg-.5;
}
// Sweep the washes along the whale's length and around its girth in rest
// space, as whalePaint does in animalPaint.ts. The baked sheet is sampled
// where it lies, so no stroke drags colour across a seam.
fn whalePaint(v: Surface) -> vec3f {
  let rest = vec3f(abs(v.paper.x),v.paper.yz)/2.4;
  var flow = vec2f((46.9-rest.z)/89.8,.8*atan2(rest.x,rest.y)/3.14159265);
  flow.y += .035*sin(flow.x*14.+flow.y*5.);
  let wash = actorStroke(flow*vec2f(3.4,1.85));
  let dry = actorStroke(flow*vec2f(11,6)+wash*.075);
  let away = smoothstep(1.5,5.,distance(rest,vec3f(11.6,3,23.7)));
  let strength = f.material.x*mix(.24,1.,away);
  let detail = v.paper.zx+vec2f(-.46,.57)*v.paper.y;
  let scumble = actorStroke(detail*.058+dry*.052);
  let bristles = actorStroke(detail*vec2f(.32,.41)+scumble*.06);
  let pigment = .78*wash+.62*dry+.46*scumble+.32*bristles;
  // From close by, repaint the sheet by hand: broad strokes along the
  // body and shorter dabs across them drag its edges and leave their own paint.
  let weights = pow(abs(v.projection),vec3f(4));
  let w = weights/max(.001,weights.x+weights.y+weights.z);
  let close = strength*(1.-smoothstep(70.,260.,distance(v.p,f.eye.xyz)));
  var near = v.paper/2.4;
  near.y += .4*sin(.8*near.z+.5*near.x);
  near.x += .4*sin(.7*near.z+.6*near.y);
  let broad = w.x*actorStroke(near.zy*.42)+w.y*actorStroke(near.zx*.42+.35)+w.z*actorStroke(near.xy*.42-.4);
  near = near*1.15+vec3f(.3*broad,0);
  let turn = mat2x2f(.83,.56,-.56,.83);
  let dabs = w.x*actorStroke(turn*near.zy)+w.y*actorStroke(turn*near.zx+.35)+w.z*actorStroke(turn*near.xy-.4);
  let hand = close*(broad+.5*dabs);
  var paint = textureSample(albedo,filtering,v.uv+.004*hand).rgb;
  paint *= 1.+strength*(pigment.x+vec3f(.45,.02,-.38)*pigment.y);
  return max(.3*paint,paint+max(paint,vec3f(.02,.024,.045))*(.7*hand.x+vec3f(.26,.02,-.22)*hand.y));
}
// Project the same two brush scales, weathering and dry seams as
// outpostFinish.ts. Use local metres so paint follows the moving parts.
fn outpostBrush(p: vec3f, w: vec3f, turn: mat2x2f) -> vec2f {
  return actorStroke(turn*p.zy)*w.x+actorStroke(turn*p.xz)*w.y+actorStroke(turn*p.xy)*w.z;
}
fn outpostPaint(v: Surface, albedo: vec3f, w: vec3f) -> vec3f {
  let value = dot(albedo,vec3f(.27,.63,.1));
  var base = mix(albedo,vec3f(value),draw.fx.w)*draw.fx.rgb;
  var amount = f.material.x*draw.params.x;
  if draw.features.w==0. {
    base *= mix(vec3f(.84,.91,1.02),vec3f(1.12,1.06,.92),v.extent.z);
    amount *= 1.-.28*smoothstep(.36,.56,value);
  }
  let p = v.paper/2.4;
  let q = p*.143+v.extent;
  let broad = outpostBrush(q,w,mat2x2f(.97,-.24,.24,.97));
  let fleck = outpostBrush(2.36*q+.37,w,mat2x2f(.76,.65,-.65,.76));
  let pool = textureSample(shelter,repeatLinear,q*1.24).r-.5;
  let load = broad.r+.37*fleck.r+.42*pool;
  let warm = broad.g+.33*fleck.g;
  let foot = 1.-smoothstep(0.,.84,p.y+.62*load);
  let under = base*vec3f(.68,.76,.86)+vec3f(.021,.028,.039);
  let body = mix(under,base,.63+.26*w.y);
  var paint = mix(body,under*.69,.78*smoothstep(.04,.151,-load));
  paint = mix(paint,body*1.24+vec3f(.061,.061,.045),.80*smoothstep(.051,.146,load));
  paint *= 1.+vec3f(.19,.02,-.19)*smoothstep(-.16,.18,warm)+vec3f(-.15,0,.18)*smoothstep(.04,.18,-warm);
  let run = outpostBrush(q*vec3f(2.6,1.4,2.6),w,mat2x2f(.03,1.,-1.,.03));
  let rust = smoothstep(.213,.35,run.g*(1.-w.y)-.42*load+.12*foot);
  paint = mix(paint,vec3f(.201,.096,.052)*(.87+run.r),rust*.65)*(1.-.34*foot);
  if draw.params.y>0. {
    let dist = min(min(v.uv1.x,v.uv1.y),min(v.face.x,v.face.y));
    let width = max(.004,.045+.086*fleck.r+.07*broad.g);
    let line = 1.-smoothstep(0.,width,dist);
    let dry = smoothstep(.02,.19,fleck.g+.5*broad.r);
    let steel = smoothstep(.044,.18,value);
    paint *= mix(.73,1.,smoothstep(0.,width*2.6,dist));
    paint = mix(paint,vec3f(.54,.49,.35),line*dry*(.19+.42*steel));
  }
  return max(vec3f(.003),mix(body,paint,amount));
}
fn actorPaint(v: Surface, base: vec3f, w: vec3f) -> vec3f {
  if draw.features.x==1. {
    var p = v.paper/2.4;
    p.y += .11*p.z*p.z+.045*sin(p.x*3.+p.z*5.);
    p.x += .055*sin(3.6*p.z+p.y);
    let wash = w.x*actorStroke(p.zy*vec2f(.22,.32))
             + w.y*actorStroke(p.zx*vec2f(.24,.34)+.35)
             + w.z*actorStroke(p.xy*vec2f(.25,.33)-.4);
    let hide = smoothstep(.025,.09,base.r)*(1.-smoothstep(.42,.95,base.r));
    let load = f.material.x*mix(.17,1.,hide);
    let tint = vec3f(.54,.58,.64)*wash.x+vec3f(.32,.05,-.29)*wash.y;
    return base*max(vec3f(.21),1.+load*tint);
  }
  if draw.charcoal.w==3. { return outpostPaint(v,base,w); }
  if draw.charcoal.w==1. {
    let olive = smoothstep(0.,.12,(base.g-max(base.r,base.b))/max(.001,base.g));
    return mix(base,vec3f(dot(base,luma)),.62*olive);
  }
  if draw.charcoal.y>0. {
    let flow = v.paper.yx+vec2f(.34,.11)*v.projection.xz;
    let sweep = actorStroke(flow*vec2f(.74,1.42));
    let crest = v.projection.y+.17*v.projection.x+.10*sweep.g;
    let chalk = (1.-smoothstep(.03,.10,abs(crest-4.07)))*smoothstep(-.04,.14,sweep.r);
    let paint = sweep.r*vec3f(.50,.46,.40)+sweep.g*vec3f(.26,.07,-.16)+chalk*vec3f(.27,.24,.19);
    return base*(1.+f.material.x*paint);
  }
  return base;
}
fn charcoal(v: Surface, n: vec3f, eye: vec3f, albedo: vec3f, occluded: f32) -> vec3f {
  let hair = draw.charcoal.y;
  let skin = draw.charcoal.z;
  let p = v.paper;
  let weights = pow(abs(v.projection),vec3f(4));
  let w = weights/max(.001,weights.x+weights.y+weights.z);
  var base = actorPaint(v,albedo,w);
  var bare = 1.;
  if draw.charcoal.w==3. && f.wall.z>0. {
    let moss = mossPaint(v,0.);
    let green = max(vec3f(0),mix(vec3f(dot(moss.rgb,luma)),moss.rgb,f.wall.y));
    base = mix(base,.93*green,moss.a);
    bare = 1.-smoothstep(0.,.18,moss.a);
  }
  let tooth = charcoalSample(p*1.24,w);
  let smudge = charcoalSample(p*.34+.14,w);
  let drag = p+p.y*(1.-hair)*vec3f(.52,0,-.46);
  let stroke = charcoalSample(drag*vec3f(.92,.062,.88)+.32,w);
  let grain = mix(.61*tooth+.31*smudge+.52*stroke,.21*tooth+.15*smudge+.89*stroke,hair);
  let light = dot(n,f.sun.xyz)*(1.-occluded);
  let direct = base*f.beam.rgb*(max(light,0.)*invPi);
  let indirect = base*(irradiance(n)*invPi+.30*indirectAt(v.p,n));
  let viewDot = dot(n,eye);
  let facing = abs(viewDot);
  let face = smoothstep(.83,1.,skin);
  let features = face*smoothstep(.105,.228,p.z)*smoothstep(3.5,3.63,p.y);
  let plane = max(face*smoothstep(.15,.76,facing),.9*features);
  let wash = face*(1.-smoothstep(.04,.19,abs(p.x)))*smoothstep(3.71,3.77,p.y)*(1.-smoothstep(3.89,4.05,p.y));
  let gap = light-.285+.24*plane;
  let transition = 1.-smoothstep(.03,.29,abs(gap));
  let shadowGrain = .45*grain;
  let feather = clamp(.5*fwidth(gap),.065,.13);
  let rubbed = gap+(.56-.23*skin+.17*stroke)*shadowGrain;
  let lit = smoothstep(-feather,feather,rubbed);
  let deep = 1.-smoothstep(-.29,-.02,light+.22*shadowGrain);
  let shadow = vec3f(.68,.59,.57)-deep*vec3f(.19,.17,.12);
  var tone = mix(shadow,vec3f(1.12,1.05,.96),lit);
  tone = mix(tone,vec3f(1.03,1,.96),.19*skin+.52*plane+.26*wash);
  let pressure = (.14+.16*(1.-lit)+.79*transition)*(1.-.46*skin-.26*plane-.23*wash);
  let coverage = .16/(.16+fwidth(viewDot));
  let rim = 1.-smoothstep(0.,.32,facing);
  let edge = (.65-.25*hair)*(1.-features)*rim*coverage;
  tone *= mix(vec3f(1),vec3f(.94,1.08,1.24),hair*(1.-lit));
  let bounce = (.30+.16*deep)*(1.05-.5*n.y);
  let reflected = .22+.24*plane+bounce*(1.-lit)*(1.-plane);
  let skyEdge = (1.-smoothstep(.02,.55,facing))*smoothstep(-.32,.63,n.y);
  var c = direct+indirect*(1.+reflected+vec3f(.58,.73,1)*skyEdge*(1.-plane));
  c *= .78*tone;
  let sky = max(f.fill.rgb,vec3f(0));
  let fill = sky*sqrt(1.+dot(f.beam.rgb,luma)/max(dot(sky,luma),1e-6));
  let shaded = base*shadow*fill*(1.5*invPi);
  c += .46*max(shaded-c,vec3f(0));
  if f.surface.w>0. {
    let gloss = bare*(.64+.26*hair-.44*skin)*(1.+.38*stroke);
    c += wetReflection(n,eye,f.beam.rgb*saturate(light/max(.001,dot(n,f.sun.xyz))),gloss,0.);
  }
  if f.luminous>0. {
    // The rim sits inside the graphite contour. Use the actual sun and
    // caster visibility, with a wider scattering lobe for hair and cloth.
    let back = smoothstep(-.35,.9,dot(-eye,f.sun.xyz));
    let grazing = 1.-smoothstep(.05,.60+.14*hair,facing);
    let wrap = smoothstep(-.58-.20*hair,.39,dot(n,f.sun.xyz));
    let border = grazing*wrap*(.20+.80*back)*(1.-occluded)*(1.-features);
    if draw.charcoal.w==3. {
      // Keep the wash cool under the lip of the roof. Break up the light
      // over exposed steel with the same strokes as the base paint.
      let glint = smoothstep(.79,1.,dot(reflect(-f.sun.xyz,n),eye)+.12*grain);
      let key = saturate(1.6*light);
      c *= mix(vec3f(.68,.78,.96),vec3f(1.15,1.07,.99),key);
      c += f.beam.rgb*invPi*(.22*glint*key*bare);
    }
    c += (sqrt(max(base,vec3f(0)))+.12)*f.beam.rgb*invPi*border*(.82+1.8*hair);
  }
  let graphite = 1.+pressure*mix(grain,shadowGrain,max(transition,1.-lit))*(1.-.45*hair);
  return c*max(.035,graphite*(1.-edge));
}
fn plantPaint(v: Surface) -> vec4f {
  let t = saturate(v.uv.x);
  let side = clamp(v.uv.y,-1.,1.);
  let blade = v.uv1.x<1.5;
  // Match the strip coordinates and width filter in garden.ts.
  var pigment = vec3f(1.);
  if (blade || (v.uv1.x>2.5 && v.uv1.x<5.5)) && v.root.z>1.5 && f.material.x>0. {
    let at = vec2f(.82*t,.19*side)+v.uv1.y*vec2f(.37,.61);
    let ink = textureSampleLevel(garden,repeatLinear,at,max(0.,log2(96./v.root.z))).rg-.5;
    let amount = f.material.x*smoothstep(1.5,8.,v.root.z);
    pigment += amount*(1.38*ink.r+vec3f(.64,.12,-.42)*ink.g);
  }
  if v.uv1.x>=2.5 { return vec4f(v.colour.rgb*pigment,v.colour.a); }
  var base = max(mix(vec3f(dot(v.paper,luma)),v.paper,f.wall.y),vec3f(0))*.93;
  let height = max(v.root.x,0.)+select(0.,.40*t,blade);
  var alpha = mix(.16,1.,smoothstep(0.,.11,height));
  var shadow = 1.;
  if blade {
    let uv = vec2f(t,(v.uv1.y+.5+.5*side)/4.);
    let pixel = 1./max(v.root.z,1.);
    let lod = clamp(log2(64.*pixel),0.,4.);
    let stroke = textureSampleLevel(mask,clampLinear,uv,lod).rg;
    alpha *= mix(1.,stroke.r,1.-smoothstep(.09,.44,pixel));
    shadow = stroke.g;
    base *= (1.+v.colour.rgb*mix(t,t*t,.7))*pigment;
  }
  if f.material.z>0. {
    let pull = .26*f.sun.xz;
    let beam = f.sun.w*smoothstep(0.,.25,f.sun.y);
    let strength = shadow*v.root.y*(1.-smoothstep(0.,.25,v.root.x));
    base *= 1.-(.22+.13*exp(-8.*dot(pull,pull))*beam)*strength*vec3f(1,.85,.51);
  }
  return vec4f(base,alpha);
}
