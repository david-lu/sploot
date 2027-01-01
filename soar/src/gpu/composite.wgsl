// Resolved multisample buffers. Coverage is stored independently from
// alpha-to-coverage, which also attenuates the colour target's alpha.
@group(1) @binding(0) var cloudRGB: texture_2d<f32>;
@group(1) @binding(1) var cloudNear: texture_2d<f32>;
@group(1) @binding(2) var cloudDrag: texture_2d<f32>;
@group(1) @binding(3) var opaque: texture_2d<f32>;
@group(1) @binding(4) var worldDepth: texture_depth_multisampled_2d;
@group(3) @binding(3) var cloudDist: texture_2d<f32>;
// Filter the foreground's premultiplied depth and coverage exactly like
// the total. A raw centre sample can be on the other side of a soft rim.
struct Paint { rgb: vec3f, data: vec4f, front: vec2f }
fn foreground(uv: vec2f) -> vec2f { return textureSampleLevel(cloudNear,clampLinear,uv,0).ba; }
fn depthAt(uv: vec2f) -> vec4f { return textureSampleLevel(cloudDist,clampLinear,uv,0); }
fn colourAt(uv: vec2f) -> vec3f { return textureSampleLevel(cloudRGB,clampLinear,uv,0).rgb; }
fn frontOf(d: vec4f) -> f32 { return select(6e4,d.x/max(.001,d.a),d.a>.001); }
// Size and place strokes on the visible bank. A changing mean can drag
// the paint by metres as a thin puff passes in front of a distant rim.
fn rimDepth(data: vec4f, front: vec2f) -> f32 {
  let back = data.xw-front;
  return select(frontOf(data),back.x/max(.001,back.y),back.y>.001);
}
// Never interpolate rim coordinates between two unrelated puffs. The
// bank keeps its own coordinate. In open sky use the close surface point.
fn rimWorld(uv: vec2f, coverage: f32, metres: f32) -> vec3f {
  let rim = textureSampleLevel(cloudNear,clampLinear,uv,0);
  let back = coverage-rim.a;
  if back<=.001 { return f.eye.xyz+rayAt(uv*f.screen.xy)*metres; }
  return vec3f((rim.x+rim.y)/back,0,0);
}
// The first pass reads the multisample resolves. Keep paint, the two
// depths and real sample coverage together for every subsequent tap.
@group(1) @binding(3) var rawDist: texture_2d<f32>;
fn colourReach(data: vec4f) -> f32 {
  return mix(1.,f.colourStroke.x,smoothstep(0.,.12,data.z/max(data.a,.001)));
}
struct Pull { delta: vec4f, edge: f32 }
fn colourBoundary(uv: vec2f, paint: Paint, direction: f32, radius: f32) -> Pull {
  let data = paint.data;
  if data.a<.5 { return Pull(vec4f(0),0); }
  var boundary = 0.;
  let centre = vec4f(sqrt(max(vec3f(0),paint.rgb/data.a)),data.z/data.a);
  var weight = 0.;
  var pull = vec4f(0);
  for (var i=0; i<4; i++) {
    let axis = select(vec2f(0,1),vec2f(1,0),i<2);
    let q = uv+axis*select(-radius,radius,i%2==0)/f.screen.xy;
    let tap = textureSampleLevel(rawDist,clampLinear,q,0);
    let coverage = max(.001,tap.a);
    let other = vec4f(sqrt(max(vec3f(0),colourAt(q)/coverage)),tap.z/coverage);
    let gap = abs(tap.x*data.a-data.x*tap.a);
    let reach = tap.y*data.a+data.y*tap.a;
    let same = tap.a*(1.-smoothstep(.5,1.5,gap/max(reach,.001)));
    let delta = other-centre;
    let scale = max(length(other.rgb+centre.rgb),1e-5);
    let contrast = length(delta.rgb)/scale;
    let shade = min(centre.a,other.a);
    let edge = same*smoothstep(.018+.024*shade,.055+.05*shade,contrast);
    boundary = max(boundary,edge);
    let value = dot(delta.rgb,luma)/scale;
    let w = edge*smoothstep(0.,.01,sign(direction)*value);
    pull += w*delta*min(1.,.12/max(contrast,.001));
    weight += w;
  }
  return Pull(pull/max(weight,1.),boundary);
}
struct Resolved {
  @location(0) colour: vec4f,
  @location(1) data: vec4f,
  @location(2) near: vec4f,
}
@fragment fn resolveCloud(@builtin(position) pixel: vec4f) -> Resolved {
  let uv = pixel.xy/f.screen.xy;
  let px = vec2i(pixel.xy);
  var c = Paint(textureLoad(cloudRGB,px,0).rgb,textureLoad(rawDist,px,0),vec2f(0));
  var near = textureLoad(cloudNear,px,0);
  let original = c;
  let press = textureSampleLevel(cloudDrag,clampLinear,uv,0).argb;
  let drag = (press.r*255.-128.*c.data.a)/127.;
  if abs(drag)>.001 && c.data.a>=.5 {
    let wet = smoothstep(0.,.4,f.folds.z);
    let breadth = press.a/max(c.data.a,.001);
    let close = 1.-smoothstep(215.,655.,frontOf(c.data));
    var radius = mix(f.folds.x,1.85*f.folds.y,close);
    radius = mix(min(3.,radius),radius,breadth);
    let dry = min(clamp(f.screen.y/165.,3.,5.)*(.86+.4*f.strokes.x),6.);
    let reach = mix(dry,radius*(.47+.53*abs(drag)),wet)*colourReach(c.data);
    var pull = colourBoundary(uv,c,drag,reach).delta;
    if wet>0. && reach>5. {
      let body = colourBoundary(uv,c,drag,min(6.,reach*.41));
      let taper = smoothstep(5.,13.,reach)*.64*wet;
      let localEdge = mix(1.,body.edge,smoothstep(5.,10.,reach));
      pull = mix(pull*localEdge,body.delta,taper);
    }
    let pigment = sqrt(max(vec3f(0),c.rgb/c.data.a))+abs(drag)*pull.rgb;
    c.rgb = pigment*pigment*c.data.a;
    c.data.z += abs(drag)*pull.a*c.data.a;
  }
  // Fill pinholes inside a bank with the same 3x3 box as the reference.
  {
    var nearSum = vec4f(0);
    var outer = vec4f(0);
    var next = vec4f(0);
    for (var y=-1;y<=1;y+=2) { for (var x=-1;x<=1;x+=2) {
      let q = uv+vec2f(f32(x),f32(y))*(2./3.)/f.screen.xy;
      outer += textureSampleLevel(cloudRGB,clampLinear,q,0)*.25;
      next += textureSampleLevel(rawDist,clampLinear,q,0)*.25;
      nearSum += textureSampleLevel(cloudNear,clampLinear,q,0)*.25;
    }}
    if c.data.a>=.999 && next.a>=.999 {
      let blend = f.transition.w*max(f.cloud.z,nearby(c.data.x))*smoothstep(28.,74.,c.data.x)
                 *mix(1.-smoothstep(215.,655.,c.data.x),puffJoin(c.data.x),.5)*(1.-smoothstep(.25,.75,abs(c.data.x-next.x)/c.data.y));
      c.rgb = mix(c.rgb,outer.rgb,blend);
      c.data.z = mix(c.data.z,next.z,blend);
    }
    // Smooth depth and coverage breaks without switching the entire
    // filter on for one partial sample. The fly-through goes on afterward.
    let edge = abs(next.x-c.data.x)/max(next.y,1.);
    let weight = .88*smoothstep(0.,.45,edge);
    c.rgb = mix(c.rgb,outer.rgb,weight);
    c.data = mix(c.data,next,weight);
    near = mix(near,nearSum,weight);
  }
  if f.colourStroke.y>0. && original.data.a>=.999 {
    c.rgb = brushColour(uv,c.rgb,original,rawDist);
  }
  return Resolved(vec4f(c.rgb,c.data.a),c.data,near);
}

