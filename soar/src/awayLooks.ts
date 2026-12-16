import { presetHaze as haze, type ViewHaze } from './haze';

// Elevation above the horizon, then paint at the preset's sun height.
// The unpainted upper stops meet the sunward sky at the zenith.
type Away = {
  sky: [degrees: number, colour?: string][];
  air: Partial<ViewHaze>;
};

export const AWAY: Record<string, Away> = {
  'Clear day': {
    sky: [[0, '#bee4f7'], [9, '#93d2f7'], [22, '#509fea'], [39, '#2d73c2'], [60], [90]],
    air: {
      directionalHaze: 0.48, hazeProfile: haze(
        [140, 0, '#a2ccff', 0], [620, 0.022, '#8dbcea', 0.47], [1580, 0.07, '#9ac6f3', 0.65],
        [3120, 0.24, '#a3d9f6', 0.68], [5550, 0.54, '#bfe6f8', 0.28]),
      cloudHazeHeight: 235, cloudHazeFalloff: 0.68, cloudHazeFar: 910,
      cloudHazeNearStrength: 0.04, cloudHazeFarStrength: 0.34, cloudHazeTint: '#9fcdfc', cloudHazeTintAmount: 0.7,
    },
  },
  'Blood dawn': {
    sky: [[0, '#e76d64'], [8, '#c15165'], [16, '#83335b'], [28, '#462044'], [45, '#2e1a3e'], [66], [90]],
    air: {
      directionalHaze: 0.46, hazeProfile: haze(
        [100, 0, '#814379', 0], [480, 0.038, '#854068', 0.45], [1250, 0.15, '#974771', 0.74],
        [2480, 0.47, '#da5364', 0.58], [4800, 0.91, '#fc816b', 0.12]),
      cloudHazeHeight: 295, cloudHazeFalloff: 0.62, cloudHazeFar: 950,
      cloudHazeNearStrength: 0.04, cloudHazeFarStrength: 0.41, cloudHazeTint: '#6b4077', cloudHazeTintAmount: 0.91,
    },
  },
  'First light': {
    sky: [[0, '#dec4e4'], [7, '#e3b8da'], [16, '#999cdd'], [26, '#6689ce'], [43, '#4162b4'], [64], [90]],
    air: {
      directionalHaze: 0.47, hazeProfile: haze(
        [90, 0, '#9a95da', 0], [540, 0.042, '#8799d5', 0.46], [1240, 0.16, '#999ddf', 0.72],
        [2620, 0.43, '#c1a5e4', 0.61], [5040, 0.82, '#f2c6d5', 0.36]),
      cloudHazeHeight: 365, cloudHazeFalloff: 0.54, cloudHazeFar: 890,
      cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.34, cloudHazeTint: '#979fed', cloudHazeTintAmount: 0.82,
    },
  },
  'Morning mist': {
    sky: [[0, '#f4e9d7'], [10, '#d6e8df'], [20, '#a3d7da'], [33, '#71b5d0'], [49, '#629ac4'], [67], [90]],
    air: {
      directionalHaze: 0.36, hazeProfile: haze(
        [70, 0, '#689aba', 0], [350, 0.045, '#7eaec1', 0.65], [960, 0.155, '#8fc6ce', 0.79],
        [1790, 0.39, '#abd4d3', 0.65], [3000, 0.74, '#d5e3da', 0.53], [4450, 0.96, '#f8f1d9', 0.2]),
      cloudHazeHeight: 555, cloudHazeFalloff: 0.58, cloudHazeFar: 940,
      cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.58, cloudHazeTint: '#9cc5cf', cloudHazeTintAmount: 0.83,
    },
  },
  'High summer': {
    sky: [[0, '#97dce9'], [7, '#52c2ee'], [18, '#208ddd'], [34, '#125abb'], [58], [90]],
    air: {
      directionalHaze: 0.68, hazeProfile: haze(
        [180, 0, '#75c5fa', 0], [850, 0.031, '#66b1f4', 0.58], [1850, 0.095, '#6fbef7', 0.7],
        [3600, 0.26, '#8cd4f5', 0.65], [5950, 0.61, '#b1f0fb', 0.25]),
      cloudHazeHeight: 150, cloudHazeFalloff: 0.73, cloudHazeFar: 920,
      cloudHazeNearStrength: 0.03, cloudHazeFarStrength: 0.31, cloudHazeTint: '#73c9fb', cloudHazeTintAmount: 0.72,
    },
  },
  'Storm light': {
    sky: [[0, '#95b7c7'], [8, '#557e97'], [19, '#314966'], [31, '#20304c'], [45, '#172342'], [65], [90]],
    air: {
      directionalHaze: 0.64, hazeProfile: haze(
        [90, 0, '#416394', 0], [470, 0.04, '#43618a', 0.61], [1200, 0.16, '#597690', 0.81],
        [2300, 0.42, '#63929c', 0.76], [4240, 0.78, '#91b3b6', 0.62], [5450, 0.94, '#c6d0bf', 0.21]),
      cloudHazeHeight: 420, cloudHazeFalloff: 0.67, cloudHazeFar: 1040,
      cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.52, cloudHazeTint: '#517693', cloudHazeTintAmount: 0.86,
    },
  },
  'Rain': {
    sky: [[0, '#8da6bf'], [9, '#607d9b'], [20, '#395673'], [36, '#253d59'], [58], [90]],
    air: {
      directionalHaze: 0.38, hazeProfile: haze(
        [55, 0, '#435f79', 0], [320, 0.06, '#506e90', 0.56], [860, 0.24, '#5b799a', 0.76],
        [1750, 0.56, '#728fa9', 0.78, 1], [3650, 0.93, '#95adc4', 0.6, 2]),
      cloudHazeHeight: 485, cloudHazeFalloff: 0.57, cloudHazeFar: 930,
      cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.55, cloudHazeTint: '#587798', cloudHazeTintAmount: 0.83,
    },
  },
  'Golden hour': {
    sky: [[0, '#dbbfd8'], [9, '#c5add5'], [16, '#859bd6'], [27, '#4276ba'], [44, '#2e4ba5'], [68], [90]],
    air: {
      directionalHaze: 0.6, hazeProfile: haze(
        [110, 0, '#9694d0', 0], [490, 0.037, '#867dc1', 0.53], [1150, 0.123, '#858ed1', 0.75],
        [2080, 0.315, '#ada0d9', 0.67], [3060, 0.53, '#d4aed9', 0.57], [4900, 0.89, '#ffdbc6', 0.26]),
      cloudHazeHeight: 245, cloudHazeFalloff: 0.6, cloudHazeFar: 1010,
      cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.42, cloudHazeTint: '#839ddb', cloudHazeTintAmount: 0.82,
    },
  },
  'Last embers': {
    sky: [[0, '#d47c95'], [6, '#b86691'], [14, '#784994'], [23, '#443376'], [40, '#25204e'], [64], [90]],
    air: {
      directionalHaze: 0.5, hazeProfile: haze(
        [95, 0, '#725391', 0], [460, 0.039, '#63508d', 0.52], [1200, 0.168, '#735793', 0.85],
        [2500, 0.42, '#a05e99', 0.68], [4750, 0.9, '#ea887f', 0.16]),
      cloudHazeHeight: 295, cloudHazeFalloff: 0.67, cloudHazeFar: 970,
      cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.47, cloudHazeTint: '#584a94', cloudHazeTintAmount: 0.86,
    },
  },
  'Blue hour': {
    sky: [[0, '#ab90bf'], [7, '#7383c8'], [14, '#3f5ba7'], [27, '#283c81'], [45, '#152050'], [65], [90]],
    air: {
      directionalHaze: 0.53, hazeProfile: haze(
        [75, 0, '#4c689d', 0], [410, 0.045, '#4864b3', 0.58], [1220, 0.165, '#6a77bf', 0.74],
        [2500, 0.43, '#7876c2', 0.7], [5100, 0.82, '#b495c7', 0.27]),
      cloudHazeHeight: 380, cloudHazeFalloff: 0.64, cloudHazeFar: 930,
      cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.47, cloudHazeTint: '#4164ba', cloudHazeTintAmount: 0.84,
    },
  },
  'Wind garden': {
    sky: [[0, '#ceefd9'], [10, '#83dddb'], [21, '#3fb1cb'], [32, '#287eaf'], [49, '#24609c'], [66], [90]],
    air: {
      directionalHaze: 0.38, hazeProfile: haze(
        [145, 0, '#8eb4d9', 0], [660, 0.037, '#77b3d1', 0.51], [1640, 0.14, '#81cad3', 0.67],
        [3180, 0.32, '#9edfdc', 0.61], [5500, 0.76, '#dbf5db', 0.17]),
      cloudHazeHeight: 205, cloudHazeFalloff: 0.67, cloudHazeFar: 930,
      cloudHazeNearStrength: 0.03, cloudHazeFarStrength: 0.38, cloudHazeTint: '#77bfd3', cloudHazeTintAmount: 0.82,
    },
  },
  'Apricot sky': {
    sky: [[0, '#f0a698'], [10, '#e58b94'], [29, '#7d8db0'], [90]],
    air: {
      directionalHaze: 0.26, hazeShadows: 0.5, hazeHeightDropOff: true, hazeProfile: haze(
        [130, 0, '#bab0ec', 0], [1450, 0.105, '#9287c9', 0.8],
        [2680, 0.34, '#cb90ac', 0.67], [5450, 1, '#ffd5b8', 0.19]),
      cloudHazeHeight: 1125, cloudHazeFalloff: 0.59, cloudHazeFar: 980,
      cloudHazeNearStrength: 0.8, cloudHazeFarStrength: 0.12, cloudHazeTint: '#7079bd', cloudHazeTintAmount: 0.86,
    },
  },
  'Porcelain': {
    sky: [[0, '#f9dfdc'], [8, '#e7d5eb'], [18, '#b4c2ec'], [34, '#809fd8'], [52, '#587bbd'], [70], [90]],
    air: {
      directionalHaze: 0.4, hazeProfile: haze(
        [150, 0, '#acb9df', 0], [640, 0.025, '#92a6dc', 0.45], [1650, 0.11, '#adbfea', 0.67],
        [3200, 0.29, '#c0c7ed', 0.63], [5600, 0.72, '#f6dfeb', 0.32]),
      cloudHazeHeight: 195, cloudHazeFalloff: 0.72, cloudHazeFar: 960,
      cloudHazeNearStrength: 0.03, cloudHazeFarStrength: 0.32, cloudHazeTint: '#a6b6ec', cloudHazeTintAmount: 0.7,
    },
  },
  'Jade tide': {
    sky: [[0, '#92d7b8'], [7, '#53b9aa'], [17, '#1e858a'], [31, '#15556e'], [48, '#193d5a'], [65], [90]],
    air: {
      directionalHaze: 0.54, hazeProfile: haze(
        [100, 0, '#397484', 0], [500, 0.04, '#317c83', 0.57], [1320, 0.16, '#3c9a95', 0.76],
        [2680, 0.4, '#64bfa7', 0.74], [5100, 0.86, '#ade6bd', 0.37]),
      cloudHazeHeight: 335, cloudHazeFalloff: 0.58, cloudHazeFar: 970,
      cloudHazeNearStrength: 0.06, cloudHazeFarStrength: 0.47, cloudHazeTint: '#439398', cloudHazeTintAmount: 0.83,
    },
  },
  'Wild rose': {
    sky: [[0, '#ffafc2'], [6, '#f180b3'], [15, '#b25aa9'], [27, '#664190'], [45, '#3b3179'], [66], [90]],
    air: {
      directionalHaze: 0.52, hazeProfile: haze(
        [90, 0, '#9154a3', 0], [480, 0.036, '#8753a5', 0.56], [1260, 0.15, '#ae67b1', 0.74],
        [2480, 0.39, '#d876b3', 0.68], [4850, 0.88, '#ffa7c6', 0.22]),
      cloudHazeHeight: 270, cloudHazeFalloff: 0.62, cloudHazeFar: 920,
      cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.39, cloudHazeTint: '#9253aa', cloudHazeTintAmount: 0.82,
    },
  },
  'Moonstone': {
    sky: [[0, '#858dc7'], [6, '#55599c'], [16, '#2b3673'], [30, '#161f50'], [47, '#101433'], [65], [90]],
    air: {
      directionalHaze: 0.53, hazeProfile: haze(
        [120, 0, '#354577', 0], [560, 0.033, '#303f83', 0.49], [1580, 0.12, '#434e9b', 0.72],
        [3000, 0.3, '#525da4', 0.74], [5450, 0.72, '#969ed6', 0.36]),
      cloudHazeHeight: 330, cloudHazeFalloff: 0.66, cloudHazeFar: 1020,
      cloudHazeNearStrength: 0.04, cloudHazeFarStrength: 0.41, cloudHazeTint: '#4b56a2', cloudHazeTintAmount: 0.85,
    },
  },
  'Sunshower': {
    sky: [[0, '#ffc696'], [6, '#e0b1ae'], [13, '#8c98bb'], [22, '#416f9c'], [38, '#254070'], [61], [90]],
    air: {
      directionalHaze: 0.58, hazeProfile: haze(
        [85, 0, '#435a82', 0], [450, 0.046, '#426992', 0.58], [1150, 0.17, '#6585b0', 0.73],
        [2250, 0.45, '#94a0c3', 0.68], [4600, 0.9, '#f8bcac', 0.28]),
      cloudHazeHeight: 380, cloudHazeFalloff: 0.61, cloudHazeFar: 930,
      cloudHazeNearStrength: 0.06, cloudHazeFarStrength: 0.48, cloudHazeTint: '#587ba8', cloudHazeTintAmount: 0.88,
    },
  },
  'Wisteria': {
    sky: [[0, '#ffcbd3'], [5, '#ffbcd6'], [12, '#d291ed'], [20, '#9978da'], [36, '#6352af'], [53, '#464093'], [72], [90]],
    air: {
      directionalHaze: 0.5, hazeProfile: haze(
        [120, 0, '#776ec1', 0], [560, 0.028, '#7d72d2', 0.6], [1420, 0.11, '#9d7dd8', 0.76],
        [2850, 0.32, '#dc99e1', 0.62], [5200, 0.85, '#ffd4d5', 0.29]),
      cloudHazeHeight: 285, cloudHazeFalloff: 0.64, cloudHazeFar: 960,
      cloudHazeNearStrength: 0.04, cloudHazeFarStrength: 0.35, cloudHazeTint: '#9385df', cloudHazeTintAmount: 0.83,
    },
  },
  'Polar glow': {
    // Keep the brightest mint on the horizon so the mirrored sky below
    // the city fades continuously into the violet mist.
    sky: [[0, '#8ce3cf'], [7, '#43c4c9'], [15, '#287ea7'], [25, '#464190'], [40, '#251b5f'], [64], [90]],
    air: {
      directionalHaze: 0.46, hazeProfile: haze(
        [95, 0, '#443d90', 0], [510, 0.04, '#413c8a', 0.62], [1360, 0.145, '#5755b3', 0.75],
        [2650, 0.35, '#6272b7', 0.68], [5100, 0.8, '#71c3d2', 0.46]),
      cloudHazeHeight: 340, cloudHazeFalloff: 0.58, cloudHazeFar: 940,
      cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.44, cloudHazeTint: '#6157bf', cloudHazeTintAmount: 0.88,
    },
  },
};

// Match the complete previous view before replacing a saved Apricot sky.
export const apricotV12: Away = {
  sky: [[0, '#ffddb1'], [5, '#ffb99c'], [11, '#dfa8bc'], [22, '#7f97d0'], [39, '#507abd'], [62], [90]],
  air: {
    directionalHaze: 0.17, hazeProfile: haze(
      [130, 0, '#bab0ec', 0], [620, 0.027, '#888dd0', 0.58], [1450, 0.105, '#9287c9', 0.8],
      [2680, 0.34, '#cb90ac', 0.67], [5450, 0.86, '#ffd5b8', 0.19]),
    cloudHazeHeight: 265, cloudHazeFalloff: 0.65, cloudHazeFar: 980,
    cloudHazeNearStrength: 0.04, cloudHazeFarStrength: 0.32, cloudHazeTint: '#8792e0', cloudHazeTintAmount: 0.86,
  },
};
