// npm run test:camera after npx playwright install firefox
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { createServer } from 'vite';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
// Firefox exercises native pointer lock. Headless Chromium can deny lock.
const useChromium = process.argv.includes('--chromium');
const browser = useChromium ? await chromium.launch({ args: ['--enable-unsafe-swiftshader'] }) : await firefox.launch();
try {
  for (const root of ['.', 'monet']) {
    const server = await createServer({
      root, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      optimizeDeps: { entries: ['index.html'] },
    });
    const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
    try {
      await server.listen();
      if (root === 'monet') checkChase((await server.ssrLoadModule('/src/camera.ts')).ChaseCamera);
      await check(page, 'http://127.0.0.1:' + server.httpServer.address().port, root === 'monet');
      console.log(root === '.' ? 'Sploot' : 'Monet', 'camera controls passed');
    } finally {
      await page.close();
      await server.close();
    }
  }
} finally {
  await browser.close();
}

async function check(page, base, monet) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(25000);
  const row = Buffer.alloc(32);
  [0.3, 0.3, 0.15].forEach((v, i) => row.writeFloatLE(v, 12 + i * 4));
  row.set([245, 30, 30, 255, 255, 128, 128, 128], 24);
  await page.route('**/test.splat', route => route.fulfill({ contentType: 'application/octet-stream', body: row }));
  await page.goto(base + '/?url=/test.splat&up=y&mode=splat');
  await page.waitForFunction(() => window.viewer?.splatCount && viewer.controls.enabled);
  await page.locator('#loading').waitFor({ state: 'hidden' });
  const yaw = () => page.evaluate(() => viewer.controls.yaw);
  const start = await yaw();
  const mouse = page.mouse, key = page.keyboard;
  await mouse.click(410, 200);
  assert.equal(await page.evaluate(() => viewer.controls.firstPerson), false);
  await mouse.dblclick(410, 200);
  assert.equal(await page.evaluate(() => viewer.controls.firstPerson), false);
  await mouse.move(450, 200);
  close(await yaw(), start);
  await mouse.down();
  await mouse.move(550, 220);
  await mouse.up();
  await mouse.move(510, 220);
  close(await yaw(), start - 0.5);
  const afterDrag = await yaw();
  await mouse.down({ button: 'right' });
  await mouse.move(520, 220);
  await mouse.up({ button: 'right' });
  close(await yaw(), afterDrag);
  const eye = await page.evaluate(() => viewer.controls.eye());
  await key.down('ArrowLeft');
  assert.deepEqual(await page.evaluate(() => viewer.controls.input().move), [-1, 0, 0]);
  if (!monet) {
    await page.waitForFunction(eye => viewer.controls.eye().some((v, i) => Math.abs(v - eye[i]) > 1e-6), eye);
    close(await yaw(), afterDrag);
    close(await page.evaluate(() => viewer.controls.eye()[1]), eye[1]);
  }
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.deepEqual(await page.evaluate(() => viewer.controls.input().move), [0, 0, 0]);
  await key.up('ArrowLeft');
  if (!monet) {
    // An 8 ms tap between frames must move the camera. The next animation
    // timestamp can even be earlier than the release event.
    const tap = await page.evaluate(() => {
      const c = viewer.controls, home = c.state, eye = c.eye();
      let time = performance.now();
      performance.now = () => time;
      try {
        const key = type => document.body.dispatchEvent(new KeyboardEvent(type, { code: 'KeyD', bubbles: true }));
        key('keydown');
        time += 8;
        key('keyup');
        return { moved: c.eye().some((v, i) => Math.abs(v - eye[i]) > 1e-8), move: c.input().move };
      } finally {
        delete performance.now;
        window.dispatchEvent(new Event('blur'));
        c.set(home);
      }
    });
    assert.deepEqual(tap, { moved: true, move: [0,0,0] });
  }
  const touch = await page.evaluate(() => {
    const c = viewer.controls, canvas = viewer.canvas, zoom = c.zoom, home = c.state;
    let pinch = 0;
    c.zoom = delta => { pinch += delta; };
    canvas.setPointerCapture = () => {};
    const pointer = (type, id, x) => canvas.dispatchEvent(new PointerEvent(type, {
      pointerType: 'touch', pointerId: id, clientX: x, clientY: 150, buttons: 1,
    }));
    try {
      pointer('pointerdown', 1, 100);
      pointer('pointerdown', 2, 200);
      pointer('pointerdown', 3, 300);
      pointer('pointermove', 3, 240);
      pointer('pointercancel', 3, 240);
      pointer('pointermove', 2, 250);
      return { turn: c.yaw - home.yaw, pinch };
    } finally {
      pointer('pointerup', 1, 100);
      pointer('pointerup', 2, 250);
      delete canvas.setPointerCapture;
      c.zoom = zoom;
      c.set(home);
    }
  });
  close(touch.turn, 0);
  close(touch.pinch, Math.log(1.5));
  if (monet) {
    const boom = await page.evaluate(() => viewer.boom);
    await mouse.wheel(0, 100);
    await page.waitForFunction(boom => viewer.boom > boom, boom);
    close(await page.evaluate(() => viewer.boom), boom * Math.exp(0.1));
  }

  // Keyboard navigation inside the dock never captures the mouse.
  await page.focus('#collapse');
  await key.press('Tab');
  assert.equal(await page.evaluate(() => !!document.fullscreenElement || viewer.controls.firstPerson), false);
  await mouse.click(480, 220);
  // Firefox can update the DOM properties a frame before it dispatches
  // fullscreenchange. Wait for the app to process the transition too.
  const exit = () => page.waitForFunction(() =>
    !document.fullscreenElement && !document.pointerLockElement && !viewer.controls.firstPerson &&
    !document.documentElement.matches('.fullscreen, .mouse-look'));
  const enter = async (entry, expectLock) => {
    if (entry === 'button') await page.click('#fullscreen');
    else await key.press(entry);
    await page.waitForFunction(() => document.fullscreenElement && viewer.controls.firstPerson &&
      document.documentElement.matches('.fullscreen.mouse-look'));
    if (expectLock) await page.waitForFunction(() => document.pointerLockElement === viewer.canvas);
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#fullscreen')), false);

    // Move the real mouse with no button down. Check both axes, including
    // while moving forward, with Grab selected for ordinary drags.
    await mouse.move(512, 360);
    const angles = () => page.evaluate(() => [viewer.controls.yaw, viewer.controls.pitch]);
    const [y, p] = await angles();
    await key.down('w');
    assert.deepEqual(await page.evaluate(() => viewer.controls.input().move), [0, 0, 1]);
    await mouse.move(532, 370);
    await key.up('w');
    const [turned, tilted] = await angles();
    close(turned, y - 0.1);
    close(tilted, p + 0.05);
  };
  await page.evaluate(() => { viewer.controls.drag = viewer.controls.dragMoving = 'grab'; });
  for (const entry of ['Tab', 'f', 'button']) {
    await enter(entry, !useChromium);
    if (monet) assert.equal(await page.evaluate(() => viewer.view), 'third');
    await key.press(entry === 'f' ? 'f' : 'Tab');
    await exit();
    const released = await yaw();
    await mouse.move(480, 220);
    await mouse.move(500, 240);
    close(await yaw(), released);
  }

  // Escape must release even if the browser stays in fullscreen.
  await enter('Tab', !useChromium);
  await key.press('Escape');
  await page.waitForFunction(() => !document.pointerLockElement && !viewer.controls.firstPerson);
  await page.evaluate(() => document.fullscreenElement && document.exitFullscreen());
  await exit();

  // If capture is denied, motion inside the fullscreen canvas still looks
  // around. Neither leaving fullscreen nor a scene click may leave it on.
  await page.evaluate(() => { viewer.canvas.requestPointerLock = () => Promise.reject(new Error('denied')); });
  await enter('button', false);
  assert.equal(await page.evaluate(() => !!document.pointerLockElement), false);
  await key.press('Tab');
  await exit();
  const before = await yaw();
  await mouse.click(420, 190);
  await mouse.move(440, 190);
  close(await yaw(), before);

  // A late lock grant must not strand the pointer when fullscreen fails.
  await page.evaluate(() => {
    delete viewer.canvas.requestPointerLock;
    document.documentElement.requestFullscreen = () => Promise.reject(new Error('unavailable'));
  });
  await key.press('Tab');
  await exit();
  assert.deepEqual(errors, []);
}

