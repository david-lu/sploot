import { presetHaze as haze } from '../../soar/src/haze';
import { pigments } from '../../soar/src/lookColours';
import type { Look } from '../../soar/src/looks';

// Soar2 has one sky on both bearings. Set the incident light separately
// from the visible atmosphere so the shade can carry a second colour.
function fill(ambientSky: string, ambientEquator: string, ambientGround: string, ambientIntensity: number) {
  return { ambientSource: 'Gradient' as const, ambientSky, ambientEquator, ambientGround, ambientIntensity };
}

// Put light into the shadowed planes before the film curve. A lower
// contrast finish then leaves room for the bright cloud tops.
const softLight = {
  shadowLift: 0.57, shadowStrength: 0.82, cloudShadowStrength: 0.69,
  cloudHazeNearStrength: 0.2, cloudHazeFarStrength: 0.68,
  cloudAOAmount: 0.43, cloudBlend: 0.88, cloudSkylight: 0.38,
  punch: 0.7, gradeContrast: 0.93, gradeSat: 0.98,
};

export function forwardPresets(base: Record<string, Look>): Record<string, Look> {
  return {
    // Keep the original sky, light direction and cloud pigments on the
    // two opening looks. Let a little more of the near bank show through.
    'Apricot sky': {
      ...base['Apricot sky'],
      brushwork: 0.83, washStrength: 0.83, shadowLift: 0.5,
      gradeContrast: 1.01, punch: 0.95,
      cloudAOAmount: 0.46, cloudBounceAmount: 0.88,
      cloudHazeNearStrength: 0.21, cloudHazeFarStrength: 0.7,
      ambientEquator: '#9989b3', ambientGround: '#c688a6',
    },
    'Wind garden': {
      ...base['Wind garden'],
      ambientIntensity: 1.04,
      brushwork: 0.88, distantWisps: 0.17, cloudBlend: 0.77, cloudEdgeSoft: 0.35,
      cloudHazeNearStrength: 0.21, cloudHazeFarStrength: 0.69,
      gradeContrast: 1.01, punch: 0.95,
    },
    // Let the sky provide the fill. Open the midtones and give the
    // shaded banks a pale blue base so the sunlit crests keep their shape.
    'Clear day': {
      ...base['Clear day'],
      skyHorizon: '#bcecf9', skyMid: '#47bde6', skyTint: '#e8fcff', lightColour: '#fffdf3',
      ambientIntensity: 1.15, shadowLift: 0.56, sunIntensity: 1.1,
      lightSoftness: 0.55, distantWisps: 0.12, cloudDensity: 0.95,
      cloudAOAmount: 0.42, cloudSkylight: 0.42, brushwork: 0.78,
      ...pigments('#92b3d7', '#c0dcf2', '#e6f3fa', '#fffdf1', '#b8e1ff'),
      exposureComp: 0.5, punch: 0.75, gradeContrast: 0.95, gradeSat: 1.04,
    },
    'Wisteria': {
      ...base.Wisteria, ...softLight,
      sunHeight: 24, sunTurn: 236, sunIntensity: 0.96,
      lightColour: '#ffddbd', skyTint: '#efdafa',
      ...fill('#dfd9ff', '#b9aed8', '#efbcbf', 1.38),
      skyHorizon: '#ffc8e1', skyMid: '#9386d6', exposureComp: 0.1,
      brushwork: 0.76, cloudHazeTint: '#ceb4e8',
      ...pigments('#7264a7', '#aa97d9', '#fac5de', '#ffeed1', '#ffbfd9'),
    },
    'Rain': {
      ...base.Rain, ...softLight,
      rain: 0.68, sunTurn: 56, lightColour: '#ecfaff', skyTint: '#cae4f4',
      ...fill('#d9edff', '#b3c8db', '#c6afbc', 1.45),
      exposureComp: 0, gradeSat: 0.88, gradeTintAmount: 0.2,
      brushwork: 0.7, cloudDensity: 1.25, cloudHazeTint: '#99bfd3',
      ...pigments('#5b7693', '#819fb7', '#b0cbd5', '#e1f3f6', '#afcfe3'),
      buildingTint: '#d3e8ed', buildingLight: 1.53, distantSunlight: 1.1,
    },
    'Storm light': {
      ...base['Storm light'], ...softLight,
      lightColour: '#ffe5a8', skyTint: '#a8cede', sunIntensity: 1.08,
      ...fill('#bbd8f2', '#96a9c4', '#ceaba2', 1.48),
      skyMid: '#426387', skyHorizon: '#86b6b4', exposureComp: 0,
      cloudDensity: 1.4, cloudEdgeSoft: 0.55, cloudHazeTint: '#80a7bd',
      ...pigments('#3a5478', '#668aa6', '#a7c1ca', '#ffe9b1', '#9fcbd4'),
      wetness: 0.29, ao: 0.85, brushwork: 0.78,
    },
    'Golden hour': {
      ...base['Golden hour'], ...softLight,
      sunHeight: 15, sunTurn: 342, sunIntensity: 0.99, lightColour: '#ffe5af', skyTint: '#ffdfaf',
      ...fill('#cbe2fa', '#a5b2cc', '#e8bb9e', 1.46),
      skyHorizon: '#ffda8b', skyMid: '#6379ac', exposureComp: 0,
      brushwork: 0.76, cloudEdgeSoft: 0.5, cloudHazeTint: '#efc998',
      ...pigments('#687099', '#99a8cd', '#f5cc98', '#fff2bf', '#ffcf8e'),
      buildingTint: '#fff1d9', buildingLight: 1.72,
    },
    'Last embers': {
      ...base['Last embers'], ...softLight,
      ...fill('#e2d5ff', '#ccbbdf', '#f29eaa', 1.65),
      skyTint: '#594799', lightColour: '#ffdbc3', sunSize: 2.1,
      brushwork: 0.76, cloudDensity: 1.1, cloudHazeTint: '#ac7b98',
      ...pigments('#594570', '#865b8a', '#de7f77', '#ffca84', '#ff9c86'),
      exposureComp: -0.1, buildingLight: 1.68, sunIntensity: 0.98,
    },
    'Blue hour': {
      ...base['Blue hour'], ...softLight,
      skyTint: '#e0e9ff', ambientIntensity: 1.15, exposureComp: 0.2,
      sunTurn: 68, cloudHazeTint: '#94a3d6',
      cloudDensity: 1, cloudEdgeSoft: 0.6, brushwork: 0.72,
      ...pigments('#384d84', '#7188bd', '#a5b1e3', '#ffbfca', '#acbaff'),
      buildingTint: '#f3edff', distantWisps: 0.06,
    },
    'Jade tide': {
      ...base['Jade tide'], ...softLight,
      lightColour: '#fff2bd', skyTint: '#e3ffe7', sunTurn: 6, sunIntensity: 1,
      ...fill('#c0e7dd', '#8eb4bf', '#d5cd9f', 1.34),
      skyMid: '#387d90', skyHorizon: '#afdfc2',
      brushwork: 0.8, cloudHazeTint: '#88c9b8', exposureComp: 0.1,
      ...pigments('#486786', '#6fa4a5', '#c6e3b6', '#fff5c7', '#aee7cf'),
    },
    // Copper catches the sides of the towers, with a cooler sky behind.
    'Kingfisher': {
      ...base['Wind garden'], ...softLight,
      sunTurn: 278, sunHeight: 18, sunIntensity: 1.01, lightColour: '#ffc38b',
      skyTint: '#92f3fe', skyMid: '#3e7ca4', skyHorizon: '#81d6dd',
      ...fill('#b2dff0', '#8db3cd', '#dbad97', 1.39),
      buildingTint: '#ffecd1', buildingLight: 1.67, distantSunlight: 1.08,
      haze: 9, hazeProfile: haze(
        [95, 0, '#6381a6', 0], [560, 0.05, '#689bc1', 0.5], [1320, 0.2, '#5ab6bc', 0.64],
        [2540, 0.4, '#76d3ce', 0.74], [5360, 0.8, '#c1f4e8', 0.54]),
      cloudDensity: 1.05, cloudBounceAmount: 0.8, cloudHazeTint: '#77cdda',
      ...pigments('#465f87', '#639fb9', '#99dbdf', '#ffe4b4', '#ffba98'),
      brushwork: 0.8, distantWisps: 0.08, exposureComp: 0.2,
    },
    'Paper lantern': {
      ...base['Apricot sky'], ...softLight,
      sunHeight: 14, sunTurn: 59, sunSize: 2.6, sunIntensity: 0.97,
      lightColour: '#ffceaa', skyTint: '#fb8eae', skyHorizon: '#ff9173', skyMid: '#9769ab',
      ...fill('#e5d3f6', '#c29bbd', '#ffbeac', 1.37),
      haze: 8, hazeProfile: haze(
        [95, 0, '#a86990', 0], [480, 0.04, '#c97784', 0.55], [1320, 0.2, '#f17d83', 0.74],
        [2490, 0.45, '#ff977c', 0.79], [4900, 0.91, '#ffcd9c', 0.42]),
      cloudHazeTint: '#e190a6', cloudDensity: 1, cloudBounceAmount: 0.8,
      ...pigments('#79466e', '#bd6e8c', '#fa9d94', '#ffdfaa', '#ffb390'),
      brushwork: 0.8, exposureComp: 0,
    },
    // The pale, low disc sits in the opening between two banks.
    'Moonlit sea': {
      ...base.Moonstone, ...softLight,
      sunHeight: 14, sunTurn: 40, sunSize: 4.15, sunIntensity: 1,
      lightColour: '#93daff', skyTint: '#3446aa', skyHorizon: '#5683c8', skyMid: '#44478b',
      ...fill('#b5c8fb', '#9aa9dc', '#dda8c0', 1.4),
      buildingTint: '#d5e6ff', buildingLight: 1.6, wetness: 0.23,
      haze: 12, hazeProfile: haze(
        [80, 0, '#526393', 0], [480, 0.06, '#405992', 0.58], [1220, 0.23, '#4968a2', 0.74],
        [2450, 0.53, '#6d95cf', 0.8], [4700, 0.92, '#95cbea', 0.5]),
      cloudHazeTint: '#7599ca', cloudDensity: 1.05, cloudBounceAmount: 0.82,
      ...pigments('#32416c', '#566c9d', '#74a4d5', '#c9f6fa', '#92b5eb'),
      brushwork: 0.77, exposureComp: -0.5,
    },
    // Keep the pink in the cloud banks and let the open sky stay blue.
    'Cherry blossom': {
      ...base['Wind garden'], ...softLight,
      sunHeight: 39, sunTurn: 110, sunIntensity: 1.04, lightColour: '#ffe2c5',
      skyTint: '#c2edff', skyHorizon: '#9ee3ff', skyMid: '#429cf3',
      ...fill('#d3e2ff', '#baaed7', '#f1b7bd', 1.35),
      haze: 7, hazeProfile: haze(
        [90, 0, '#948cbe', 0], [540, 0.06, '#9e9dd2', 0.45], [1320, 0.22, '#c898ca', 0.58],
        [2680, 0.45, '#fac1d9', 0.68], [5100, 0.85, '#ffe6e4', 0.48]),
      cloudDensity: 1.17, cloudHazeTint: '#edb5d5', cloudBounceAmount: 0.85,
      ...pigments('#8b71ac', '#e296b7', '#ffb9c9', '#fff1dc', '#ffabc8'),
      brushwork: 0.84, distantWisps: 0.12, exposureComp: 0.2, gradeSat: 1.21,
    },
    'Sea glass': {
      ...base['Clear day'], ...softLight,
      sunHeight: 42, sunTurn: 344, sunIntensity: 1.06, lightColour: '#fff4ce',
      skyTint: '#67f6ff', skyHorizon: '#42f0e9', skyMid: '#1da3c9',
      ...fill('#c1f8f9', '#90b9ce', '#edc6ad', 1.35),
      haze: 7, hazeProfile: haze(
        [85, 0, '#5393a7', 0], [510, 0.05, '#58a7b8', 0.43], [1360, 0.18, '#54c7bc', 0.63],
        [2550, 0.44, '#8be6cb', 0.74], [5300, 0.86, '#dbf9db', 0.52]),
      cloudDensity: 0.94, cloudHazeTint: '#94e2d0', cloudEdgeSoft: 0.43,
      ...pigments('#357db2', '#4bbfb9', '#a3f0d2', '#fffbdc', '#60edd8'),
      brushwork: 0.81, distantWisps: 0.15, exposureComp: 0.3, gradeSat: 1.2,
    },
    // Leave an opening in the shower for a low shaft of honey light.
    'Honey rain': {
      ...base['Apricot sky'], ...softLight,
      sunHeight: 17, sunTurn: 354, sunSize: 2.8, sunIntensity: 1.02, lightColour: '#ffcb71',
      skyTint: '#76b4d2', skyHorizon: '#ffc559', skyMid: '#426bb3',
      ...fill('#c4e1ef', '#a7bcb9', '#f5c995', 1.43),
      haze: 7, directionalHaze: 0.6, hazeProfile: haze(
        [95, 0, '#729193', 0], [480, 0.05, '#81a0a6', 0.38], [1290, 0.22, '#c9b585', 0.6],
        [2460, 0.5, '#f1c16a', 0.69], [4800, 0.87, '#ffe5a4', 0.5]),
      rain: 0.48, wetness: 0.78, buildingSpecular: 1.17, lightSoftness: 0.54,
      cloudDensity: 1.23, cloudHazeTint: '#ae99bd', cloudBounceAmount: 0.76,
      ...pigments('#3a5a89', '#7295b5', '#eab166', '#ffe785', '#ffb752'),
      brushwork: 0.8, exposureComp: 0, gradeSat: 1.17,
    },
  };
}

// Only unmodified local selections follow these replacements.
export const replacements: Record<string, string> = {
  'Blood dawn': 'Paper lantern', 'First light': 'Wisteria', 'Morning mist': 'Wind garden',
  'High summer': 'Clear day', Porcelain: 'Clear day', 'Wild rose': 'Paper lantern',
  Moonstone: 'Moonlit sea', Sunshower: 'Golden hour', 'Polar glow': 'Blue hour',
};
