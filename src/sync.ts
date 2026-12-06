/**
 * Daily sync. Builds a small website folder that GitHub Pages serves to the Sift TCG app:
 *
 * Yu-Gi-Oh! (the site's top folder): TCGplayer prices from tcgcsv.com matched to
 * YGOPRODeck printings.
 *   prices.json             what the app downloads
 *   meta.json               tiny: when the data is from (the app checks this first)
 *   report.md               match rate and problem areas
 *   unmatched-*.csv         every printing / product that didn't match
 *   products-cache.json     product lists, so tomorrow only changed sets are re-fetched
 *
 * Pokémon (pokemon/): the card list, built from the open pokemon-tcg-data files, and
 * TCGplayer prices matched to it (see src/pokemon/).
 *   cards.json, cards-meta.json     the card list and its version (checked first)
 *   prices.json, meta.json          prices, in the same format as Yu-Gi-Oh!'s
 *   report.md, unmatched-*.csv, set-groups.csv, products-cache.json
 *
 * Every deploy replaces the whole site, so a game whose build fails gets yesterday's
 * files back instead of disappearing.
 *
 * Usage: node src/sync.ts [--out site] [--previous <pages url>] [--force]
 *                         [--cache .cache] [--offline] [--ygo cardinfo.json]
 *                         [--pokemon-data <pokemon-tcg-data clone, or a folder with sets.json and cards/>]
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { buildPriceFile, buildReport, matchStats, toCsv, unmatchedPrintingsCsv } from './build.ts';
import { getJson, getText, type FetchOptions } from './http.ts';
import { matchPrintings, type Overrides, type YgoPrinting } from './match.ts';
import type { PokemonCardFile } from './pokemon/cards.ts';
import { downloadPokemonCards, POKEMON_FILES, syncPokemon, type CardsMeta } from './pokemon/sync.ts';
import { downloadCategory, TCGCSV, type ProductsCache } from './tcgcsv.ts';

const YUGIOH_CATEGORY = 2;
const YGOPRODECK_CARDS = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';
const YUGIOH_FILES = [
  'prices.json',
  'meta.json',
  'report.md',
  'unmatched-printings.csv',
  'unmatched-products.csv',
  'products-cache.json',
];

type Meta = { format: number; tcgcsvUpdatedAt: string; builtAt: string };

const { values: args } = parseArgs({
  options: {
    out: { type: 'string', default: 'site' },
    previous: { type: 'string' },
    force: { type: 'boolean', default: false },
    cache: { type: 'string' },
    offline: { type: 'boolean', default: false },
    ygo: { type: 'string' },
    'pokemon-data': { type: 'string' },
  },
});

const fetchOptions: FetchOptions = { cacheDir: args.cache, offline: args.offline };
const log = (message: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
/** Shown as a red note on the GitHub Actions run, without failing it. */
const warn = (message: string) => console.log(`::error::${message.replace(/\r?\n/g, ' ')}`);

function setOutput(name: string, value: string) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function summary(text: string) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

/** Puts yesterday's published files back (after a failed build). Returns how many came back. */
async function restorePrevious(previous: string | undefined, dir: string, folder: string, files: string[]): Promise<number> {
  if (!previous) return 0;
  mkdirSync(dir, { recursive: true });
  let restored = 0;
  for (const file of files) {
    const text = await getText(`${previous}/${folder}${file}`).catch(() => null);
    if (text === null) continue;
    writeFileSync(join(dir, file), text);
    restored++;
  }
  return restored;
}

async function syncYugioh(out: string, previous: string | undefined, updatedAt: string, builtAt: string): Promise<string> {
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

  const oldCache: ProductsCache =
    (previous ? await getJson<ProductsCache>(`${previous}/products-cache.json`).catch(() => null) : null) ?? {};
  const data = await downloadCategory(YUGIOH_CATEGORY, oldCache, fetchOptions, log);

  const overrides = JSON.parse(readFileSync(new URL('../overrides.json', import.meta.url), 'utf8')) as Overrides;
  const result = matchPrintings(printings, data.products, overrides);
  const stats = matchStats(result);
  const { file, matchedWithoutPrice } = buildPriceFile(result.matches, data.prices, data.groupNames, updatedAt, builtAt);
  const report = buildReport(result, stats, matchedWithoutPrice, data.groupNames, data.subTypes, updatedAt);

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
      result.unmatchedProducts.map((p) => [p.productId, p.number, p.rarity, p.name, data.groupNames.get(p.groupId) ?? ''])
    )
  );
  writeFileSync(join(out, 'products-cache.json'), JSON.stringify(data.cache));
  log(`Yu-Gi-Oh!: ${stats.matched}/${stats.printings} printings matched (${stats.rate}%), -EN codes ${stats.enRate}%.`);
  return report;
}

