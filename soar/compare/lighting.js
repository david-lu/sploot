export const scenes = [
  ['apricot', 'Apricot sky', 'Look for the light along the cloud crests below the garden.'],
  ['toward', 'Low sun', 'Watch the warm light break across the bank between the towers.'],
  ['sunset', 'Golden hour', 'Compare the hair and the cloak against the bright horizon.'],
  ['flight', 'Crosswind', 'Follow the cool shadows from the nearest tower into the haze.'],
  ['canopy', 'Above the sea', 'Turn away from the sun to see the pink light on the far side of each cloud.'],
  ['day', 'Clear day', 'Follow the pencil lines along the edge of the roof and into the blue shade.'],
  ['tanks', 'Rooftop', 'Check the reflected light and worn paint under the steel bands.'],
  ['dusk', 'Last embers', 'Compare the sunlit plaster with the deep openings between floors.'],
];

const images = import.meta.glob('./*/*.jpg', { eager: true, query: '?url', import: 'default' });
export const image = (version, key) => images['./' + version + '/' + key + '.jpg'];
export const labels = { original: 'Original', luminous: 'Luminous' };
export const pairs = [['original', 'luminous']];