function checkChase(ChaseCamera) {
  for (const fps of [30, 60, 120]) for (const metre of [0.05, 1, 100]) {
    const chase = new ChaseCamera(), dt = 1 / fps;
    const up = [0, -1, 0], look = [0, 0, -1];
    const step = (height, distance = 4.5) => chase.follow([0, -height * metre, 0], look, up, distance * metre, metre, dt);
    close(step(0).length, 4.5 * metre);
    const jump = step(0.2);
    close(jump.forward[1], 0);
    assert.ok(jump.pivot[1] < 0 && jump.pivot[1] > -0.2 * metre);
    assert.ok(step(0.2, 6).length > 4.5 * metre);
    // Moving the mouse changes the desired angle immediately. The orbit
    // itself eases into it, even while the camera is pinned against a wall.
    const pan = () => chase.follow([0, 0, 0], [1, 0, 0], up, 4.5 * metre, metre, dt);
    close(chase.constrain(0.3, dt), 0.3);
    const first = pan();
    assert.ok(first.forward[0] > 0 && first.forward[0] < 1);
    for (let i = 0; i < fps; i++) pan();
    close(pan().forward[0], 1);
    close(chase.constrain(1, dt), 0.3);
    for (let i = 0; i < fps; i++) chase.constrain(1, dt);
    close(chase.constrain(1, dt), 1);
    close(step(20).length, 4.5 * metre);
  }
}