// The nearest edge of a bank nearer than RIM_DISTANCE, flooded out from
// the edges at half resolution (nearField.ts). The edge is where the bank
// covers half a pixel, and the distance is in pixels.
@group(1) @binding(8) var<storage, read> nearEdges: array<vec2f>;
struct NearEdge { uv: vec2f, pixels: f32, found: bool, metres: f32 }
fn nearEdge(uv: vec2f) -> NearEdge {
  let full = nearEdges[0];
  let size = vec2i(nearEdges[1]);
  let here = uv*full;
  // Check the four cells around this pixel, so the answer does not step
  // from one cell to the next.
  let base = vec2i(floor(here*.5-.5));
  var best = vec2f(-1);
  var closest = 1e30;
  for (var k=0;k<4;k++) {
    let cell = clamp(base+vec2i(k%2,k/2),vec2i(0),size-1);
    let seed = nearEdges[2+cell.y*size.x+cell.x];
    let d = here-seed;
    if seed.x>=0. && dot(d,d)<closest { closest = dot(d,d); best = seed; }
  }
  if best.x<0. { return NearEdge(vec2f(0),1e9,false,6e4); }
  // The edge pixel is half sky or half the bank behind. Its bank is the
  // nearer of the pixels either side of it.
  let across = 2.*normalize(here-best+vec2f(1e-4,0))/full;
  let at = best/full;
  let metres = min(frontOf(depthAt(at+across)),frontOf(depthAt(at-across)));
  return NearEdge(at,sqrt(closest)*f.screen.y/full.y,true,metres);
}
// A nearer bank's rim reaches over this pixel as far as its own scale
// allows (rimScale). Grow to that scale near its edge and back to this
// pixel's own across the outer part of the reach. The distance changes
// smoothly as the view moves, so the reach does too.
fn rimGrowAround(uv: vec2f, centre: f32) -> f32 {
  let grow = rimScale(centre);
  let edge = nearEdge(uv);
  if !edge.found { return grow; }
  let bank = edge.metres;
  if bank*1.5>centre { return grow; }
  let scale = rimScale(bank);
  let most = f.edgeWash.y*f.layers.y*SOFT_REACH*(1.+FAR_BRUSH)*scale;
  return max(grow,mix(grow,scale,1.-smoothstep(.6*most,most,edge.pixels)));
}
fn soften(uv: vec2f, c: Paint, grow: f32) -> Paint {
  let radius = f.folds.w*f.layers.y*grow/f.screen.xy;
  var outer = vec4f(0);
  var lo = c.data.a;
  var hi = lo;
  for (var k=0;k<8;k++) {
    let a = f32(k)*.7853982+.39;
    let d = depthAt(uv+vec2f(cos(a),sin(a))*radius);
    outer += d;
    lo = min(lo,d.a);
    hi = max(hi,d.a);
  }
  let partial = 1.-abs(c.data.a*2.-1.);
  let amount = max(smoothstep(.02,.2,hi-lo),smoothstep(.05,.4,partial));
  if amount<=0. { return c; }
  var rgb = c.rgb;
  var data = c.data+outer*.35;
  var front = c.front;
  for (var k=0;k<8;k++) {
    let a = f32(k)*.7853982;
    let outside = uv+vec2f(cos(a+.39),sin(a+.39))*radius;
    let q = uv+vec2f(cos(a),sin(a))*radius*.5;
    rgb += colourAt(outside)*.35+colourAt(q)*.7;
    data += depthAt(q)*.7;
    front += foreground(outside)*.35+foreground(q)*.7;
  }
  return Paint(mix(c.rgb,rgb/9.4,amount),mix(c.data,data/9.4,amount),mix(c.front,front/9.4,amount));
}

// Four bilinear samples approximate the two rings in soften. Keep depth,
// coverage and pigment together so nearby walls stay out of the wash.
fn softRim(uv: vec2f, c: Paint, sky: bool, grow: f32) -> Paint {
  // Switch to the full filter for extra-wide strokes to avoid double edges.
  if f.folds.w*grow>4.5 { return soften(uv,c,grow); }
  let r = .54*f.folds.w*grow*f.layers.y/f.screen.xy;
  var data = vec4f(0);
  var colour = vec4f(0);
  var front = vec2f(0);
  var variation = 0.;
  var separation = 0.;
  for (var k=0;k<4;k++) {
    let q = uv+select(-r,r,vec2(k<2,k%2==0));
    let tap = depthAt(q);
    variation = max(variation,abs(tap.a-c.data.a));
    separation = max(separation,abs(tap.x*c.data.a-c.data.x*tap.a));
    data += tap;
    colour += textureSampleLevel(cloudRGB,clampLinear,q,0);
    front += foreground(q);
  }
  let rim = .85*smoothstep(.01,.16,variation);
  // A second bank can fill every uncovered sample. Look for a depth
  // discontinuity or partial MSAA coverage in the colour target. Avoid
  // interpolating two different cloud depths across a solid object.
  let split = smoothstep(0.,.08,data.a-colour.a);
  let overlap = smoothstep(.04,.14,separation/max(c.data.x,1.));
  let w = max(rim,select(0.,.85*max(split,overlap),sky));
  return Paint(mix(c.rgb,colour.rgb*.25,w),mix(c.data,data*.25,w),mix(c.front,front*.25,w));
}

