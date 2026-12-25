import { describe, expect, it } from 'vitest';
import { DASHBOARD_NAV_ITEMS } from '@/lib/navigation';

describe('dashboard navigation', () => {
  it('exposes all 10 required Leadway modules with unique hrefs', () => {
    expect(DASHBOARD_NAV_ITEMS).toHaveLength(10);
    const hrefs = DASHBOARD_NAV_ITEMS.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(10);
    expect(hrefs).toEqual([
      '/',
      '/scheduler',
      '/calendar',
      '/inbox',
      '/insights',
      '/media',
      '/accounts',
      '/history',
      '/logs',
      '/settings',
    ]);
  });
});
