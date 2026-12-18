struct Interpolants {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) n: vec3f,
  @location(2) albedo: vec3f,
  @location(3) indirect: vec3f,
  @location(4) properties: vec3f,
}

@vertex fn geometry(@builtin(vertex_index) i: u32) -> Interpolants {
  let v = vertices[i];
  return Interpolants(f.vp*vec4f(v.p,1),v.p,v.n,v.albedo,select(diffuseAt(i,f.bounce),f.bounce*irradiance[i].bounce.rgb,f.mode==1.0),
                      vec3f(v.roughness,v.metallic,v.scale));
}

fn fresnel(f0: vec3f, cosine: f32) -> vec3f {
  return f0 + (1.0-f0)*pow(1.0-saturate(cosine),5.0);
}

// GGX with correlated Smith visibility.
fn specular(n: vec3f, v: vec3f, l: vec3f, f0: vec3f, roughness: f32) -> vec3f {
  let h = normalize(v+l);
  let nv = max(0.001,dot(n,v));
  let nl = max(0.001,dot(n,l));
  let nh = max(0.0,dot(n,h));
  let a = roughness*roughness;
  let a2 = a*a;
  let d = nh*nh*(a2-1.0)+1.0;
  let distribution = a2 / (PI*d*d);
  let g = nl*sqrt(nv*nv*(1.0-a2)+a2) + nv*sqrt(nl*nl*(1.0-a2)+a2);
  return fresnel(f0,dot(h,v)) * (0.5*distribution/g);
}

// Paint only the outgoing appearance. It never feeds back into the light cache.
fn paintSurface(diffuse: vec3f, p: vec3f, scale: f32, key: f32) -> vec3f {
  let q = (p + 0.32*p.zxy - 0.21*p.yzx) / scale;
  let broad = textureSample(pigment,repeatBrush,q).r - 0.5;
  let fine = textureSample(pigment,repeatBrush,3.7*q.yzx).r - 0.5;
  let pressure = 0.8*broad+0.5*fine;
  let tint = vec3f(0.24,0.04,-0.26)*broad;
  // Group values at the half-tone. The positive slopes preserve light order.
  let tone = smoothstep(0.16,0.53,key+0.12*pressure);
  return diffuse * (1.0 + f.paint*(tint + 0.53*pressure + 0.12*(tone-0.5)));
}

@fragment fn shade(s: Interpolants) -> @location(0) vec4f {
  let v = normalize(f.eye-s.p);
  let n = normalize(select(-s.n,s.n,dot(v,s.n)>0.0));
  let rough = s.properties.x;
  let metal = s.properties.y;
  let f0 = mix(vec3f(0.04),s.albedo,metal);
  let visibility = sunlightAt(s.p,n);
  let key = max(0.0,dot(n,f.sunDir))*visibility;
  let beam = f.sun*key;
  let base = s.albedo*(1.0-metal);
  let fill = select(s.indirect,mix(f.ground,f.zenith,0.5+0.5*n.y),f.sampleBase==0.0);
  let diffuse = base*(beam/PI + fill);
  let paint = paintSurface(diffuse,s.p,s.properties.z,key);
  if (f.mode==1.0) { return vec4f(base*s.indirect,1.0); }
  if (f.mode==2.0) { return vec4f(vec3f(key),1.0); }
  let reflection = reflect(-v,n);
  var environment = fill;
  if (rough < 0.5) {
    let start = s.p + n*f.bias*0.045;
    let hit = trace(start,reflection);
    let air = airAlong(start,reflection,hit.distance,96.0,true);
    let ray = air.light + air.transmission * incoming(start,reflection,hit,f.bounce);
    environment = mix(ray,fill,smoothstep(0.12,0.5,rough));
  }
  let ks = fresnel(f0,dot(n,v))*(1.0-0.66*rough);
  let highlight = beam*specular(n,v,f.sunDir,f0,rough);
  return vec4f(paint*(1.0-ks)+highlight+ks*environment,1.0);
}