// Against another bank, retain only the nearer puff in the stroke.
fn fringeCoverage(tap: vec4f, back: f32) -> f32 {
  let separation = (back-frontOf(tap))/max(1.,min(back,520.));
  return tap.a*smoothstep(.08,.23,separation);
}
fn localWash(uv: vec2f) -> vec3f {
  return vec3f(textureSampleLevel(cloudDrag,clampLinear,uv,0).gb,depthAt(uv).a);
}
// Patches a few hundred metres across set how far a distant rim frays.
// Smaller ones break up each patch.
fn raggedRim(world: vec3f) -> f32 {
  let broad = wetness(world.zxy*.83+vec3f(71,-133,40),1.);
  let fine = wetness(world.yzx*3.1+vec3f(-17,59,23),1.);
  return smoothstep(.2,.8,.62*broad+.38*fine);
}
// Keep a continuous base and let pigment vary the length of the tip.
fn rimPaint(ink: f32, width: f32, dist: f32, layered: bool) -> f32 {
  let load = mix(select(.16,.38,layered),1.,ink);
  return load*(1.-smoothstep(0.,width*mix(.35,1.,ink),dist));
}
struct Fringe { paint: Paint, wash: f32, overlap: vec3f }
// With cached light, four neighbours find the colour folds and tell flat
// areas from silhouettes and overlapping banks. Only those take the full
// stroke. All deltas are premultiplied by both coverages.
// `unsmudged` is this pixel's paint before the smudge. The neighbours are
// read unsmudged, so find the folds against it. Comparing them with the
// smudged paint would mark every smudge as a fold and pull the old
// boundary back as a hard line.
fn paintedEdges(uv: vec2f, c: Paint, unsmudged: vec3f, alpha: f32, wash: f32, sky: bool, grow: f32) -> Fringe {
  var result = Fringe(c,wash,vec3f(0));
  let centre = frontOf(c.data);
  let close = 1.-smoothstep(215.,655.,centre);
  let width = mix(f.folds.x,1.85*f.folds.y,close)*colourReach(c.data);
  let reachPx = mix(f.edgeWash.y*f.layers.y,width,smoothstep(0.,.4,f.folds.z));
  let radius = reachPx/f.screen.xy;
  var light = vec4f(0);
  var dark = vec4f(0);
  var change = min(c.data.a,1.-c.data.a);
  var split = c.data.a-alpha;
  let base = vec4f(unsmudged,c.data.z);
  for (var k=0;k<4;k++) {
    let axis = select(vec2f(0,1),vec2f(1,0),k<2);
    let dir = select(axis,-axis,k%2==0);
    let q = uv+dir*radius;
    let tap = depthAt(q);
    change = max(change,abs(tap.a-c.data.a));
    let gap = abs(tap.x*c.data.a-c.data.x*tap.a);
    let reach = tap.y*c.data.a+c.data.y*tap.a;
    let same = 1.-smoothstep(.5,1.5,gap/max(reach,.001));
    let colour = textureSampleLevel(cloudRGB,clampLinear,q,0);
    split = max(split,max(tap.a-colour.a,1.-same));
    let delta = (vec4f(colour.rgb,tap.z)*c.data.a-base*tap.a)*same;
    let value = dot(delta.rgb,luma);
    light = select(light,delta,value>dot(light.rgb,luma));
    dark = select(dark,delta,value<dot(dark.rgb,luma));
  }
  // Reuse the brush taps to skip filtering across flat areas.
  let silhouette = change>0. || f.folds.w*f.layers.y*grow>reachPx;
  if f.folds.w>0. && (silhouette || (sky && split>.001)) {
    result.paint = softRim(uv,c,sky,grow);
  }
  let scale = max(dot(c.rgb,luma),1e-5);
  let contrast = max(dot(light.rgb,luma),-dot(dark.rgb,luma))/scale;
  let shade = c.data.z/max(c.data.a,.001);
  let edge = smoothstep(.072+.096*shade,.22+.20*shade,contrast);
  let quality = max(f.cloud.z,nearby(centre));
  if edge>0. && c.data.a>=.5 && quality>0. {
    // The close layer attenuates the bank's drag and supplies no drag of
    // its own. Subtract the neutral value only for the visible bank.
    let marks = textureSampleLevel(cloudDrag,clampLinear,uv,0);
    let drag = (marks.a*255.-128.*(c.data.a-c.front.y))/(127.*c.data.a);
    let pull = select(dark,light,drag>0.);
    let strength = edge*quality*abs(drag)*min(1.,.38*scale/max(abs(dot(pull.rgb,luma)),1e-5));
    let delta = pull*(strength*mix(.25,1.,marks.b/c.data.a));
    let feather = 1.-smoothstep(0.,.55,abs(result.paint.data.a-c.data.a));
    let coverage = min(1.,result.paint.data.a/c.data.a)*feather;
    result.paint.rgb += delta.rgb*coverage;
    result.paint.data.z += delta.a*coverage;
  }
  // A distant brush reaches farther than a colour fold. Look that far for
  // a rim, but leave the fold its own neighbours. Colour pulled from four
  // times the distance turns a soft boundary into dark blotches.
  let far = SOFT_REACH*(1.+FAR_BRUSH)*rimScale(centre);
  if wash>0. && far>1.01 && change<=0. {
    for (var k=0;k<4;k++) {
      let dir = select(vec2f(-.7071),vec2f(.7071),vec2(k<2,k%2==0));
      let tap = depthAt(uv+dir*radius*far);
      change = max(change,abs(tap.a-c.data.a));
      let gap = abs(tap.x*c.data.a-c.data.x*tap.a);
      let reach = tap.y*c.data.a+c.data.y*tap.a;
      split = max(split,smoothstep(.5,1.5,gap/max(reach,.001)));
    }
  }
  if wash>0. && centre<RIM_DISTANCE {
    let fringe = ownNearRim(uv,result.paint,wash,centre);
    result.paint = fringe.paint;
    result.wash = fringe.wash;
  } else if wash>0. && (change>0. || (sky && split>.001)) {
    let fringe = paintFringe(uv,result.paint,wash,sky,rimScale(centre),6e4);
    result.paint = fringe.paint;
    result.wash = fringe.wash;
    result.overlap = fringe.overlap;
  }
  if wash>0. { result = nearRim(uv,result,wash,sky,centre); }
  return result;
}
// A nearer bank's wider rim reaches out over this pixel. Lay it over the
// stroke this pixel's own bank left, and only from that nearer bank, so a
// farther outline is never judged at the wider reach. The flooded edge
// gives the direction and distance to it exactly, so the stroke stays put
// as the view moves.
// Over a farther bank the stroke is laid in compose (overlap). Keep the
// stronger of the two.
// The inner side of a near bank's own rim, from the same flooded edge. A
// search this wide from each pixel would flip as the view moves.
fn ownNearRim(uv: vec2f, c: Paint, wash: f32, centre: f32) -> Fringe {
  let result = Fringe(c,wash,vec3f(0));
  let edge = nearEdge(uv);
  if !edge.found { return result; }
  let metres = edge.metres;
  // Only this pixel's own bank, not one beside it at another depth.
  if abs(log2(metres/centre))>.6 { return result; }
  let scale = SOFT_REACH*(1.+FAR_BRUSH)*rimScale(metres);
  let reach = f.edgeWash.y*f.layers.y*scale;
  if edge.pixels>=reach { return result; }
  // Into the bank, away from its edge.
  let n = normalize((uv-edge.uv)*f.screen.xy+vec2f(1e-4,0));
  return laidStroke(uv,result,n,reach/f.screen.xy,scale,-edge.pixels/reach,false,1e6,centre,metres,3.2,6e4);
}
fn nearRim(uv: vec2f, own: Fringe, wash: f32, sky: bool, centre: f32) -> Fringe {
  let edge = nearEdge(uv);
  if !edge.found { return own; }
  let metres = edge.metres;
  if metres*1.5>centre { return own; }
  let scale = SOFT_REACH*(1.+FAR_BRUSH)*rimScale(metres);
  let radius = f.edgeWash.y*f.layers.y*scale/f.screen.xy;
  let reach = f.edgeWash.y*f.layers.y*scale;
  if edge.pixels>=reach { return own; }
  let n = normalize((edge.uv-uv)*f.screen.xy+vec2f(1e-4,0));
  let dist = edge.pixels/reach;
  let layered = own.paint.data.a>.5;
  // Over a farther bank, lay it only where the sky shows behind.
  if layered && !sky { return own; }
  var start = Fringe(own.paint,wash,vec3f(0));
  if layered { start.wash *= smoothstep(.75,1.,own.paint.data.a); }
  let wide = laidStroke(uv,start,n,radius,scale,dist,layered,select(1e6,centre,layered),centre,metres,3.2,6e4);
  var result = own;
  result.paint = wide.paint;
  if wide.overlap.z>own.overlap.z { result.overlap = wide.overlap; }
  return result;
}
fn paintFringe(uv: vec2f, c: Paint, wash: f32, sky: bool, grow: f32, limit: f32) -> Fringe {
  var result = Fringe(c,wash,vec3f(0));
  let centre = frontOf(c.data);
  // Open sky has no depth of its own. Search the full reach of the brush at
  // this scale (rimScale), then shorten the stroke for the bank it finds.
  // Leave a bank farther than limit to its own, narrower pass.
  let scale = SOFT_REACH*(1.+FAR_BRUSH)*grow;
  let radius = f.edgeWash.y*f.layers.y*scale/f.screen.xy;
  var inward = vec2f(0);
  var nearer = vec2f(0);
  var nearest = centre;
  for (var k=0;k<8;k++) {
    let a = f32(k)*.7853982;
    let dir = vec2f(cos(a),sin(a));
    let tap = depthAt(uv+dir*radius);
    inward += dir*tap.a;
    nearer += dir*fringeCoverage(tap,centre);
    nearest = min(nearest,frontOf(tap));
  }
  let contour = length(inward);
  let layered = contour<.25;
  if layered {
    if !sky || c.data.a<=.75 || dot(nearer,nearer)<.001 { return result; }
    result.wash *= smoothstep(.75,1.,c.data.a)*(1.-smoothstep(0.,.25,contour));
    inward = nearer;
  } else {
    result.wash *= smoothstep(.25,.55,contour);
  }
  let back = select(1e6,centre,layered);
  for (var k=0;k<8;k++) {
    let a = (f32(k)+.5)*.7853982;
    let dir = vec2f(cos(a),sin(a));
    inward += dir*fringeCoverage(depthAt(uv+dir*radius*.56),back);
  }
  let span = length(inward);
  if span<.05 { return result; }
  // Find the contour coarsely, then refine it within a few cloud texels.
  let n = inward/span;
  let stroke = n*radius;
  var inside = 0.;
  for (var k=0;k<8;k++) {
    inside += fringeCoverage(depthAt(uv+stroke*(f32(k)*.25-.875)),back);
  }
  var dist = 1.-.25*inside;
  var fine = 0.;
  for (var k=0;k<6;k++) {
    fine += fringeCoverage(depthAt(uv+stroke*(dist+(f32(k)-2.5)*.052)),back);
  }
  dist += (3.-fine)*.052;
  return laidStroke(uv,result,n,radius,scale,dist,layered,back,centre,nearest,span,limit);
}
// Lay the rim stroke for a contour `dist` strokes away along n.
fn laidStroke(uv: vec2f, start: Fringe, n: vec2f, radius: vec2f, scale: f32, dist: f32, layered: bool,
              back: f32, centre: f32, nearest: f32, span: f32, limit: f32) -> Fringe {
  var result = start;
  let c = start.paint;
  let stroke = n*radius;
  let root = uv+stroke*(dist+.24);
  let tap = depthAt(root);
  let front = foreground(root);
  let metres = rimDepth(tap,front);
  if result.wash<=0. || metres>limit { return result; }
  let along = vec2f(-n.y,n.x)*radius*.38;
  let local = localWash(root)+.6*(localWash(root-along)+localWash(root+along));
  let wet = local.x/max(local.z,.001);
  var width = clamp(local.y/max(local.z,.001),.03,1.);
  if layered { width = mix(min(.5,5./f.edgeWash.y),1.,width); }
  // Leave some stretches of the rim nearly crisp and pull long flicks from
  // others. The dry stretches keep a lighter touch.
  // Seed the stroke from the puff, not the point where the view grazes it.
  let world = rimWorld(root,tap.a,metres);
  let ragged = raggedRim(world);
  // A distant rim is a soft wash where the paint was wet. A dry stretch
  // keeps a shorter stroke and its bristles.
  let dry = dryBrush(world);
  var soft = 1.-.7*dry;
  // One lobe over another of the same cloud lands on wet paint, so the
  // stroke blends in at any distance. Bristles there would leave hard
  // lines inside the cloud, where the smudge has softened everything else.
  if layered { soft = max(soft,1.-smoothstep(.6,1.2,abs(log2(centre/metres)))); }
  // The crisp stretches keep their width as the soft ones reach farther.
  width *= brushReach(metres)*mix((.12+.2*soft)/SOFT_REACH,1.,ragged)*(1.-.45*dry)/scale;
  result.wash *= mix(.45,1.,smoothstep(.29,.55,wet));
  if result.wash<=0. || abs(dist)>=width { return result; }
  // Keep both the colour and the brush marks on the foreground bank.
  let pool = uv+stroke*(.55+.5*dist);
  let other = depthAt(pool);
  let weight = .45*fringeCoverage(other,back)/max(other.a,.001);
  let pigment = (textureSampleLevel(cloudDrag,clampLinear,root,0).r
                +weight*textureSampleLevel(cloudDrag,clampLinear,pool,0).r)/max(tap.a+weight*other.a,.001);
  let ink = rimInk(world,metres,nearest,dist,pigment,wet,soft);
  let pressure = result.wash*smoothstep(.1,3.2,span)*tap.a;
  // Up close the rim is a loaded stroke laid over the sky. A soft rim
  // thins on both sides of the contour, so the bank fades into the sky.
  // A lighter touch narrows that fade instead of leaving a faint halo
  // beside a crisp edge.
  let reach = max(width*mix(.5,1.,ink)*pressure,1.5/(radius.y*f.screen.y));
  let fade = 1.-smoothstep(-reach,reach,dist);
  let add = mix(pressure*rimPaint(ink,width,dist,layered),fade,soft);
  if layered {
    // Apply the other bank's own lighting and haze in compose.
    result.overlap = vec3f(root,add*fringeCoverage(tap,back));
  } else {
    let lift = .73*pressure*(1.-ink)*(1.-smoothstep(0.,.74*width,-dist));
    let lay = add*(1.-c.data.a);
    // Past the contour there should be open sky. Where the bank still
    // covers the pixel, the contour was misjudged at a gap between puffs.
    // Thinning it there would cut a dark hole through the cloud.
    let solid = c.data.a*smoothstep(-.5*reach,.5*reach,dist);
    let keep = mix(1.-lay-lift,1.-(1.-fade)*(1.-solid),soft);
    // The stroke carries the smudged paint of the bank it comes from. Raw
    // paint here would leave a seam of the unsmudged shade along the rim.
    // Under a fully covered pixel nothing is laid, so skip the smudge there.
    var carried = colourAt(root);
    if lay>.001 { carried = smudge(root,Paint(carried,tap,front)).rgb; }
    result.paint = Paint(c.rgb*keep+carried*lay,c.data*keep+tap*lay,c.front*keep+front*lay);
  }
  return result;
}

