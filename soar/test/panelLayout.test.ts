import { describe, expect, it } from 'vitest';
import { debugEnabled, defaultLayout, restoreLayout, sidebarSize } from '../src/panelLayout';

describe('Soar sidebar', () => {
  it.each(['', '?cam=0,12,1', '?debug=0', '?debug=false', '?debug=no'])('keeps play mode for %s', search => {
    expect(debugEnabled(new URLSearchParams(search))).toBe(false);
  });

  it.each(['?debug', '?debug=1', '?at=125,475,300,0,f&debug=true'])('enables the editor for %s', search => {
    expect(debugEnabled(new URLSearchParams(search))).toBe(true);
  });

  it('keeps the old sidebar width until the user requests columns', () => {
    expect(sidebarSize(defaultLayout, 1440, 2)).toMatchObject({ columns: false, width: 300 });
    expect(sidebarSize({ ...defaultLayout, width: 410 }, 1440, 2).width).toBe(410);
  });

  it('stacks for folded or narrow panels without losing either width', () => {
    const layout = { ...defaultLayout, columns: true, width: 280, columnWidth: 580 };
    expect(sidebarSize(layout, 1440, 1)).toMatchObject({ columns: false, width: 280 });
    expect(sidebarSize(layout, 800, 2)).toMatchObject({ columns: false, width: 280 });
    expect(sidebarSize(layout, 850, 2)).toMatchObject({ columns: true, width: 510 });
    expect(sidebarSize(layout, 1440, 2)).toMatchObject({ columns: true, width: 580 });
  });

  it('allows both panels to fit at the minimum, even with a bad stored width', () => {
    expect(sidebarSize({ ...defaultLayout, width: NaN }, 1440, 2).width).toBe(300);
    expect(sidebarSize({ ...defaultLayout, columns: true, columnWidth: 99 }, 1440, 2).width).toBeGreaterThanOrEqual(487);
  });

  it('fits a third column only when there is room and remembers each width', () => {
    const layout = { ...defaultLayout, columns: true, columnWidth: 530, tripleWidth: 910 };
    expect(sidebarSize(layout, 1200, 3)).toMatchObject({ columns: false, width: 300 });
    expect(sidebarSize(layout, 1440, 3)).toMatchObject({ columns: true, width: 864, min: 735 });
    expect(sidebarSize(layout, 1600, 3)).toMatchObject({ columns: true, width: 910 });
    expect(sidebarSize(layout, 1200, 2)).toMatchObject({ columns: true, width: 530 });
  });

  it('preserves the old order and Style/Quality split with Debug folded', () => {
    const layout = restoreLayout({ qualityFirst: true, heightShare: 0.65, widthShare: 0.3 });
    expect(layout.order).toEqual(['Quality', 'Style', 'Debug']);
    expect(layout.heights).toEqual({ Quality: 0.35, Style: 0.65, Debug: 0.5 });
    expect(layout.widths).toEqual({ Quality: 0.7, Style: 0.3, Debug: 0.5 });
    expect(restoreLayout(layout)).toEqual(layout);
  });

  it('recovers missing panels and invalid splits in saved preferences', () => {
    const layout = restoreLayout({
      order: ['Quality', 'Style', 'Style'], heights: { Style: 1, Quality: -1, Debug: 0 }, widthShare: NaN,
    });
    expect(layout).toEqual(defaultLayout);
  });
});
