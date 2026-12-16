import { describe, expect, it } from 'vitest';
import { defaultLayout, sidebarSize } from '../src/panelLayout';

describe('Soar sidebar', () => {
  it('keeps the old sidebar width until the user requests columns', () => {
    expect(sidebarSize(defaultLayout, 1440, true)).toMatchObject({ columns: false, width: 300 });
    expect(sidebarSize({ ...defaultLayout, width: 410 }, 1440, true).width).toBe(410);
  });

  it('stacks for folded or narrow panels without losing either width', () => {
    const layout = { ...defaultLayout, columns: true, width: 280, columnWidth: 580 };
    expect(sidebarSize(layout, 1440, false)).toMatchObject({ columns: false, width: 280 });
    expect(sidebarSize(layout, 800, true)).toMatchObject({ columns: false, width: 280 });
    expect(sidebarSize(layout, 850, true)).toMatchObject({ columns: true, width: 510 });
    expect(sidebarSize(layout, 1440, true)).toMatchObject({ columns: true, width: 580 });
  });

  it('allows both panels to fit at the minimum, even with a bad stored width', () => {
    expect(sidebarSize({ ...defaultLayout, width: NaN }, 1440, true).width).toBe(300);
    expect(sidebarSize({ ...defaultLayout, columns: true, columnWidth: 99 }, 1440, true).width).toBeGreaterThanOrEqual(487);
  });
});