// Smudge the wet paint with a loaded brush. Each pixel mixes with the
// paint upstream of it, along one of two directions fixed in the world.
// How far it reaches changes smoothly from one streak to the next and
// hardly at all along a streak, and it pulls either way. So a boundary
// between two shades is combed forward and back into soft fingers. Flat
// colour stays flat.
//
// The reach is a smooth field with no edges of its own, so the smudge can
// add none. Do not mask it with strokes or dabs: their edges show as hard
// lines and rings.
//
// The streaks have one size, fixed on the cloud, and only the reach grows
// with distance to stay the same length on the page. Do not cross-fade
// between sizes by distance as the rim bristles do: the whole blend then
// shifts as the camera flies toward a cloud, and it flickers.
const SMUDGE_REACH = 9.;
const SMUDGE_TAPS = 12;
const FIRST_ALONG = vec3f(.902,0,.431);
const SECOND_ALONG = vec3f(-.25,.5,.829);
fn smudgeDrag(world: vec3f, scale: f32) -> vec3f {
  let q = world/scale;
  let a = vec3f(dot(q,FIRST_ALONG),dot(q,vec3f(-.431,0,.902)),-q.y);
  let b = vec3f(dot(q,SECOND_ALONG),dot(q,vec3f(-.958,0,-.288)),dot(q,vec3f(-.144,-.866,.478)));
  let first = sin(.09*a.y+1.7*sin(.061*a.z+.4)+.011*a.x)+.6*sin(.17*a.z-1.3*sin(.05*a.y)+.008*a.x+2.1);
  let second = sin(.057*b.y+1.5*sin(.043*b.z+1.9)+.007*b.x+.8)+.6*sin(.11*b.z-1.2*sin(.034*b.y)+.006*b.x+4.4);
  // Some stretches of a cloud are worked more than others.
  let worked = .65+.35*sin(.013*q.x+.021*q.y+.017*q.z+1.3*sin(.009*q.z-.011*q.x));
  return scale*worked*(first*FIRST_ALONG+second*SECOND_ALONG)/1.6;
}
fn smudge(uv: vec2f, c: Paint) -> Paint {
  if c.data.a<=0. || f.pigment.x<=0. { return c; }
  let metres = rimDepth(c.data,c.front);
  let pixel = uv*f.screen.xy;
  let ray = rayAt(pixel);
  let world = f.eye.xyz+ray*metres;
  let flow = smudgeDrag(world,f.pigment.y);
  // A near cloud is blended with longer strokes, as wide on the cloud as
  // its rims (rimScale), the way a painter works a large form with a big
  // mixing brush. More taps keep the longer drag from stepping.
  let drag = min(1.,f.pigment.x)*SMUDGE_REACH*max(1.,metres/320.)*rimScale(metres)*flow;
  // Find the step in pixels that moves this far across the surface.
  let ax = (rayAt(pixel+vec2f(1,0))-ray)*metres;
  let ay = (rayAt(pixel+vec2f(0,1))-ray)*metres;
  let xx = dot(ax,ax);
  let xy = dot(ax,ay);
  let yy = dot(ay,ay);
  var stride = vec2f(yy*dot(ax,drag)-xy*dot(ay,drag),xx*dot(ay,drag)-xy*dot(ax,drag))/max(xx*yy-xy*xy,1e-8);
  // Ease into the longest reach the taps can cover without leaving steps,
  // as a share of the picture so it does not change with the resolution.
  let far = length(stride);
  let most = .03*f.screen.y*rimScale(metres);
  stride *= most*(1.-exp(-far/most))/max(far,1e-4)/f.screen.xy;
  // Take paint only from where the drag runs the same way. Across a
  // silhouette the drag jumps, and the two sides would trade paint: lit
  // paint lands outside a lit lobe and shade inside it, and the swap
  // flickers as the camera moves. Compare the drag where the stroke ends,
  // and let each tap share that as far as its depth has moved toward the
  // end's.
  let end = rimDepth(depthAt(uv-stride),foreground(uv-stride));
  let other = smudgeDrag(f.eye.xyz+rayAt((uv-stride)*f.screen.xy)*end,f.pigment.y);
  let agree = smoothstep(0.,.5,dot(flow,other)/max(max(dot(flow,flow),dot(other,other)),1e-8));
  var rgb = c.rgb;
  var cover = c.data.a;
  for (var k=1;k<=SMUDGE_TAPS;k++) {
    let q = uv-stride*(f32(k)/f32(SMUDGE_TAPS));
    let tap = depthAt(q);
    let there = rimDepth(tap,foreground(q));
    // Only paint about twice as far away, or half as far, belongs to
    // another cloud. A tighter test leaves the paint in a gap between two
    // lobes unsmudged, as a hard line.
    var weight = 1.-smoothstep(.6,1.2,abs(log2(there/metres)));
    weight *= mix(1.,agree,saturate((there-metres)/(end-metres+select(1e-3,-1e-3,end<metres))));
    rgb += colourAt(q)*weight;
    cover += tap.a*weight;
  }
  return Paint(rgb*(c.data.a/max(cover,1e-5)),c.data,c.front);
}

