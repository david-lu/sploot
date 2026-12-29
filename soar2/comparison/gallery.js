// Captures from the same rooftop and flight cameras in the live game.
export const scenes = [
  ['toward', 'Facing the sun', 'Follow the shafts of light through the gaps in the clouds and down between the towers.'],
  ['side', 'Across the light', 'Compare the blue above the horizon and the colour of the roof in shade.'],
  ['opposite', 'Sun behind you', 'Look at the grass, the stone and the metal vents as the camera turns 180° from the sun.'],
  ['spawn', 'Starting roof', 'Look for shafts of light between the towers and pockets of shade on the cloud deck.'],
  ['down', 'Cloud deck', 'Follow the light from thin wisps into the shadows beneath the billows.'],
  ['wall', 'Along the tower', 'Follow the rain marks down the concrete where the moss thins out.'],
  ['day', 'Clear day', 'Look at the roof edge against the sunlit clouds in daylight.'],
  ['dusk', 'Last embers', 'Check the value of the shaded stone against the low evening light.'],
];
const surfaces = [
  ['climb', 'Garden wall', 'Look for overlapping cushions of moss and small air pockets in the concrete.'],
  ['along', 'Raking light', 'Follow the light over the worn concrete as the wall turns the corner.'],
  ['patch', 'Moss bed', 'Compare the raised tips and darker channels where patches of moss meet.'],
  ['roof', 'Roof finish', 'Compare the smooth concrete on the roof with the damp patches around the garden.'],
  scenes[5], scenes[0], scenes[1], scenes[2],
];
const lighting = [
  ['flight', 'Sun shafts', 'Follow the sunbeams from the openings overhead down into the mist around the towers.'],
  scenes[0], scenes[2], scenes[4], surfaces[1], scenes[6],
  ['sunset', 'Sunset', 'Compare the colour and detail in the brightest parts of the clouds.'],
  ['rain', 'Rain', 'Look at the soft light on the roof and the silhouettes of the distant towers.'],
];
const meshes = [
  ['towers', 'Daylight', 'Compare the shaded tower faces with the blue sky and the light coming off the clouds below.'],
  ['apricot', 'Above the deck', 'Follow each tower from its sunlit crown down into the mist.'],
  ['skyline', 'At sunset', 'Look at the colour of the towers on either side of the sun.'],
  ['shade', 'Looking up', 'Compare the lit edges with the broad surfaces in shade.'],
  ['traverse', 'Concrete', 'Follow the damp streaks and scattered highlights as the wall turns away from the light.'],
  ['pipe', 'Moss and pipes', 'Look for small shadows below leaves, pipes and projecting ledges.'],
  ['garden', 'Rooftop', 'Compare the light on the metal, the garden and the player.'],
  ['close', 'Backlight', 'Look at the edges of the hair and the folds of the cloak against the bright sky.'],
];
const shadows = [
  ['spires', 'Among the clouds', 'Compare the shaded faces on the right with the folds of cloud at their feet.'],
  ['towers', 'Clear day', 'Follow the blue shadow up the nearest tower and look for the darker recesses near the crown.'],
  ['apricot', 'Above the deck', 'Compare the shadow on the central tower with the shadow it casts on the clouds.'],
  ['city', 'Across the city', 'Look at how the colour and contrast change from the nearest roof to the far skyline.'],
  ['gold', 'Into the light', 'Compare the shaded wall behind the player with the mist where the sun breaks through.'],
  ['embers', 'Last embers', 'Look for the warm rims of light on the far towers and the cooler shade below.'],
  ['twilight', 'Blue hour', 'Follow the nearest ridge of towers down into the blue cloud layer after sunset.'],
  ['raincloud', 'Rain', 'Check the dark silhouettes against the diffuse light on the overcast deck.'],
];
const billows = [
  ['billows', 'Low glide', 'Look at the bank on the right. The bright folds now curve down into shadow where the horizontal streaks used to be.'],
  ['crossing', 'At cloud level', 'Follow the small curls as they merge into the larger cloud just ahead of the flyer.'],
  ['underbank', 'Backlit clouds', 'Look at the thickness of the cloud to the left of the flyer and the sunlight along its lower edge.'],
  ['cumulus', 'Clear day', 'Compare the broad white crown, the blue underside and the thin wisps on the right.'],
  ['rolling', 'Looking down', 'Trace the sunlit ridges around the tower and into the shadow below.'],
  ['canopy', 'Overhead', 'Compare the outline of each cloud against the sky.'],
  ['amber', 'Golden hour', 'Compare the light and shade across the face of the nearest cloud.'],
  ['lowlight', 'Last embers', 'Check how the cooler cloud bases sit against the towers at sunset.'],
];
const sunlight = [
  ['sunward', 'Distant towers', 'Compare the sunlit planes on the left with their shaded sides and the clouds below.'],
  ['sunstone', 'Sunlit concrete', 'Look at the colour across the broad wall, the dark grooves and the towers behind it.'],
  ['warmwall', 'Along the wall', 'Follow the light across the rough stone and into the shadow of the player.'],
  ['dayrow', 'Clear day', 'Compare the warm, exposed stone with the blue shadows under the clouds.'],
  ['mosswall', 'Concrete and moss', 'Check the greens against the colour of the concrete in the same light.'],
  ['sundown', 'Last embers', 'Follow the low red light from the crown of the tower down into the cloud layer.'],
  ['edge', 'Golden hour', 'Look for a narrow line of light on the right edge of the nearest tower.'],
  ['shadowcheck', 'In shade', 'Compare the central tower in shade with the sunlit edges on the left.'],
];
const paintedLight = [
  ['rooftop', 'The last step', 'Follow the distant towers into the warm horizon. Look at the light that reaches the roof and the cooler shadow on the moss.'],
  ['pilot', 'At the edge', 'Follow the strokes down the silver hair into the cloak. Follow the light grazing the crown and shoulder.'],
  ['below', 'Between banks', 'Trace the oil strokes over the translucent wash where the left bank turns from gold to lilac.'],
  ['wall', 'Climbing wall', 'Trace the paint down the wall and into the short touches in the moss.'],
  ['sky', 'From below', 'Follow the bright curve of the cloud on the left, then the shorter stroke of light on Fey’s shoulder.'],
  ['day', 'Open air', 'Compare the small curved marks on the nearest clouds with the broad patches around the distant towers.'],
  ['gold', 'The lower sea', 'Look down at the cloud tops. The brightest strokes follow the sunlit ridges.'],
  ['dusk', 'Afterglow', 'Switch to grayscale and follow the towers as they fade into the evening light.'],
];
const images = import.meta.glob('./*/*.webp', { eager: true, query: '?url', import: 'default' });
export const image = (version, key) => images['./' + version + '/' + key + '.webp'];
export const labels = {
  undercoat: 'Soar2 · original',
  painted: 'Soar2 · painted light study',
  classic: 'Soar · WebGPU',
  before: 'Soar2 · two palettes',
  palette: 'Soar2 · single palette',
  volume: 'Soar2 · prior surfaces',
  paint: 'Soar2 · painted light',
  gradient: 'Soar2 · previous sky',
  neutral: 'Soar2 · neutral atmosphere',
  atmosphere: 'Soar2 · previous materials',
  cast: 'Soar2 · previous lighting',
  mesh: 'Soar2 · before mesh update',
  far: 'Soar2 · previous shadows',
  sun: 'Soar2 · previous sunlight',
  soft: 'Soar2 · previous clouds',
  billows: 'Soar2 · blended clouds',
  after: 'Soar2 · new lighting',
};
export const pairs = [
  ['undercoat', 'painted', 'Soar2 painted light', paintedLight],
  ['classic', 'painted', 'Apricot sky · Soar vs Soar2', [scenes[0], scenes[1], scenes[2]]],
  ['cast', 'painted', 'Apricot sky · previous lighting', [scenes[0], scenes[2]]],
  ['classic', 'after', 'Soar vs Soar2'],
  ['soft', 'billows', 'Soar2 cloud blending', billows],
  ['sun', 'after', 'Soar2 sunlight on meshes', sunlight],
  ['far', 'after', 'Soar2 cloud and tower shadows', shadows],
  ['mesh', 'after', 'Soar2 mesh lighting', meshes],
  ['cast', 'after', 'Soar2 lighting', lighting],
  ['atmosphere', 'after', 'Soar2 concrete and moss', surfaces],
  ['neutral', 'after', 'Soar2 lighting update'],
  ['gradient', 'after', 'Soar2 earlier sky vs now'],
  ['paint', 'after', 'Soar2 light and surfaces'],
  ['volume', 'after', 'Soar2 materials'],
  ['volume', 'paint', 'Soar2 earlier brushwork'],
  ['palette', 'volume', 'Soar2 lighting change'],
  ['palette', 'after', 'Soar2 lighting and materials'],
  ['before', 'palette', 'Soar2 palette change'],
  ['before', 'after', 'Soar2 before vs now'],
  ['classic', 'before', 'Soar vs earlier Soar2'],
];

document.body.classList.add('renderers');
document.title = 'Soar2 · Renderer comparison';
document.querySelector('header strong').textContent = 'SOAR2';
document.querySelector('header > span').textContent = 'Renderer comparison';
const fly = document.querySelector('header a');
fly.href = '../';
fly.firstChild.textContent = 'Fly in Soar2 ';
document.querySelector('.details span + span').textContent = 'Medium  ·  1280 × 800';
document.querySelector('footer').textContent =
  'Each pair uses the same camera and preset. Try the split view to compare the concrete, moss and cloud edges. Grayscale makes changes in light and shade easier to see.';
