// The city mesh and the horizon boxes share the same contour and pigment.
// Match DISTANT_PAINT in plaster.ts. Leave the discard to the caller so
// derivatives for the rest of the material still see the whole quad.
struct TowerDab {
  value: f32,
  warmth: f32,
  coverage: f32,
}
const unpainted = TowerDab(1.,0.,1.);

fn roofGap(at: vec2f, radius: vec2f, eye: vec2f) -> f32 {
  if dot(eye,eye)<1e-8 { return 1e6; }
  let n = select(vec2f(-eye.y,eye.x),vec2f(eye.y,-eye.x),eye.x<0.);
  return (dot(abs(n),radius)-dot(n,at))/length(n);
}

fn distantPaint(p: vec3f, at: vec3f, radius: vec3f, eye: vec3f, crown: bool) -> TowerDab {
  let span = length(eye)*f.screen.y/f.eye.w;
  let amount = f.wall.x*smoothstep(145.,395.,span);
  let uv = vec2f(p.x-p.z,p.y+dot(p.xz,vec2f(.13,.21)));
  let dx = dpdx(uv);
  let dy = dpdy(uv);
  if amount<=0. { return unpainted; }
  let broad = textureSampleGrad(plaster,repeatLinear,uv/472.,dx/236.,dy/236.)-.5;

  // Distance to the projected sides of this storey. A shared floor stays closed.
  let side = vec2f(-eye.z,eye.x)/max(length(eye.xz),1e-5);
  let halfWidth = max(dot(abs(side),radius.xz),min(radius.x,radius.z));
  var gap = halfWidth-abs(dot(side,at.xz));
  if crown {
    gap = min(gap,roofGap(at.xy,radius.xy,eye.xy));
    gap = min(gap,roofGap(at.zy,radius.zy,eye.zy));
  }
  let band = amount*min(.0048*span,.17*halfWidth);
  var coverage = 1.;
  if gap<1.4*band && band>0. {
    // Filter the bristles together and feather both sides of the cut.
    let fine = textureSampleGrad(plaster,repeatLinear,uv/168.,dx/58.,dy/58.)-.5;
    let bite = smoothstep(-.18,.23,.82*fine.b+.48*broad.b+.09*fine.r-.10*broad.a);
    // Alpha controls both sample coverage and the premultiplied resolve.
    coverage = sqrt(smoothstep(bite-.4,bite+.4,max(gap,0.)/band));
  }
  // Only the long, loaded strokes reach the interior of the wall.
  let stroke = amount*sign(broad.a)*smoothstep(.09,.31,abs(broad.a));
  return TowerDab(1.+.22*stroke,.085*stroke,coverage);
}
