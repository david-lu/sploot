      if (studyFinish > 0.5) {
        // Organise the colour changes in metres. Turn the stroke direction
        // onto the slab. The same function is evaluated on pencil geometry.
        vec2 planeUV = mix(vec2(p.x - p.z, p.y), p.xz, smoothstep(0.45, 0.85, up));
        vec2 block = texture(plaster, planeUV * vec2(0.044, 0.054) + pigment * 0.11).rg - 0.5;
        vec2 sweep = texture(skyBrush, planeUV.yx * vec2(0.105, 0.12)).rg - 0.5;
        vec2 rake = texture(skyBrush, planeUV * vec2(0.31, 0.65) + 0.7).rg - 0.5;
        float band = block.x + 0.6 * sweep.x + 0.088 * rake.y + 0.19 * pigment.y;
        float coolCut = 1.0 - smoothstep(-0.16, -0.029, band);
        float warmCut = smoothstep(0.043, 0.16, band);
        vec3 colour = mix(vec3(0.99, 1.01, 1.02), vec3(0.58, 0.80, 1.23), coolCut);
        colour = mix(colour, vec3(1.40, 1.19, 0.92), warmCut);
        float amount = min(1.0, 1.33 * brushwork) * paintDetail * (1.0 - 0.57 * wallShelter);
        vec3 canvas = diffuse * mix(ground, base, 0.65);
        if (studyFinish < 1.5) {
          diffuseColor.rgb = mix(diffuseColor.rgb, canvas * colour, 0.87 * amount);
          paintDetail *= 1.0 - 0.78 * amount;
        } else {
          float drag = texture(plaster, planeUV * vec2(0.18, 0.104)).a - 0.5;
          float pressure = drag + 0.72 * sweep.r + 0.43 * rake.r;
          float boundary = 1.0 - smoothstep(0.07, 0.24, abs(band));
          float skip = (0.22 + 0.78 * boundary) * (1.0 - 0.50 * up);
          vec3 coat = mix(diffuseColor.rgb, canvas * colour, 0.63);
          coat *= mix(vec3(1.0), vec3(0.35, 0.53, 0.86), skip * smoothstep(0.15, 0.33, -pressure));
          coat = mix(coat, canvas * vec3(2.3, 1.88, 1.25), skip * smoothstep(0.16, 0.35, pressure) * 0.74);
          diffuseColor.rgb = mix(diffuseColor.rgb, coat, amount);
        }
      }
