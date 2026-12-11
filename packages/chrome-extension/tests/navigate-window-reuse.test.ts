/**
 * @fileoverview chrome_navigate window reuse
 * @description Navigating to a URL that is not open yet must add a tab to the
 * user's existing Chrome window; a window is only created when none is open.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { navigateTool } from '@/entrypoints/background/tools/browser/common';

const TARGET_URL = 'https://example.com/new-page';

type WindowLike = { id: number; type?: string };
type TabLike = { id: number; url?: string; windowId?: number };

function installChrome({
  lastFocusedWindow,
  createdTab,
  createdWindow,
}: {
  lastFocusedWindow: WindowLike | undefined;
  createdTab: TabLike;
  createdWindow: WindowLike & { tabs?: TabLike[] };
}) {
  const fakeChrome = {
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      get: vi.fn(async (tabId: number) => ({ ...createdTab, id: tabId })),
      create: vi.fn().mockResolvedValue(createdTab),
      update: vi.fn().mockResolvedValue({}),
    },
    windows: {
      getLastFocused: vi.fn().mockResolvedValue(lastFocusedWindow),
      create: vi.fn().mockResolvedValue(createdWindow),
      update: vi.fn().mockResolvedValue({}),
    },
  };
  vi.stubGlobal('chrome', fakeChrome);
  return fakeChrome;
}

describe('chrome_navigate window reuse', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens a new tab in the existing window instead of creating a window', async () => {
    const fakeChrome = installChrome({
      lastFocusedWindow: { id: 7, type: 'normal' },
      createdTab: { id: 42, url: TARGET_URL, windowId: 7 },
      createdWindow: { id: 99 },
    });

    const result = await navigateTool.execute({ url: TARGET_URL });

    expect(fakeChrome.tabs.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: TARGET_URL, windowId: 7 }),
    );
    expect(fakeChrome.windows.create).not.toHaveBeenCalled();
    expect((result.content[0] as { text: string }).text).toContain(
      'Opened URL in new tab in existing window',
    );
  });

  it('creates a window when no window is open', async () => {
    const fakeChrome = installChrome({
      lastFocusedWindow: undefined,
      createdTab: { id: 42, url: TARGET_URL, windowId: 99 },
      createdWindow: { id: 99, tabs: [{ id: 42, url: TARGET_URL }] },
    });
    // Chrome rejects getLastFocused when no window exists
    fakeChrome.windows.getLastFocused.mockRejectedValueOnce(new Error('No window with id: -1'));

    const result = await navigateTool.execute({ url: TARGET_URL });

    expect(fakeChrome.tabs.create).not.toHaveBeenCalled();
    expect(fakeChrome.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: TARGET_URL }),
    );
    expect((result.content[0] as { text: string }).text).toContain('Opened URL in new window');
  });
});
