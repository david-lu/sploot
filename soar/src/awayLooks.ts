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
