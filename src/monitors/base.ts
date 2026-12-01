import '../polyfill.js';
import { MonitorHealthStatus, ProductStockItem, StoreConfig } from '../types/index.js';

export class HttpError extends Error {
  public readonly status: number;
  public readonly retryAfterMs?: number;

  constructor(status: number, retryAfterMs?: number) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export interface CachedFetchResult {
  notModified: boolean;
  body: string;
}

export abstract class BaseStoreMonitor {
  public storeConfig: StoreConfig;
  protected health: MonitorHealthStatus;
  private responseCache = new Map<string, { etag?: string; lastModified?: string }>();

  constructor(storeConfig: StoreConfig) {
    this.storeConfig = storeConfig;
    this.health = {
      storeId: storeConfig.id,
      storeName: storeConfig.name,
      status: 'ONLINE',
      lastPollTimestamp: new Date().toISOString(),
      totalProductsChecked: 0,
      itemsInStock: 0
    };
  }

  public abstract poll(): Promise<ProductStockItem[]>;

  public getHealth(): MonitorHealthStatus {
    return { ...this.health };
  }

  /**
   * Conditional HTTP fetch using ETag / Last-Modified headers so unchanged
   * responses return 304 Not Modified without re-downloading or parsing.
   */
  protected async fetchWithCache(url: string, headers: Record<string, string> = {}): Promise<CachedFetchResult> {
    const userAgents = [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    ];

    const randomUa = userAgents[Math.floor(Math.random() * userAgents.length)];
    const isJsonRequest = headers['Accept']?.includes('application/json') || headers['accept']?.includes('application/json');
    const defaultHeaders: Record<string, string> = isJsonRequest
      ? {
          'User-Agent': randomUa,
          'Accept': 'application/json, text/plain, */*',
          'Accept-Language': 'en-CA,en-US;q=0.9,en;q=0.8',
          'Sec-Ch-Ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
          'Sec-Ch-Ua-Mobile': '?0',
          'Sec-Ch-Ua-Platform': '"Windows"',
          'Sec-Fetch-Dest': 'empty',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Site': 'same-origin'
        }
      : {
          'User-Agent': randomUa,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-CA,en-US;q=0.9,en;q=0.8',
          'Sec-Ch-Ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
          'Sec-Ch-Ua-Mobile': '?0',
          'Sec-Ch-Ua-Platform': '"Windows"',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
          'Sec-Fetch-User': '?1',
          'Upgrade-Insecure-Requests': '1'
        };

    const cached = this.responseCache.get(url);
    const conditionalHeaders: Record<string, string> = {};
    if (cached?.etag) conditionalHeaders['If-None-Match'] = cached.etag;
    if (cached?.lastModified) conditionalHeaders['If-Modified-Since'] = cached.lastModified;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        ...defaultHeaders,
        ...conditionalHeaders,
        ...headers
      },
      signal: AbortSignal.timeout(15000)
    });

    if (res.status === 304) {
      return { notModified: true, body: '' };
    }

    if (!res.ok) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      throw new HttpError(res.status, retryAfterMs);
    }

    const etag = res.headers.get('etag') ?? undefined;
    const lastModified = res.headers.get('last-modified') ?? undefined;
    if (etag || lastModified) {
      this.responseCache.set(url, { etag, lastModified });
    }

    return { notModified: false, body: await res.text() };
  }

  /**
   * Safe HTTP fetch wrapper with rotated User-Agent, timeout, and error handling
   */
  protected async fetchSafe(url: string, headers: Record<string, string> = {}): Promise<string> {
    this.responseCache.delete(url);
    const { body } = await this.fetchWithCache(url, headers);
    return body;
  }

  protected consecutiveErrors = 0;
  protected lastLoggedErrorTime = 0;
  protected backoffUntilMs = 0;

  public shouldSkipDueToBackoff(): boolean {
    return Date.now() < this.backoffUntilMs;
  }

  public logErrorOnce(msg: string): void {
    const now = Date.now();
    // Only log if 10 minutes have passed since last log to prevent spamming terminal
    if (now - this.lastLoggedErrorTime > 10 * 60 * 1000) {
      const remainingMin = Math.max(1, Math.round((this.backoffUntilMs - now) / 60000));
      console.warn(`[${this.constructor.name}] ${this.storeConfig.name}: ${msg} (backing off for ~${remainingMin}m)`);
      this.lastLoggedErrorTime = now;
    }
  }

  protected updateHealthSuccess(checkedCount: number, inStockCount: number): void {
    this.consecutiveErrors = 0;
    this.backoffUntilMs = 0;
    this.health.status = 'ONLINE';
    this.health.lastPollTimestamp = new Date().toISOString();
    this.health.totalProductsChecked = checkedCount;
    this.health.itemsInStock = inStockCount;
    this.health.lastErrorMessage = undefined;
  }

  protected updateHealthError(err: any): void {
    this.consecutiveErrors++;
    this.health.status = 'ERROR';
    this.health.lastPollTimestamp = new Date().toISOString();
    this.health.lastErrorMessage = err instanceof Error ? err.message : String(err);

    const now = Date.now();
    const jitterMs = Math.floor(Math.random() * 30_000);
    const maxBackoffMs = 60 * 60 * 1000; // Cap at 60 minutes

    if (err instanceof HttpError && err.retryAfterMs !== undefined) {
      const clamped = Math.min(maxBackoffMs, Math.max(60_000, err.retryAfterMs));
      this.backoffUntilMs = now + clamped + jitterMs;
    } else if (err instanceof HttpError && (err.status === 429 || err.status === 403)) {
      // Back off immediately on rate limit / WAF block with exponential backoff (5m, 10m, 20m, 40m, 60m)
      const baseMs = 5 * 60 * 1000;
      const expMs = Math.min(maxBackoffMs, baseMs * Math.pow(2, this.consecutiveErrors - 1));
      this.backoffUntilMs = now + expMs + jitterMs;
    } else if (this.consecutiveErrors >= 2) {
      const tenMinutes = 10 * 60 * 1000;
      this.backoffUntilMs = now + tenMinutes + jitterMs;
    }
  }
}
