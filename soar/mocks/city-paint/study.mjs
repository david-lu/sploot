// This module only loads in the optional preview server.
const air = ['Current', 'Bank mist', 'Cloud colour'];
const paint = ['Current', 'Gouache', 'Dry brush'];
export const contact = { value: 0 };
export const finish = { value: 0 };
let atmosphere = 0;

export function recipe(source, sky, surface) {
  const changes = {};
  if (sky === 1) {
    // Retain the different tints and directional light on the two bearings.
    const layer = {
      cloudHazeHeight: 335, cloudHazeFalloff: 0.83,
      cloudHazeNear: 60, cloudHazeFar: 500,
      cloudHazeNearStrength: 0.24, cloudHazeFarStrength: 0.73,
    };
    Object.assign(changes, layer, {
      awayHaze: { ...source.awayHaze, ...layer },
      windowFadeDistance: 440, edgeOpacity: 0.36,
    });
  }
  if (sky === 2) Object.assign(changes, {
    buildingBounce: 0.9, buildingAwayBounce: 1.04, buildingAwayShade: source.cloudAwayShade,
    windowDepth: 0.52, buildingAwayWindowDepth: 0.58, windowFadeDistance: 410,
    facadeContrast: 0.28, edgeReach: 200,
  });
  if (surface === 1) Object.assign(changes, {
    washWidth: 1.6, washStrength: 0.65, wallStrength: 0.54,
    edgeWidth: 4, edgeOpacity: 0.28, edgeSketch: 1.1, edgeWobble: 0.07,
    buildingSpecular: source.buildingSpecular * 0.63,
  });
  if (surface === 2) Object.assign(changes, {
    washWidth: 1.2, washStrength: 0.84, wallStrength: 0.93, wallBrush: 1.68,
    edgeWidth: 6, edgeSketch: 1.58, edgeOpacity: 0.74, edgeWobble: 0.14,
    buildingSpecular: source.buildingSpecular * 0.86,
  });
  return changes;
}

export function previewOptions(source) {
  return { ...source, ...recipe(source, atmosphere, finish.value) };
}

export function installPreview(apply) {
  const hud = document.createElement('div');
  hud.style.cssText = 'position:fixed;z-index:80;bottom:16px;left:50%;transform:translateX(-50%);background:#161827df;color:#fff9ec;border-radius:8px;padding:9px 14px;font:13px system-ui;white-space:nowrap;pointer-events:none';
  // Soar hides extra children of body when playing outside the debug panel.
  document.querySelector('#app').append(hud);
  function select(sky, surface) {
    atmosphere = sky;
    contact.value = Number(sky === 2);
    finish.value = surface;
    hud.textContent = '1  ·  ' + air[sky] + '     /     2  ·  ' + paint[surface] + '     /     0  ·  Reset';
    apply();
  }
  window.cityStudy = select;
  window.addEventListener('keydown', event => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey ||
        event.target.matches?.('input, textarea, select')) return;
    if (event.code === 'Digit0') select(0, 0);
    if (event.code === 'Digit1') select((atmosphere + 1) % air.length, finish.value);
    if (event.code === 'Digit2') select(atmosphere, (finish.value + 1) % paint.length);
    if (event.code === 'Backquote') hud.hidden = !hud.hidden;
  });
  select(1, 0);
}

// Reference the live palette and height map. Clearing the reference on maps
// with no sea keeps the ordinary lighting path available for isolated scenes.
export const bank = { studyContact: contact };
export function connectBank(uniforms, dimensions) {
  sea = uniforms.get('tSea').value;
  bank.studySeaOn = uniforms.get('seaOn');
  scale = dimensions;
  bank.studyRamp = uniforms.get('toonRamp');
  bank.studyAway = uniforms.get('awayRamp');
  bank.studyDirection = uniforms.get('directionalClouds');
  bank.studyBelow = uniforms.get('hazeBelow');
}

// Average the bank under a tower once. This avoids a seventeenth sampler
// in the city material and leaves the cloud passes alone.
let sea, scale;
export function bankHeight(x, z) {
  if (!sea) return 0;
  const { width: n, data } = sea.image;
  const col = Math.floor(n * (x / scale.x + 0.5));
  const row = Math.floor(n * (z / scale.x + 0.5));
  const wrap = i => (i + n) % n;
  let sum = 0;
  for (let v = -1; v <= 1; v++) {
    for (let u = -1; u <= 1; u++) sum += data[wrap(row + v) * n + wrap(col + u)];
  }
  return scale.y + scale.z * sum / (9 * 255);
}