fn outline(uv: vec2f, ray: vec3f, centre: Paint, c: Paint, wash: f32) -> Paint {
  let d0 = rimDepth(centre.data,centre.front);
  let byD = mix(1.,clamp(pow(1500./max(d0,1.),.7),.3,2.5),f.outline.w);
  let wob = outlineNoise((ray.xy+ray.z*vec2f(.73,-.42))*7.)-.5;
  let r = max(f.outline.x*byD*f.layers.y*(1.+.4*wob),.6);
  var edge = 0.;
  var ink = centre;
  for (var k=0;k<4;k++) {
    let a = f32(k)*1.5707964+.3927;
    let q = uv+vec2f(cos(a),sin(a))*r/f.screen.xy;
    let tap = depthAt(q);
    let silhouette = abs(tap.a-centre.data.a);
    let overlap = centre.data.a*tap.a*smoothstep(.1,.25,(frontOf(tap)-d0)/max(d0,1.));
    edge += max(silhouette,overlap);
    if tap.a>centre.data.a {
      let extra = tap.a-centre.data.a;
      ink.rgb += colourAt(q)*extra;
      ink.data += tap*extra;
      ink.front += foreground(q)*extra;
    }
  }
  edge = smoothstep(.12,3.7,edge*2.);
  if edge<=0. || ink.data.a<.001 { return c; }
  let w = ray*ray*ray*ray;
  let q = ray*(2./f.pigment.y);
  let lod = log2(max(1.,2.*f32(textureDimensions(grain).x)/(f.eye.w*f.pigment.y)));
  let tooth = dot(w,vec3f(textureSampleLevel(grain,repeatLinear,q.zy,lod).r,
                       textureSampleLevel(grain,repeatLinear,q.xz,lod).r,
                       textureSampleLevel(grain,repeatLinear,q.xy,lod).r))/(w.x+w.y+w.z);
  let grainAmount = min(1.,f.outline.z*f.pigment.x);
  let line = edge*mix(.48,1.,smoothstep(0.,.25,f.outline.y))*mix(1.-grainAmount,1.,smoothstep(.25,.75,tooth));
  let strength = line*mix(1.,smoothstep(.5,1.,c.data.a),wash)*max(f.shadows.w,nearby(rimDepth(ink.data,ink.front)));
  return Paint(mix(c.rgb,ink.rgb*(1.-f.outline.y)/ink.data.a,strength),
               mix(c.data,ink.data/ink.data.a,strength),mix(c.front,ink.front/ink.data.a,strength));
}

