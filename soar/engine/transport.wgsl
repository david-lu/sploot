struct Hit {
  distance: f32,
  triangle: u32,
  weights: vec3f,
}
const FAR = 1e20;

// Two-sided Möller–Trumbore. Only the closest hit needs material data.
fn trace(p: vec3f, d: vec3f) -> Hit {
  let inv = reciprocal(d);
  var hit = Hit(FAR,0u,vec3f(0.0));
  var index = 0u;
  while (index < arrayLength(&tree)) {
    let node = tree[index];
    let t = interval(p,inv,node.lo,node.hi);
    if (t.x > min(t.y, hit.distance)) {
      index = node.skip;
      continue;
    }
    index++;
    let start = node.leaf & 0x0fffffffu;
    for (var j = 0u; j < (node.leaf >> 28u); j++) {
      let k = 3u * (start+j);
      let a = vertices[triangles[k]].p;
      let e = vertices[triangles[k+1u]].p - a;
      let g = vertices[triangles[k+2u]].p - a;
      let h = cross(d,g);
      let det = dot(e,h);
      if (abs(det)<1e-12) { continue; }
      let s = p-a;
      let u = dot(s,h) / det;
      if (u < 0.0 || u > 1.0) { continue; }
      let q = cross(s,e);
      let v = dot(d,q) / det;
      if (v < 0.0 || u+v > 1.0) { continue; }
      let tHit = dot(g,q) / det;
      if (tHit > 0.00001 && tHit < hit.distance) {
        hit = Hit(tHit,k,vec3f(1.0-u-v,u,v));
      }
    }
  }
  return hit;
}

// Cache E/pi, independent of the receiver's albedo and the eye.
// The previous completed sweep provides the next order of diffuse bounce.
fn incoming(p: vec3f, d: vec3f, hit: Hit, bounce: f32) -> vec3f {
  if (hit.distance == FAR) { return sky(d); }
  let i = triangles[hit.triangle];
  let j = triangles[hit.triangle+1u];
  let k = triangles[hit.triangle+2u];
  let a = vertices[i];
  let b = vertices[j];
  let c = vertices[k];
  let w = hit.weights;
  let n = normalize(w.x*a.n + w.y*b.n + w.z*c.n);
  let normal = select(n,-n,dot(n,d)>0);
  let diffuse = (w.x*a.albedo + w.y*b.albedo + w.z*c.albedo) * (1.0-a.metallic);
  let direct = f.sun * (max(dot(normal,f.sunDir),0.0) * sunlightAt(p+hit.distance*d,normal) / PI);
  let ambient = w.x*diffuseAt(i,bounce) + w.y*diffuseAt(j,bounce) + w.z*diffuseAt(k,bounce);
  return diffuse * (direct + ambient);
}

fn hemisphere(n: vec3f, sampleID: u32, seed: u32) -> vec3f {
  let axis = select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>0.95);
  let tangent = normalize(cross(axis,n));
  let bitangent = cross(n,tangent);
  // A scrambled base-2 radical inverse and golden-angle azimuth.
  let u = f32(reverseBits(sampleID) ^ (seed * 2654435769u)) * 2.3283064365386963e-10;
  let a = 2.0 * PI * fract(f32(sampleID)*0.61803399 + f32(seed * 2246822519u)*2.3283064365386963e-10);
  return n * sqrt(max(0.0,1.0-u)) + sqrt(u) * (cos(a)*tangent + sin(a)*bitangent);
}

override RAYS: u32;
@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(f.batchSize)) { return; }
  let i = id.x + u32(f.first);
  let v = vertices[i];
  let start = v.p + v.n * f.bias * 0.045;
  var skySum = vec3f(0.0);
  var bounceSum = vec3f(0.0);
  for (var j = 0u; j<RAYS; j++) {
    let d = hemisphere(v.n,u32(f.sampleBase)+j,i);
    let hit = trace(start,d);
    let air = airAlong(start,d,hit.distance,16.0,false);
    let arriving = incoming(start,d,hit,1.0)*air.transmission;
    skySum += air.light;
    if (hit.distance == FAR) { skySum += arriving; }
    else { bounceSum += arriving; }
  }
  let prior = irradiance[i];
  // The lighting evolves over the first few sweeps as paths get longer.
  let weight = max(0.0, f.sampleBase-4.0);
  nextLight[i].sky = vec4f((prior.sky.rgb*f.sampleBase + skySum)/(f.sampleBase+f32(RAYS)),1.0);
  nextLight[i].bounce = vec4f((prior.bounce.rgb*weight + bounceSum)/(weight+f32(RAYS)),1.0);
}
