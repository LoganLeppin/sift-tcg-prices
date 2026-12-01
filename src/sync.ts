/**
 * Daily price sync. Downloads TCGplayer prices from tcgcsv.com, matches them to
 * YGOPRODeck printings, and writes a small website folder that GitHub Pages serves:
 *
 *   prices.json             what the app downloads
 *   meta.json               tiny: when the data is from (the app checks this first)
 *   report.md               match rate and problem areas
 *   unmatched-*.csv         every printing / product that didn't match
 *   products-cache.json     product lists, so tomorrow only changed sets are re-fetched
 *
 * Usage: node src/sync.ts [--out site] [--previous <pages url>] [--force]
 *                         [--cache .cache] [--offline] [--ygo cardinfo.json]
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { buildPriceFile, buildReport, matchStats, toCsv, unmatchedPrintingsCsv, type TcgPrice } from './build.ts';
import { getJson, getText, type FetchOptions } from './http.ts';
import { matchPrintings, type Overrides, type TcgProduct, type YgoPrinting } from './match.ts';

const TCGCSV = 'https://tcgcsv.com';
const YUGIOH_CATEGORY = 2;
const YGOPRODECK_CARDS = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';

type Group = { groupId: number; name: string; abbreviation: string; modifiedOn: string };
type Product = {
  productId: number;
  groupId: number;
  name: string;
  extendedData?: { name: string; value: string }[];
};
type Envelope<T> = { success: boolean; results: T[] };
/** groupId → { modifiedOn, products: [productId, number, rarity, name] } */
type ProductsCache = Record<string, { modifiedOn: string; products: [number, string, string, string][] }>;
type Meta = { format: number; tcgcsvUpdatedAt: string; builtAt: string };

const { values: args } = parseArgs({
  options: {
    out: { type: 'string', default: 'site' },
    previous: { type: 'string' },
    force: { type: 'boolean', default: false },
    cache: { type: 'string' },
    offline: { type: 'boolean', default: false },
    ygo: { type: 'string' },
  },
});

const fetchOptions: FetchOptions = { cacheDir: args.cache, offline: args.offline };
const log = (message: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);