fn layersAt(uv: vec2f, data: vec4f) -> vec4f {
  return splitLayers(foreground(uv),data);
}
fn splitLayers(close: vec2f, data: vec4f) -> vec4f {
  let other = data.a-close.y;
  let mean = data.x/max(data.a,.001);
  if min(close.y,other)<.001 || abs(close.x-mean*close.y)<.25*data.a { return vec4f(mean,mean,0,1); }
  return vec4f(close.x/close.y,(data.x-close.x)/other,close.y/data.a,other/data.a);
}
fn contact(pair: vec4f, here: f32, d: vec4f) -> f32 {
  let span = max(d.y/max(d.a,.001),1.);
  return dot(pair.zw,saturate((here-pair.xy)/span));
}
fn cloudContact(uv: vec2f, here: f32, pair: vec4f, data: vec4f) -> f32 {
  var sum = 2.*contact(pair,here,data);
  var weight = 2.;
  for (var y=-1;y<=1;y+=2) { for (var x=-1;x<=1;x+=2) {
    let q = uv+vec2f(f32(x),f32(y))*.75/f.screen.xy;
    let tap = depthAt(q);
    sum += tap.a*contact(layersAt(q,tap),here,tap);
    weight += tap.a;
  }}
  return sum/weight;
}
fn layerWeight(ray: vec3f, d: f32) -> f32 {
  let p = f.eye.xyz+ray*d;
  let edge = max(abs(p.x),abs(p.z))-.5*f.sea.z;
  let blend = smoothstep(-800.,0.,edge)*(1.-smoothstep(f.sea.x+f.sea.y,f.sea.x+f.sea.y+100.,p.y))
             *smoothstep(400.,1400.,d)*smoothstep(0.,.2,-ray.y);
  return (1.-smoothstep(.55,.9,d/f.air.y))*(1.-blend*f.sea.w);
}
fn resolveEdge(bg: vec3f, fg: vec3f, coverage: f32) -> vec3f {
  if coverage<=0. { return bg; }
  if coverage>=1. { return fg; }
  let a = 1./(max(bg,vec3f(0))+f.layers.z);
  let b = 1./(max(fg,vec3f(0))+f.layers.z);
  return 1./mix(a,b,coverage)-f.layers.z;
}

// The contour and the optional colour stroke use the same bristles.
// Vary the brush load slowly along the edge and quickly across it.
fn contourPaint(p: vec3f, across: f32, lod: f32) -> f32 {
  var q = p/168.;
  q += .035*f.edgeBrush.z*sin(q.yzx*2.+q.zxy);
  let sweep = textureSampleLevel(dabs,repeatLinear,q+vec3f(0.,across*.22,0.),lod).r;
  let tip = textureSampleLevel(dabs,repeatLinear,q.zxy*1.82+vec3f(across*.57,0.,0.),lod+.55).r;
  return clamp(2.94*(sweep-.5)+2.03*(tip-.5),-1.,1.);
}

// At a mixed pixel the resolved depth can jump between banks as we pan.
// Fade the bristles when the root falls behind the nearest surface by
// several brush widths. The pigment painted before MSAA resolve stays put.
fn contourWeight(metres: f32, nearest: f32) -> f32 {
  let offset = (metres-nearest)/(f.pigment.y*f.edgeBrush.x);
  return 1.-smoothstep(4.,40.,offset);
}

fn rimInk(world: vec3f, metres: f32, nearest: f32, dist: f32, pigment: f32, wet: f32, wash: f32) -> f32 {
  let base = .66+.76*(pigment-.5);
  // Double the brush with each doubling of distance from 320 m, and halve
  // it with each halving nearer. Each size stays fixed on the cloud and the
  // two nearest sizes cross-fade, so the marks keep a steady width on the
  // page and a near rim keeps fine bristles.
  let octave = log2(max(metres,20.)/320.);
  let size = exp2(floor(octave));
  let detail = 1.-smoothstep(4.,40.,(metres-nearest)/(size*f.pigment.y*f.edgeBrush.x));
  if detail<=0. { return saturate(base); }
  let scale = f.pigment.y*f.edgeBrush.x*size;
  let foot = metres/(f.eye.w*scale);
  let soft = f.edgeWash.w*(1.-smoothstep(.51,.76,wet));
  let lod = log2(max(1.,foot*f32(textureDimensions(dabs).x)/120.)+edgeBlur(world)+1.85*soft);
  let across = dist*min(1.,f.edgeWash.y/16.)/(f.pigment.y*f.edgeBrush.x);
  var bristles = contourPaint(world/scale,across,lod);
  let next = fract(octave);
  if next>0. { bristles = mix(bristles,contourPaint(world/(2.*scale),across,max(0.,lod-1.)),next); }
  // Single bristles show in a loaded stroke. A soft wash blends them.
  return saturate(base+.52*(1.-.8*wash)*bristles*detail);
}

// Trace the depth step across two opaque banks. The sampled colour stays
// attached to its depth so the two sides get their own light and haze.
fn brushJoin(uv: vec2f, data: vec4f, previous: vec3f) -> vec3f {
  let centre = frontOf(data);
  let radius = 2.5*f.folds.y;
  var strength = min(1.,f.edgeWash.x*f.pigment.x)*min(1.,1.65*f.layers.w*f.transition.w);
  strength *= smoothstep(2.,12.,radius);
  if strength<=0. { return previous; }
  var inward = vec2f(0);
  var nearest = centre;
  var farthest = centre;
  var coverage = data.a;
  for (var i=0; i<8; i++) {
    let angle = f32(i)*.7853982;
    let dir = vec2f(cos(angle),sin(angle));
    let tap = depthAt(uv+dir*radius/f.screen.xy);
    coverage = min(coverage,tap.a);
    if coverage<=.75 { return previous; }
    let d = frontOf(tap);
    nearest = min(nearest,d);
    farthest = max(farthest,d);
    inward += dir*(centre-d);
  }
  let gap = farthest-nearest;
  let span = max(max(2.5,.025*min(nearest,300.)),.012*nearest);
  if nearest>=3000. || gap<=span { return previous; }
  strength *= smoothstep(.4,1.,length(inward)/gap);
  if strength<=0. { return previous; }
  let stepUV = normalize(inward)*radius/f.screen.xy;
  var across = 0.;
  for (var i=0; i<6; i++) {
    let d = frontOf(depthAt(uv+stepUV*((f32(i)-2.5)/3.)));
    across += (.5-smoothstep(.22,.78,(d-nearest)/gap))/3.;
  }
  var root = uv-stepUV*across;
  for (var i=0; i<4; i++) {
    let d = frontOf(depthAt(root+stepUV*((f32(i)-1.5)*.095)));
    across += (.5-smoothstep(.22,.78,(d-nearest)/gap))*.095;
  }
  root = uv-stepUV*across;
  let frontUV = root+stepUV*.24;
  let backUV = root-stepUV*.24;
  let front = depthAt(frontUV);
  let back = depthAt(backUV);
  let metres = frontOf(front);
  let jump = frontOf(back)-metres;
  strength *= smoothstep(28.,74.,metres)*(1.-smoothstep(850.,3000.,metres))*max(f.cloud.z,nearby(metres));
  strength *= smoothstep(.30,.60,jump/gap)*smoothstep(span,2.2*span,jump);
  strength *= smoothstep(.75,1.,min(coverage,min(front.a,back.a)));
  if strength<=0. { return previous; }
  let other = vec3f(previous.xy,previous.z*(1.-smoothstep(0.,.5,strength)));
  let shade = smoothstep(.65,.98,min(front.z,back.z));
  let marks = textureSampleLevel(cloudDrag,clampLinear,frontUV,0).rgb/front.a;
  let wet = marks.y;
  let load = mix(1.,smoothstep(.29,.55,wet),f.edgeWash.w);
  var width = mix(min(.5,3./radius),1.,saturate(marks.z));
  width = mix(.58,1.15,shade)*mix(.66*shade,1.,width);
  width *= min(1.,46.*f.eye.w/max(radius*metres,.001));
  across /= width*mix(.68,1.,load);
  strength *= mix(.85*shade,1.,smoothstep(0.,.19,load))*(1.-smoothstep(.5,.94,abs(across)));
  if strength<=other.z { return other; }
  // The wider overlap brush can hold detail farther than the sky rim.
  var bristles = pigmentPressure(marks.x);
  let detail = contourWeight(metres,nearest)*(1.-smoothstep(850.,1750.,metres));
  if detail>0. {
    let world = f.eye.xyz+rayAt(frontUV*f.screen.xy)*metres;
    let scale = f.pigment.y*f.edgeBrush.x;
    let foot = metres/(f.eye.w*scale);
    let lod = log2(max(1.,foot*f32(textureDimensions(dabs).x)/100.)+.6*edgeBlur(world));
    bristles = mix(bristles,contourPaint(world/scale,across*.42/scale,lod),detail);
  }
  let soft = mix(.46,.94,shade);
  let ink = smoothstep(-soft,soft,across+.12*(1.-shade)+mix(.50,.23,shade)*bristles);
  let cover = saturate((frontOf(back)-centre)/jump);
  let pull = ink-cover;
  let amount = strength*abs(pull)/max(select(cover,1.-cover,pull>0.),.001);
  if amount>other.z { return vec3f(select(backUV,frontUV,pull>0.),amount); }
  return other;
}

