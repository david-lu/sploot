        // Match vertical surfaces and their pencil to the bank below them.
        // Apply one blend weight to lit planes, shade and glints at this point.
        float vertical = 1.0 - smoothstep(0.25, 0.88, abs(wallNormal(plane).y));
        if (studyContact > 0.0 && studySeaOn && vertical > 0.0 && distanceToEye > 18.0) {
          float bank = 1.0 - smoothstep(-5.0, 265.0, vRise);
          float reach = smoothstep(18.0, 96.0, distanceToEye);
          vec3 facingInk = mix(studyRamp[0], studyRamp[1], 0.73);
          vec3 otherInk = mix(studyAway[0], studyAway[1], 0.73);
          vec3 ink = mix(facingInk, otherInk, studyDirection * view.bearing);
          vec3 reflected = ink * (0.64 + 0.36 * studyBelow / (1.0 + studyBelow));
          outgoingLight = mix(outgoingLight, reflected, vertical * reach * (0.056 + 0.68 * bank));
        }
