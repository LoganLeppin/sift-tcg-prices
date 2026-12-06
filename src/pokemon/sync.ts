import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildPriceFile, toCsv } from '../build.ts';
import { getJson, type FetchOptions } from '../http.ts';
import { downloadCategory, type ProductsCache } from '../tcgcsv.ts';
import { buildCardFile, type PokemonCardFile, type UpstreamCard, type UpstreamSet } from './cards.ts';
import { finishFromSubType, matchPokemon, type PokemonMatchResult } from './match.ts';

/** The open data behind pokemontcg.io: one file of sets, one file of cards per set. */
export const POKEMON_DATA = 'https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master';
/** TCGplayer's Pokémon (English) category on tcgcsv. */
export const POKEMON_CATEGORY = 3;
/** Everything published in pokemon/, so a failed run can put yesterday's files back. */
export const POKEMON_FILES = [
  'cards.json',
  'cards-meta.json',
  'prices.json',
  'meta.json',
  'report.md',
  'unmatched-cards.csv',
  'unmatched-products.csv',
  'set-groups.csv',
  'products-cache.json',
];

export type CardsMeta = { format: number; version: string; builtAt: string; cards: number; sets: number };

type Log = (message: string) => void;

/**
 * Downloads pokemon-tcg-data (about 180 small files) and builds the app's card list.
 * `localDir` reads a downloaded copy instead, for development runs: either a clone of
 * pokemon-tcg-data (sets/en.json and cards/en/<set id>.json) or a flat folder (sets.json and
 * cards/<set id>.json).
 */
export async function downloadPokemonCards(
  fetchOptions: FetchOptions,
  log: Log,
  builtAt: string,
  localDir?: string
): Promise<PokemonCardFile> {
  const clone = localDir !== undefined && existsSync(join(localDir, 'sets', 'en.json'));
  const setsFile = localDir && (clone ? join(localDir, 'sets', 'en.json') : join(localDir, 'sets.json'));
  const cardsDir = localDir && (clone ? join(localDir, 'cards', 'en') : join(localDir, 'cards'));
  const sets = setsFile
    ? (JSON.parse(readFileSync(setsFile, 'utf8')) as UpstreamSet[])
    : await getJson<UpstreamSet[]>(`${POKEMON_DATA}/sets/en.json`, fetchOptions);
  if (!Array.isArray(sets) || sets.length === 0) throw new Error('pokemon-tcg-data sets/en.json is missing');
  const local = cardsDir ? new Set(readdirSync(cardsDir)) : null;
  const cardsBySet = new Map<string, UpstreamCard[]>();
  for (const set of sets) {
    const cards = local
      ? local.has(`${set.id}.json`)
        ? (JSON.parse(readFileSync(join(cardsDir!, `${set.id}.json`), 'utf8')) as UpstreamCard[])
        : null
      : await getJson<UpstreamCard[]>(`${POKEMON_DATA}/cards/en/${set.id}.json`, fetchOptions);
    if (Array.isArray(cards)) cardsBySet.set(set.id, cards);
    else log(`No cards file for Pokémon set ${set.id}`);
  }
  const { file, skipped } = buildCardFile(sets, cardsBySet, builtAt);
  if (skipped.length) log(`Skipped ${skipped.length} Pokémon cards without an id, number or picture: ${skipped.slice(0, 10).join(', ')}`);
  // A sudden drop means the upstream data is broken today: keep yesterday's list instead.
  if (file.cards.length < 15000) throw new Error(`Only ${file.cards.length} Pokémon cards; expected 20,000 or more`);
  log(`${file.cards.length} Pokémon cards in ${file.sets.length} sets (version ${file.version})`);
  return file;
}

export function cardsMeta(file: PokemonCardFile): CardsMeta {
  return { format: file.format, version: file.version, builtAt: file.builtAt, cards: file.cards.length, sets: file.sets.length };
}

/**
 * Writes pokemon/: the card list, and TCGplayer prices matched to it. With `cards` null
 * (today's card list failed), yesterday's published list is used and kept.
 */