// Read the unpainted bank in the resolve pass, or directly during
// composition when using cached light. Reject other layers and open sky.
fn brushColour(uv: vec2f, colour: vec3f, base: Paint, depths: texture_2d<f32>) -> vec3f {
  let metres = frontOf(base.data);
  let strength = f.layers.w*f.pigment.x*max(f.cloud.z,nearby(metres));
  let footprint = metres/f.eye.w;
  let minimum = 6.5*(1.-smoothstep(2200.,3600.,metres));
  let radius = min(.045*f.screen.y,max(minimum,6.*f.pigment.y/max(footprint,.001)))*colourReach(base.data);
  var opacity = f.colourStroke.y*smoothstep(2.,7.,radius)*boundaryPaint(metres);
  if opacity<=0. || strength<=0. { return colour; }
  var axis = vec2f(cos(.47),sin(.47));
  var gradient = vec2f(0);
  var hi = vec3f(0);
  var lo = vec3f(0);
  for (var i=0; i<4; i++) {
    let q = uv+axis*radius*select(.79,1.,i%2==0)/f.screen.xy;
    let tap = textureSampleLevel(depths,clampLinear,q,0);
    let gap = abs(tap.x-metres*tap.a);
    let same = smoothstep(.94,1.,tap.a)*(1.-smoothstep(.5,1.5,gap/max(base.data.y+tap.y,1.)));
    let delta = (colourAt(q)-base.rgb*tap.a)*same;
    gradient += axis*dot(delta,luma);
    if dot(delta-hi,luma)>0. { hi = delta; }
    if dot(delta-lo,luma)<0. { lo = delta; }
    axis = vec2f(-axis.y,axis.x);
  }
  let range = dot(hi-lo,luma);
  let middle = max(dot(base.rgb+.5*(lo+hi),luma),1e-5);
  opacity *= smoothstep(.025,.23,range/middle)*smoothstep(.25,1.,length(gradient)/max(range,1e-6));
  if opacity<=0. { return colour; }
  let stepUV = normalize(gradient)*radius/f.screen.xy;
  let level = vec4f(luma,-middle)/max(range,.36*middle);
  var across = 0.;
  for (var i=0; i<6; i++) {
    let tap = textureSampleLevel(cloudRGB,clampLinear,uv+stepUV*((f32(i)-2.5)/3.),0);
    across += clamp(dot(tap,level),-.5,.5)/3.;
  }
  let root = uv-stepUV*across;
  for (var i=0; i<4; i++) {
    let tap = textureSampleLevel(cloudRGB,clampLinear,root+stepUV*((f32(i)-1.5)*.095),0);
    across += .095*clamp(dot(tap,level),-.5,.5);
  }
  let p = (f.eye.xyz+rayAt(uv*f.screen.xy)*metres)/f.pigment.y;
  let lod = log2(max(1.,footprint*f32(textureDimensions(dabs).x)/(100.*f.pigment.y)));
  let load = smoothstep(.38,.67,textureSampleLevel(dabs,repeatLinear,p/340.,max(1.4,lod-2.)).r);
  let along = across+.09*log2(middle);
  var pressure = contourPaint(p,along,lod);
  let farBrush = smoothstep(1.25,3.,footprint/f.pigment.y);
  if farBrush>0. {
    let broad = contourPaint(p*.35,along,max(0.,lod-1.5));
    pressure = mix(pressure,clamp(1.6*broad,-1.,1.),farBrush);
  }
  let shift = pressure*mix(.37,.66,load)*min(1.15,sqrt(1.5*strength));
  let ink = smoothstep(-.5,.5,across+shift);
  return mix(colour,base.rgb+mix(lo,hi,ink),opacity*min(1.,1.65*strength));
}