function setOutput(name: string, value: string) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function main() {
  // Fresh every run (never from the dev cache): it decides whether anything changed.
  const updatedAt = (await getText(`${TCGCSV}/last-updated.txt`, { ...fetchOptions, refresh: true }))?.trim();
  if (!updatedAt) throw new Error('tcgcsv last-updated.txt is missing');
  log(`tcgcsv last updated ${updatedAt}`);

  const previous = args.previous?.replace(/\/$/, '');
  if (previous && !args.force) {
    const meta = await getJson<Meta>(`${previous}/meta.json`).catch(() => null);
    if (meta?.tcgcsvUpdatedAt === updatedAt) {
      log('Already published this tcgcsv update; nothing to do.');
      setOutput('changed', 'false');
      return;
    }
  }

  // YGOPRODeck card list: the same data the app has, so keys line up exactly.
  log('Downloading the YGOPRODeck card list…');
  const ygo = args.ygo
    ? JSON.parse(readFileSync(args.ygo, 'utf8'))
    : await getJson<{ data: { name: string; card_sets?: { set_code: string; set_rarity: string; set_name: string }[] }[] }>(
        YGOPRODECK_CARDS,
        fetchOptions
      );
  if (!ygo?.data) throw new Error('YGOPRODeck card list is missing');
  const printings: YgoPrinting[] = [];
  for (const card of ygo.data) {
    for (const set of card.card_sets ?? []) {
      printings.push({ setCode: set.set_code, rarity: set.set_rarity, cardName: card.name, setName: set.set_name });
    }
  }
  log(`${printings.length} YGOPRODeck printings`);

  const groupsResponse = await getJson<Envelope<Group>>(`${TCGCSV}/tcgplayer/${YUGIOH_CATEGORY}/groups`, fetchOptions);
  if (!groupsResponse?.success) throw new Error('tcgcsv groups request failed');
  const groups = groupsResponse.results;
  const groupNames = new Map(groups.map((group) => [group.groupId, group.name]));
  log(`${groups.length} TCGplayer sets`);

  const oldCache: ProductsCache =
    (previous ? await getJson<ProductsCache>(`${previous}/products-cache.json`).catch(() => null) : null) ?? {};
  const newCache: ProductsCache = {};
  const products: TcgProduct[] = [];
  const prices = new Map<number, TcgPrice[]>();
  const subTypes = new Map<string, number>();
  let productRequests = 0;

  for (const [index, group] of groups.entries()) {
    const base = `${TCGCSV}/tcgplayer/${YUGIOH_CATEGORY}/${group.groupId}`;
    let cached = oldCache[group.groupId];
    if (!cached || cached.modifiedOn !== group.modifiedOn) {
      productRequests++;
      const response = await getJson<Envelope<Product>>(`${base}/products`, fetchOptions);
      cached = {
        modifiedOn: group.modifiedOn,
        products: (response?.results ?? []).flatMap((product): [number, string, string, string][] => {
          const field = (name: string) => product.extendedData?.find((entry) => entry.name === name)?.value;
          const number = field('Number');
          return number ? [[product.productId, number, field('Rarity') ?? '', product.name]] : [];
        }),
      };
    }
    newCache[group.groupId] = cached;
    for (const [productId, number, rarity, name] of cached.products) {
      products.push({ productId, groupId: group.groupId, number, rarity, name });
    }

    const priceResponse = await getJson<Envelope<TcgPrice>>(`${base}/prices`, fetchOptions);
    for (const row of priceResponse?.results ?? []) {
      if (!prices.has(row.productId)) prices.set(row.productId, []);
      prices.get(row.productId)!.push(row);
      subTypes.set(row.subTypeName, (subTypes.get(row.subTypeName) ?? 0) + 1);
    }
    if ((index + 1) % 50 === 0) log(`${index + 1}/${groups.length} sets (${productRequests} product lists fetched)`);
  }
  log(`${products.length} TCGplayer singles; product lists fetched for ${productRequests} sets`);

  const overrides = JSON.parse(readFileSync(new URL('../overrides.json', import.meta.url), 'utf8')) as Overrides;
  const result = matchPrintings(printings, products, overrides);
  const stats = matchStats(result);
  const builtAt = new Date().toISOString();
  const { file, matchedWithoutPrice } = buildPriceFile(result.matches, prices, groupNames, updatedAt, builtAt);
  const report = buildReport(result, stats, matchedWithoutPrice, groupNames, subTypes, updatedAt);

  const out = args.out!;
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'prices.json'), JSON.stringify(file));
  const meta: Meta & Record<string, unknown> = {
    format: file.format,
    tcgcsvUpdatedAt: updatedAt,
    builtAt,
    printings: file.printings.length,
    matchRate: stats.rate,
    enMatchRate: stats.enRate,
  };
  writeFileSync(join(out, 'meta.json'), JSON.stringify(meta, null, 2));
  writeFileSync(join(out, 'report.md'), report);
  writeFileSync(join(out, 'unmatched-printings.csv'), unmatchedPrintingsCsv(result.unmatchedPrintings));
  writeFileSync(
    join(out, 'unmatched-products.csv'),
    toCsv(
      ['product_id', 'number', 'rarity', 'name', 'tcgplayer_set'],
      result.unmatchedProducts.map((p) => [p.productId, p.number, p.rarity, p.name, groupNames.get(p.groupId) ?? ''])
    )
  );
  writeFileSync(join(out, 'products-cache.json'), JSON.stringify(newCache));
  writeFileSync(
    join(out, 'index.html'),
    `<!doctype html><meta charset="utf-8"><title>Sift TCG prices</title>` +
      `<p>Daily TCGplayer price snapshot (via tcgcsv.com) for the Sift TCG app. Data as of ${updatedAt}.</p>` +
      `<ul><li><a href="report.md">Match report</a></li><li><a href="meta.json">meta.json</a></li></ul>\n`
  );
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);

  setOutput('changed', 'true');
  log(`Done: ${stats.matched}/${stats.printings} printings matched (${stats.rate}%), -EN codes ${stats.enRate}%.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
