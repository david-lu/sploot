// iPadOS can request a desktop page, including a Mac user agent and a trackpad.
export function touchLayout(agent: string, touches: number, coarse: boolean, shortSide: number) {
  if (/iPad/.test(agent) || (/Macintosh|MacIntel/.test(agent) && touches > 1)) return 'tablet';
  if (/iPhone|iPod/.test(agent)) return 'phone';
  if (/Android/.test(agent) || (coarse && touches > 0)) return shortSide >= 600 ? 'tablet' : 'phone';
  return null;
}

export const layout = typeof window === 'undefined' ? null : touchLayout(
  navigator.userAgent, navigator.maxTouchPoints, matchMedia('(pointer: coarse)').matches,
  Math.min(screen.width, screen.height),
);
export const shadowSize = layout ? 2048 : 4096;
export const portrait = layout && matchMedia('(orientation: portrait)');

// The world, clouds and skyline all have multisampled targets. Limit their
// combined footprint before allocating any of them, including on Retina iPads.
export function mobileRatio(width: number, height: number) {
  return Math.min(1, Math.sqrt(540_000 / Math.max(1, width * height)));
}

export function landscapeReady() {
  if (!portrait?.matches) return Promise.resolve();
  return new Promise<void>(resolve => portrait.addEventListener('change', () => resolve(), { once: true }));
}
