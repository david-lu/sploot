const scenes = [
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
const find = selector => document.querySelector(selector);
const stage = find('.stage');
const handle = find('input');
const buttons = [];
function show(i) {
  const [key, title, description] = scenes[i];
  find('h1').textContent = title;
  find('#count').textContent = String(i + 1).padStart(2, '0') + ' / ' + String(scenes.length).padStart(2, '0');
  find('#description').textContent = description;
  for (const [id, version] of [['before', 'original'], ['after', 'luminous']]) {
    const img = find('#' + id);
    img.src = images['./' + version + '/' + key + '.jpg'];
    img.alt = title + ' with ' + version + ' lighting';
  }
  buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(i === index)));
  history.replaceState(null, '', '#' + key);
}

scenes.forEach(([key, title], i) => {
  const button = document.createElement('button');
  const preview = new Image();
  preview.alt = '';
  preview.src = images['./luminous/' + key + '.jpg'];
  button.append(preview, title);
  button.onclick = () => show(i);
  buttons.push(button);
  find('nav').append(button);
});

function mode(split) {
  stage.classList.toggle('split', split);
  find('#pair').setAttribute('aria-pressed', String(!split));
  find('#split').setAttribute('aria-pressed', String(split));
}
find('#pair').onclick = () => mode(false);
find('#split').onclick = () => mode(true);
find('#gray').onclick = event => {
  event.currentTarget.setAttribute('aria-pressed', String(stage.classList.toggle('gray')));
};
handle.oninput = () => stage.style.setProperty('--cut', handle.value + '%');
show(Math.max(0, scenes.findIndex(([key]) => key === location.hash.slice(1))));
