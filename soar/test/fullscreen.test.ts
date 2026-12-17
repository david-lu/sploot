import { afterEach, expect, it, vi } from 'vitest';
import { fullscreenButton } from '../../demo/fullscreen';

afterEach(() => { vi.unstubAllGlobals(); });

it.each(['Tab', 'button'])('requests pointer lock before %s consumes the fullscreen gesture', (entry) => {
  const calls: string[] = [];
  const root = {
    classList: { toggle() {}, remove() {} },
    requestFullscreen() { calls.push('fullscreen'); },
  };
  const doc = Object.assign(new EventTarget(), {
    fullscreenEnabled: true, fullscreenElement: null as typeof root | null,
    documentElement: root, exitFullscreen() { calls.push('exit'); },
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', new EventTarget());
  const button = { setAttribute() {} } as unknown as HTMLButtonElement;
  fullscreenButton(button, 'Tab', () => { calls.push('lock'); });
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { code: 'Tab', [modifier]: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(calls).toEqual([]);
  const toggle = () => {
    if (entry === 'Tab') window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Tab' }));
    else button.onclick!(new Event('click') as PointerEvent);
  };

  // Both requests must be made synchronously in the original input handler.
  toggle();
  expect(calls).toEqual(['lock', 'fullscreen']);
  doc.fullscreenElement = root;
  toggle();
  expect(calls).toEqual(['lock', 'fullscreen', 'exit']);
});
