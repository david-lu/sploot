// Load only the captures for this edition. Neither gallery is part of the game bundle.
const { scenes: defaults, image, labels, pairs } = import.meta.env.SOAR2
  ? await import('../../soar2/comparison/gallery.js')
  : await import('./lighting.js');

const find = selector => document.querySelector(selector);
const stage = find('.stage');
const handle = find('input');
const buttons = [];
let scenes;
const url = new URL(location.href);
let pair = pairs[0];
if (pairs.length > 1) {
  const compare = document.createElement('select');
  compare.setAttribute('aria-label', 'Compare renderers');
  for (const [left, right, title] of pairs) compare.add(new Option(title, left + '-' + right));
  compare.value = url.searchParams.get('pair') ?? compare.value;
  if (compare.selectedIndex < 0) compare.selectedIndex = 0;
  pair = pairs[compare.selectedIndex];
  compare.onchange = () => {
    pair = pairs[compare.selectedIndex];
    url.searchParams.set('pair', compare.value);
    selectScenes();
  };
  find('.tools').prepend(compare);
}

function show(i) {
  const [key, title, description] = scenes[i];
  find('h1').textContent = title;
  find('#count').textContent = String(i + 1).padStart(2, '0') + ' / ' + String(scenes.length).padStart(2, '0');
  find('#description').textContent = description;
  for (const [id, version] of [['before', pair[0]], ['after', pair[1]]]) {
    const img = find('#' + id);
    img.src = image(version, key);
    img.alt = title + ' · ' + labels[version];
    img.nextElementSibling.textContent = labels[version];
  }
  buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(i === index)));
  handle.setAttribute('aria-label', labels[pair[0]] + ' image width');
  url.hash = key;
  history.replaceState(null, '', url);
}

// The material comparison includes close cameras unavailable in the
// older captures. Keep the current view when the next pair has it too.
function selectScenes() {
  const next = pair[3] ?? defaults;
  if (next !== scenes) {
    scenes = next;
    buttons.length = 0;
    scenes.forEach(([key, title], i) => {
      const button = document.createElement('button');
      const preview = new Image();
      preview.alt = '';
      preview.src = image(pair[1], key);
      button.append(preview, title);
      button.onclick = () => show(i);
      buttons.push(button);
    });
    find('nav').replaceChildren(...buttons);
  }
  show(Math.max(0, scenes.findIndex(([key]) => key === url.hash.slice(1))));
}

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
selectScenes();
