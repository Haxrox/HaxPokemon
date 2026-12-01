import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMonitors } from '../src/monitors/factory.js';
import { ShopifyMonitor } from '../src/monitors/shopifyMonitor.js';
import { StoreConfig } from '../src/types/index.js';

const mockStore: StoreConfig = {
  id: 'house-of-cards',
  name: 'House of Cards (BC)',
  category: 'VANCOUVER_LGS',
  baseUrl: 'https://houseofcards.ca',
  pollIntervalSeconds: 240,
  enabled: true,
  channelKey: 'bc-local-shops'
};

describe('ShopifyMonitor & BaseStoreMonitor rate-limit handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not hit fallback /products.json on HTTP 429 and backs off immediately', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('Too Many Requests', {
        status: 429,
        headers: { 'Retry-After': '120' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const monitor = new ShopifyMonitor(mockStore);
    const items = await monitor.poll();

    expect(items).toEqual([]);
    // Must only call fetch once (no fallback to /products.json on 429)
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(monitor.getHealth().status).toBe('ERROR');
    expect(monitor.getHealth().lastErrorMessage).toBe('HTTP 429');
    // Should immediately be in backoff after a 429
    expect(monitor.shouldSkipDueToBackoff()).toBe(true);
  });

  it('falls back to /products.json when collection endpoint returns HTTP 404', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            products: [
              {
                id: 101,
                title: 'Pokemon TCG Scarlet & Violet Booster Box',
                handle: 'sv-booster-box',
                vendor: 'House of Cards',
                product_type: 'TCG',
                created_at: '2026-01-01T00:00:00Z',
                published_at: '2026-01-01T00:00:00Z',
                variants: [{ id: 1, title: 'Default', price: '149.99', sku: 'SV01-BB', available: true }],
                images: []
              }
            ]
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const monitor = new ShopifyMonitor(mockStore);
    const items = await monitor.poll();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(items).toHaveLength(1);
    expect(items[0].inStock).toBe(true);
    expect(monitor.getHealth().status).toBe('ONLINE');
    expect(monitor.shouldSkipDueToBackoff()).toBe(false);
  });

  it('backs off immediately on HTTP 403 and sends JSON headers for Shopify API', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const monitor = new ShopifyMonitor(mockStore);
    await monitor.poll();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect((init?.headers as Record<string, string>)['Accept']).toBe('application/json');
    expect((init?.headers as Record<string, string>)['Sec-Fetch-Mode']).toBe('cors');
    expect(monitor.shouldSkipDueToBackoff()).toBe(true);
  });

  it('instantiates a monitor for every configured store in createMonitors()', () => {
    const monitors = createMonitors();
    const ids = monitors.map(m => m.storeConfig.id);

    expect(ids).toEqual(
      expect.arrayContaining([
        'zephyr-epic',
        'house-of-cards',
        'pokemoncenter-ca',
        'bestbuy-ca',
        'gamestop-ca',
        'walmart-ca',
        '401-games',
        'hobbiesville',
        'facetoface-games'
      ])
    );

    for (const monitor of monitors) {
      expect(typeof monitor.poll).toBe('function');
      expect(monitor.getHealth().storeId).toBe(monitor.storeConfig.id);
    }
  });

  it('sends If-None-Match ETag and handles 304 Not Modified cleanly', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            products: [
              {
                id: 202,
                title: 'Pokemon TCG Prismatic Evolutions ETB',
                handle: 'prismatic-etb',
                vendor: 'House of Cards',
                product_type: 'TCG',
                created_at: '2026-01-01T00:00:00Z',
                published_at: '2026-01-01T00:00:00Z',
                variants: [{ id: 2, title: 'Default', price: '79.99', sku: 'PE-ETB', available: true }],
                images: []
              }
            ]
          }),
          { status: 200, headers: { ETag: '"abc123"' } }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }));

    vi.stubGlobal('fetch', fetchMock);

    const monitor = new ShopifyMonitor(mockStore);
    const first = await monitor.poll();
    expect(first).toHaveLength(1);

    const second = await monitor.poll();
    expect(second).toEqual([]);
    expect(monitor.getHealth().status).toBe('ONLINE');
    expect(monitor.getHealth().totalProductsChecked).toBe(1);

    const [, secondInit] = fetchMock.mock.calls[1];
    expect((secondInit?.headers as Record<string, string>)['If-None-Match']).toBe('"abc123"');
  });
});