async function main() {
  // Fresh every run (never from the dev cache): it decides whether anything changed.
  const updatedAt = (await getText(`${TCGCSV}/last-updated.txt`, { ...fetchOptions, refresh: true }))?.trim();
  if (!updatedAt) throw new Error('tcgcsv last-updated.txt is missing');
  log(`tcgcsv last updated ${updatedAt}`);
  const previous = args.previous?.replace(/\/$/, '');
  const out = args.out!;
  const builtAt = new Date().toISOString();

  // The Pokémon card list is rebuilt every run; its version says whether it changed.
  let pokemonCards: PokemonCardFile | null = null;
  try {
    pokemonCards = await downloadPokemonCards(fetchOptions, log, builtAt, args['pokemon-data']);
  } catch (error) {
    warn(`Pokémon card list: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (previous && !args.force) {
    const [ygoMeta, pokemonMeta, pokemonCardsMeta] = await Promise.all([
      getJson<Meta>(`${previous}/meta.json`).catch(() => null),
      getJson<Meta>(`${previous}/pokemon/meta.json`).catch(() => null),
      getJson<CardsMeta>(`${previous}/pokemon/cards-meta.json`).catch(() => null),
    ]);
    const unchanged =
      ygoMeta?.tcgcsvUpdatedAt === updatedAt &&
      pokemonMeta?.tcgcsvUpdatedAt === updatedAt &&
      (pokemonCards === null || pokemonCardsMeta?.version === pokemonCards.version);
    if (unchanged) {
      log('Already published this tcgcsv update and Pokémon card list; nothing to do.');
      setOutput('changed', 'false');
      return;
    }
  }

  mkdirSync(out, { recursive: true });
  const built: string[] = [];
  const failed: string[] = [];

  try {
    summary(await syncYugioh(out, previous, updatedAt, builtAt));
    built.push('Yu-Gi-Oh!');
  } catch (error) {
    failed.push('Yu-Gi-Oh!');
    warn(`Yu-Gi-Oh! prices failed, yesterday's files are kept: ${error instanceof Error ? error.message : String(error)}`);
    log(`Restored ${await restorePrevious(previous, out, '', YUGIOH_FILES)} Yu-Gi-Oh! files.`);
  }

  try {
    const pokemon = await syncPokemon({ out, cards: pokemonCards, previous, tcgcsvUpdatedAt: updatedAt, builtAt, fetchOptions, log });
    summary(`\n${pokemon.report}`);
    built.push('Pokémon');
  } catch (error) {
    failed.push('Pokémon');
    warn(`Pokémon failed, yesterday's files are kept: ${error instanceof Error ? error.message : String(error)}`);
    log(`Restored ${await restorePrevious(previous, join(out, 'pokemon'), 'pokemon/', POKEMON_FILES)} Pokémon files.`);
  }

  if (built.length === 0) throw new Error('Every game failed; nothing new to publish.');

  writeFileSync(
    join(out, 'index.html'),
    `<!doctype html><meta charset="utf-8"><title>Sift TCG prices</title>` +
      `<p>Daily TCGplayer price snapshot (via tcgcsv.com) and Pokémon card list for the Sift TCG app. Data as of ${updatedAt}.</p>` +
      `<ul><li><a href="report.md">Yu-Gi-Oh! match report</a></li><li><a href="meta.json">Yu-Gi-Oh! meta.json</a></li>` +
      `<li><a href="pokemon/report.md">Pokémon match report</a></li><li><a href="pokemon/cards-meta.json">Pokémon card list version</a></li></ul>\n`
  );
  setOutput('changed', 'true');
  log(`Done: built ${built.join(' and ')}${failed.length ? `; kept yesterday's ${failed.join(' and ')}` : ''}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