export async function syncPokemon(options: {
  out: string;
  cards: PokemonCardFile | null;
  previous: string | undefined;
  tcgcsvUpdatedAt: string;
  builtAt: string;
  fetchOptions: FetchOptions;
  log: Log;
}): Promise<{ matched: number; cards: number; rate: number; report: string }> {
  const { out, previous, tcgcsvUpdatedAt, builtAt, fetchOptions, log } = options;
  const dir = join(out, 'pokemon');
  mkdirSync(dir, { recursive: true });

  let cards = options.cards;
  if (!cards) {
    cards = previous ? await getJson<PokemonCardFile>(`${previous}/pokemon/cards.json`).catch(() => null) : null;
    if (!cards?.cards) throw new Error('No Pokémon card list today, and none published before');
    log(`Using the published Pokémon card list (version ${cards.version})`);
  }
  writeFileSync(join(dir, 'cards.json'), JSON.stringify(cards));
  writeFileSync(join(dir, 'cards-meta.json'), JSON.stringify(cardsMeta(cards), null, 2));

  log('Downloading TCGplayer Pokémon sets and prices…');
  const oldCache: ProductsCache =
    (previous ? await getJson<ProductsCache>(`${previous}/pokemon/products-cache.json`).catch(() => null) : null) ?? {};
  const data = await downloadCategory(POKEMON_CATEGORY, oldCache, fetchOptions, log);

  const result = matchPokemon(cards, data.products, data.groupNames);
  const { file, matchedWithoutPrice } = buildPriceFile(
    result.matches,
    data.prices,
    data.groupNames,
    tcgcsvUpdatedAt,
    builtAt,
    finishFromSubType
  );
  const rate = cards.cards.length ? Math.round((result.matches.length / cards.cards.length) * 1000) / 10 : 0;
  const report = pokemonReport(cards, result, data.subTypes, matchedWithoutPrice, tcgcsvUpdatedAt);

  writeFileSync(join(dir, 'prices.json'), JSON.stringify(file));
  writeFileSync(
    join(dir, 'meta.json'),
    JSON.stringify(
      { format: file.format, tcgcsvUpdatedAt, builtAt, printings: file.printings.length, matchRate: rate, cardsVersion: cards.version },
      null,
      2
    )
  );
  writeFileSync(join(dir, 'report.md'), report);
  writeFileSync(
    join(dir, 'unmatched-cards.csv'),
    toCsv(
      ['card_id', 'code', 'name', 'rarity', 'set'],
      result.unmatchedCards.map((card) => [card.i, card.c, card.m, card.r, cards.sets[card.s]?.[1] ?? ''])
    )
  );
  writeFileSync(
    join(dir, 'unmatched-products.csv'),
    toCsv(
      ['product_id', 'number', 'rarity', 'name', 'tcgplayer_set'],
      result.unmatchedProducts.map((p) => [p.productId, p.number, p.rarity, p.name, data.groupNames.get(p.groupId) ?? ''])
    )
  );
  writeFileSync(
    join(dir, 'set-groups.csv'),
    toCsv(
      ['set_id', 'set_name', 'tcgplayer_sets'],
      result.pairings.map((pairing) => [
        pairing.setId,
        pairing.setName,
        pairing.groups.map((group) => `${data.groupNames.get(group.groupId) ?? group.groupId} (${group.shared})`).join('; '),
      ])
    )
  );
  writeFileSync(join(dir, 'products-cache.json'), JSON.stringify(data.cache));
  log(`Pokémon: ${result.matches.length}/${cards.cards.length} cards matched (${rate}%)`);
  return { matched: result.matches.length, cards: cards.cards.length, rate, report };
}

/** A readable Markdown report: match rate, the sets that match worst, and odd sub-types. */
export function pokemonReport(
  cards: PokemonCardFile,
  result: PokemonMatchResult,
  subTypes: Map<string, number>,
  matchedWithoutPrice: number,
  tcgcsvUpdatedAt: string
): string {
  const total = cards.cards.length;
  const matched = result.matches.length;
  const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round((a / b) * 1000) / 10);
  const byNumber = result.matches.filter((match) => match.method === 'number').length;
  const versions = result.matches.filter((match) => match.products.length > 1).length;
  const lines: string[] = [
    '# Pokémon price match report',
    '',
    `TCGplayer data as of ${tcgcsvUpdatedAt} (tcgcsv.com). Card list version ${cards.version}.`,
    '',
    '| | Cards | Matched | Rate |',
    '|---|---:|---:|---:|',
    `| All cards | ${total} | ${matched} | ${pct(matched, total)}% |`,
  ];
  // The last two years of sets: what most people collect.
  const recentSets = new Set(
    cards.sets.flatMap((set, index) => (set[4] && set[4] >= String(new Date().getUTCFullYear() - 2) ? [index] : []))
  );
  const recent = cards.cards.filter((card) => recentSets.has(card.s)).length;
  const setOf = new Map(cards.cards.map((card) => [card.i, card.s]));
  const recentMatched = result.matches.filter((match) => recentSets.has(setOf.get(match.cardId) ?? -1)).length;
  lines.push(`| Sets from the last two years | ${recent} | ${recentMatched} | ${pct(recentMatched, recent)}% |`, '');
  lines.push(`Matched by number only (names spelled differently): ${byNumber}. Cards with several TCGplayer products (versions): ${versions}.`);
  lines.push(`Matched but TCGplayer has no price yet: ${matchedWithoutPrice}.`, '');

  const unmatchedBySet = new Map<string, number>();
  for (const card of result.unmatchedCards) {
    const name = cards.sets[card.s]?.[1] ?? '?';
    unmatchedBySet.set(name, (unmatchedBySet.get(name) ?? 0) + 1);
  }
  lines.push('## Unmatched cards by set (top 40)', '', '| Set | Unmatched |', '|---|---:|');
  for (const [name, count] of [...unmatchedBySet].sort((a, b) => b[1] - a[1]).slice(0, 40)) lines.push(`| ${name} | ${count} |`);
  lines.push('');

  const unpaired = result.pairings.filter((pairing) => pairing.groups.length === 0);
  lines.push(`## Sets with no TCGplayer set (${unpaired.length})`, '');
  for (const pairing of unpaired) lines.push(`- ${pairing.setName} (${pairing.setId})`);
  lines.push('');

  lines.push('## TCGplayer price sub-types seen', '');
  for (const [name, count] of [...subTypes].sort((a, b) => b[1] - a[1]).slice(0, 20)) lines.push(`- ${name}: ${count}`);
  lines.push('', 'Full lists: unmatched-cards.csv, unmatched-products.csv and set-groups.csv (which TCGplayer sets each set was paired with).');
  return `${lines.join('\n')}\n`;
}
