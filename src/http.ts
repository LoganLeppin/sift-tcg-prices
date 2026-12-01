import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const USER_AGENT = 'SiftTCG-price-sync/1.0 (+https://github.com/LoganLeppin/sift-tcg-prices)';

/** Pause between requests: tcgcsv is a free service, so one request at a time, unhurried. */
const GAP_MS = 250;
let lastRequest = 0;

export type FetchOptions = {
  /** Local folder that keeps raw responses (for development runs). */
  cacheDir?: string;
  /** Only read from cacheDir, never the network. */
  offline?: boolean;
  /** Always ask the network (unless offline), but still save the answer to cacheDir. */
  refresh?: boolean;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET with a descriptive User-Agent, one request at a time, retrying gently on errors. */
export async function getText(url: string, options: FetchOptions = {}): Promise<string | null> {
  const cachePath = options.cacheDir ? join(options.cacheDir, url.replace(/^https?:\/\//, '').replace(/[?&=]/g, '_')) : null;
  if (cachePath && existsSync(cachePath) && (options.offline || !options.refresh)) return readFileSync(cachePath, 'utf8');
  if (options.offline) throw new Error(`Not in cache (offline run): ${url}`);

  for (let attempt = 1; ; attempt++) {
    const wait = lastRequest + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    try {
      const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json, text/plain' } });
      if (response.status === 404) return null;
      if (response.ok) {
        const text = await response.text();
        if (cachePath) {
          mkdirSync(dirname(cachePath), { recursive: true });
          writeFileSync(cachePath, text);
        }
        return text;
      }
      if (attempt >= 4 || (response.status < 500 && response.status !== 429)) {
        throw new Error(`HTTP ${response.status} for ${url}`);
      }
    } catch (error) {
      if (attempt >= 4) throw error;
    }
    await sleep(2000 * attempt * attempt);
  }
}

export async function getJson<T>(url: string, options: FetchOptions = {}): Promise<T | null> {
  const text = await getText(url, options);
  return text === null ? null : (JSON.parse(text) as T);
}
