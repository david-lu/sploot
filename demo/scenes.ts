import type { SceneInfo } from './scene-picker';

/**
 * The sample scenes, public captures, all Y-down: the demo's, and monet's
 * (which walks in them). Each has a thumbnail painted by sploot, shipped
 * with the demo (public/thumbs/: rendered at its start view, in Gaussian
 * sploot, in the look it opens in, 384×240), at `thumbs` (the folder's
 * URL, ending in /).
 */
export const sampleScenes = (thumbs: string): SceneInfo[] => {
  const painted = (id: string) => `${thumbs}${id}.webp`;
  return [
    // "Utrecht Canal" by eggman, on SuperSplat (superspl.at/scene/dda0fc0c), made with Spirula
    // Studio. Streamed SOG, in 3 levels of detail (0.75M-3M splats); 1.5M by default. It
    // starts on the canal's wharf, looking along it, in its own look: Impressionist with
    // charcoal tips, warmed and lifted, a warm haze far off, gaps filled, grainy paper.
    // The default scene.
    {
      id: 'utrecht',
      title: 'Utrecht canal',
      credit: 'eggman · SuperSplat',
      url: 'https://d28zzqy0iyovbz.cloudfront.net/dda0fc0c/v1/lod-meta.json',
      thumb: painted('utrecht'),
      camera: { target: [5.2354, -2.3483, -3.1951], distance: 1.48, yaw: 1.8019, pitch: -0.0171 },
      fov: 61,
      look: 'z3VQ9j9swDP0vrytrxI5zOXhst04FOhYZFJuxhciSoY_cuYb_e0E7uOCuLdC0202SyPeIR4rkhAuqnDB4DhxRQfdyDdpZHSIIR59Ch2pC6NTAqBAGo2JkD4JPhgOq7wdC7LS12raoNlmxI0Q9COlJN7ET2-OOYNi28sqzzY5wZNuIp9wTgv7BX_QStdoQamecf3ln2wdCUP1g-LM4FtOe4AZV6zhKvLIUoTrERc8m2-UkiagQnTz3hMjPMXnRX3fK104ZzDOBTyeuo-QwIY5Lfl3ibyomr6J2VpJUtpWoE3oVFkWTYBah4QYUUQSj2y5aDouKvJgJnpvwR8prwkwY2Rj3dAeh9cz2Dnw9qnvgR5P4DnivWrZR_TVjnun_6_6Lindc8o_SVW_arNj-U-UPhIszqefodS00tupouEEVfeJr_VHlj1lBOPO4Dsnggn6JeJtAGXgbUdlkjPzpDZb_DjatI44KH06nplANCKp3SXybLN-W83yYCca5s4CV1f01jwmnIaB6IMTk1_C9u0i-2aZc759G2VK1_BJWy9fnZdGse2aBFoQ6-SvvkdaSbd8O9LKm_KuySXfZZu3GkzZGzlaJpFKm_ajqc-tdktU2ofVKL4H2hTDDeRTrWYt3qUDymOef',
    },
    // "[SeoulForest] Ginkgo Tree" by Hyungbok Lee, on SuperSplat (superspl.at/scene/3c4333c9).
    // Streamed SOG, in 4 levels of detail (0.6M-5M splats); 1.25M by default.
    // It starts on the path between the trees.
    {
      id: 'ginkgo',
      title: 'Ginkgo tree',
      credit: 'Hyungbok Lee · SuperSplat',
      url: 'https://d28zzqy0iyovbz.cloudfront.net/3c4333c9/v1/lod-meta.json',
      thumb: painted('ginkgo'),
      camera: { target: [5.6717, -2.2739, -7.9189], distance: 8.1215, yaw: 0.224, pitch: -0.01552 },
    },
    // "Calico Tanks Trail, Red Rock Canyon, Las Vegas NV" on SuperSplat (superspl.at/scene/19312f07),
    // captured with an XGRIDS PortalCam. Streamed SOG, in 7 levels of detail (0.3M-19M splats);
    // 1.2M by default. It starts up the trail, among the boulders.
    {
      id: 'calico',
      title: 'Calico Tanks, Red Rock Canyon',
      credit: 'SuperSplat',
      url: 'https://d28zzqy0iyovbz.cloudfront.net/19312f07/v1/lod-meta.json',
      thumb: painted('calico'),
      camera: { target: [39.386, -0.797, 0.554], distance: 9, yaw: 1.5359, pitch: -0.0243 },
      fov: 60,
    },
    // "Ko Yao Yai beach" by truefields, on SuperSplat (superspl.at/scene/106d9869): shot
    // handheld at sunrise. Streamed SOG (v3), in 5 levels of detail (0.6M-10M splats);
    // 1.2M by default. The camera is where SuperSplat's own viewer starts (its 76°
    // across, about 55° high on a landscape window).
    {
      id: 'beach',
      title: 'Ko Yao Yai beach',
      credit: 'truefields · SuperSplat',
      url: 'https://d28zzqy0iyovbz.cloudfront.net/106d9869/v1/lod-meta.json',
      thumb: painted('beach'),
      camera: { target: [-2.552, -2.8171, -5.4628], distance: 4.8711, yaw: 2.7523, pitch: 0.0185 },
      fov: 55,
    },
    // "Jerash (Jordan)" by nagao-t, on SuperSplat (superspl.at/scene/8e2a4194): the Roman
    // city's Forum and colonnaded street, from 1576 Osmo 360 fisheye photos. Streamed SOG,
    // in 5 levels of detail (0.6M-10M splats); 1.25M by default. The camera is where
    // SuperSplat's own viewer starts (its 93° across, about 70° high on a landscape window).
    {
      id: 'jerash',
      title: 'Jerash, Jordan',
      credit: 'nagao-t · SuperSplat',
      url: 'https://d28zzqy0iyovbz.cloudfront.net/8e2a4194/v1/lod-meta.json',
      thumb: painted('jerash'),
      camera: { target: [-41.3916, -4.5502, -65.8402], distance: 3.4641, yaw: 0.2083, pitch: -0.3517 },
      fov: 70,
    },
    // "Cyborg girl" by splatmania, on SuperSplat (superspl.at/scene/570a4ade): a figure made
    // with Spirula Studio, about 0.27 units tall. One SOG file (meta.json), 200k splats. The
    // camera is where SuperSplat's own viewer starts, full length from the front.
    {
      id: 'cyborg',
      title: 'Cyborg girl',
      credit: 'splatmania · SuperSplat',
      size: '4.8 MB',
      url: 'https://d28zzqy0iyovbz.cloudfront.net/570a4ade/v1/meta.json',
      thumb: painted('cyborg'),
      camera: { target: [-0.01391, -0.17542, 0.11347], distance: 0.35267, yaw: -0.05031, pitch: 0.16281 },
      fov: 45,
    },
    // "Van Gogh Sunflowers Display" by eggman, on SuperSplat (superspl.at/scene/c50ffa62), CC BY
    // 4.0: at The Grounds, Sydney, April 2026, made with Spirula Studio. Streamed SOG, in 3
    // levels of detail (0.75M-3M splats); 1.5M by default. The camera is where SuperSplat's
    // own viewer starts (its 85° across, about 63° high on a landscape window).
    {
      id: 'sunflowers',
      title: 'Van Gogh sunflowers',
      credit: 'eggman · SuperSplat',
      url: 'https://d28zzqy0iyovbz.cloudfront.net/c50ffa62/v1/lod-meta.json',
      thumb: painted('sunflowers'),
      camera: { target: [2.2807, -2.4627, -5.4674], distance: 1.4802, yaw: -1.9844, pitch: 0.075 },
      fov: 63,
    },
  ];
};