@fragment fn compose(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  let uv = pixel.xy/f.screen.xy;
  viewUV = uv;
  let ray = rayAt(pixel.xy);
  let xy = vec2i(pixel.xy);
  let surface = textureLoad(opaque,xy,0);
  var here = 6e4;
  var scene = vec3f(0);
  if surface.a>0. {
    var z = textureLoad(worldDepth,xy,0);
    if surface.a<1. {
      for (var i=1;i<4;i++) { z = max(z,textureLoad(worldDepth,xy,i)); }
    }
    let norm = length((pixel.xy-f.screen.xy*.5)/f.eye.w);
    here = min(6e4,f.screen.z*sqrt(1.+norm*norm)/max(z,1e-8));
    if fastLighting { scene = surface.rgb/surface.a; }
    else { scene = surface.rgb*occlusion(pixel.xy,z)/surface.a; }
  }
  let v = hazeView(ray);
  // Skip the cloud neighbourhood behind fully covered foreground pixels.
  if fastLighting && surface.a==1. && here<=PUFF_FADE_START && here<=.55*f.air.y {
    let shaded = viewHaze(scene,ray,here,v,0.,true,0.);
    var blur = 0.;
    if f.blur.y>0. { blur = hazeBlurAt(here,ray,v.away); }
    return vec4f(throughAir(shaded,nearBank(ray,here,v.fog)),1.-blur);
  }
  // Distance applies to the entire surface, independently of elevation.
  // Keep sample coverage separate for the HDR edge resolve.
  let fade = smoothstep(.55,.9,here/f.air.y);
  let coverage = surface.a*(1.-fade);
  let open = coverage<1.;
  let cloud = textureSampleLevel(cloudRGB,clampLinear,uv,0);
  let raw = Paint(cloud.rgb,depthAt(uv),foreground(uv));
  var c = raw;
  let own = frontOf(raw.data);
  let grow = rimGrowAround(uv,own);
  if f.folds.w>0. && !fastLighting { c = soften(uv,c,grow); }
  var fringe = Fringe(c,0.,vec3f(0));
  let wash = min(1.,f.edgeWash.x*f.pigment.x);
  c = smudge(uv,c);
  if (wash>0. || (fastLighting && f.pigment.x>0.)) && (f.cloud.z>0. || f.transition.y>0.) {
    if fastLighting { fringe = paintedEdges(uv,c,raw.rgb,cloud.a,wash,open,grow); }
    else {
      if own<RIM_DISTANCE { fringe = ownNearRim(uv,c,wash,own); }
      else { fringe = paintFringe(uv,c,wash,open,rimScale(own),6e4); }
      if wash>0. { fringe = nearRim(uv,fringe,wash,open,own); }
    }
    if open && raw.data.a>.75 && wash>0. {
      fringe.overlap = brushJoin(uv,raw.data,fringe.overlap);
    }
    c = fringe.paint;
  } else if fastLighting && f.folds.w>0. { c = softRim(uv,c,coverage==0.,grow); }
  if f.outline.x>0. && (f.outline.y>0. || raw.data.a<1. || c.data.a<1.) {
    c = outline(uv,ray,raw,c,fringe.wash);
  }
  let band = f.atmosphere.x*(1.-smoothstep(.095,.265,abs(ray.y)));
  let pair = splitLayers(c.front,c.data);
  let farWeight = layerWeight(ray,pair.y);
  var nearWeight = farWeight;
  if pair.z>0. { nearWeight = layerWeight(ray,pair.x); }
  let opacity = c.data.a*mix(farWeight,nearWeight,pair.z);
  var visible = 0.;
  if coverage>0. && opacity>0. {
    visible = cloudContact(uv,here,pair,c.data);
  }
  let hides = coverage==0. && opacity==1. && fringe.overlap.z<=.001
              && max(pair.x,pair.y)<=1900. && f.fog.z>=.35;
  var mist = vec4f(0);
  if (open && opacity<1.) || (band>0. && !hides && (open || here>1900.)) {
    if fastLighting {
      mist = textureSampleLevel(airGrid,clampLinear,vec3f(uv,1.),0);
    } else { mist = skyMist(v,ray); }
  }
  let horizon = vec4f(mix(v.sky,mist.rgb,mist.a),band);
  var near = vec4f(0);
  var far = vec4f(0);
  if c.data.a>.001 && (open || visible>0.) {
    let nearShare = max(f.layers.x,nearby(pair.x));
    let depths = mix(vec2f(mix(pair.y,pair.x,pair.z)),pair.xy,nearShare);
    if fastLighting && f.colourStroke.y>0. && raw.data.a>=.999 {
      c.rgb = brushColour(uv,c.rgb,raw,cloudDist);
    }
    let paint = c.rgb/c.data.a;
    let shade = c.data.z/c.data.a;
    let lit = vec4f(cloudInAir(paint,ray,depths.y,v,horizon,shade),1)*c.data.a;
    far = lit*farWeight;
    near = lit*nearWeight;
    if pair.z>0. && depths.x!=depths.y {
      near = vec4f(cloudInAir(paint,ray,depths.x,v,horizon,shade),1)*nearWeight*c.data.a;
    }
  }
  var layer = mix(far,near,pair.z);
  if fringe.overlap.z>.001 {
    let root = fringe.overlap.xy;
    let fd = depthAt(root);
    let front = frontOf(fd);
    // The stroke carries the smudged paint, as the bank it comes from shows.
    let fg = cloudInAir(smudge(root,Paint(colourAt(root),fd,foreground(root))).rgb/fd.a,ray,front,v,horizon,fd.z/fd.a);
    layer = mix(layer,vec4f(fg,1),fd.a*fringe.overlap.z*layerWeight(ray,front));
  }
  var farView = Distant(vec4f(0),0);
  if layer.a<1. && open { farView = distantView(pixel.xy,ray,v,horizon); }
  let distant = farView.colour;
  if coverage>0. {
    let cover = near*min(visible,pair.z)+far*max(0.,visible-pair.z);
    if cover.a<1. {
      scene = viewHaze(scene,ray,here,v,0.,true,0.);
      scene = horizonPaint(scene,horizon.rgb,band,here);
    }
    if cover.a>0. { scene = resolveEdge(scene,cover.rgb/cover.a,cover.a); }
    scene = throughAir(scene,nearBank(ray,here,v.fog));
  }
  if open {
    var bg = layer.rgb;
    if layer.a<1. {
      let sky = mix(background(ray),mist.rgb,mist.a);
      bg += mix(sky,distant.rgb,distant.a)*(1.-layer.a);
    }
    bg = throughAir(bg,nearBank(ray,6e4,v.fog));
    scene = mix(resolveEdge(bg,scene,surface.a),bg,fade);
  }
  var blur = 0.;
  if f.blur.y>0. {
    let seaBlur = distant.a*hazeBlurAt(farView.metres,ray,v.away);
    var cloudBlur = hazeBlurAt(pair.y,ray,v.away);
    if pair.z>0. { cloudBlur = mix(cloudBlur,hazeBlurAt(pair.x,ray,v.away),pair.z); }
    let covered = hazeBlurAt(here,ray,v.away);
    blur = mix(mix(seaBlur,cloudBlur,layer.a),mix(covered,cloudBlur,layer.a*visible),coverage);
  }
  return vec4f(scene,1.-blur);
}

// View-space occlusion follows the smaller depth discontinuity at a ledge.
fn viewAt(pixel: vec2f, z: f32) -> vec3f {
  return vec3f((pixel-.5*f.screen.xy)*vec2f(1,-1)/f.eye.w,-1)*f.screen.z/max(z,1e-8);
}
fn neighbour(pixel: vec2f) -> vec3f {
  let q = clamp(vec2i(pixel),vec2i(0),vec2i(f.screen.xy)-1);
  return viewAt(pixel,textureLoad(worldDepth,q,0));
}
fn slopeAt(pixel: vec2f, delta: vec2f, centre: vec3f) -> vec3f {
  let a = centre-neighbour(pixel-delta);
  let b = neighbour(pixel+delta)-centre;
  return select(b,a,abs(a.z)<abs(b.z));
}
fn occlusion(pixel: vec2f, z: f32) -> f32 {
  let p = viewAt(pixel,z);
  let far = -p.z;
  if far>400. || f.post.w<=0. { return 1.; }
  let projected = f.eye.w/max(far,.1);
  let span = f.options.w*projected/(.1*f.screen.y);
  let reach = f.options.w*inverseSqrt(1.+span*span);
  let radius = reach*projected;
  if radius<1.5 { return 1.; }
  let n = normalize(cross(slopeAt(pixel,vec2f(1,0),p),slopeAt(pixel,vec2f(0,-1),p)));
  let angle = 6.2831853*fract(52.9829189*fract(dot(vec2f(pixel.x,f.screen.y-pixel.y),vec2f(.06711056,.00583715))));
  var occ = 0.;
  for (var i=0;i<12;i++) {
    let a = angle+f32(i)*2.39996;
    let q = pixel+vec2f(cos(a),-sin(a))*radius*((f32(i)+.5)/12.);
    if any(q<vec2f(0)) || any(q>=f.screen.xy) { continue; }
    let delta = neighbour(q)-p;
    let l = length(delta);
    occ += max(dot(delta,n)/max(l,.001)-.15,0.)*(1.-smoothstep(reach*.4,reach*1.4,l));
  }
  let open = 1.-min(occ/12.*1.6,1.);
  let ao = mix(1.,open*open,min(f.post.w,1.)*(1.-smoothstep(250.,400.,far)));
  return 1.-min(f.shadows.x*f.post.w,1.)*(1.-ao);
}
