import { editionFromSubType, splitSetCode } from './normalize.ts';
import type { MatchResult, PrintingMatch, YgoPrinting } from './match.ts';

/** One TCGplayer price row (tcgcsv "prices" endpoint). */
export type TcgPrice = {
  productId: number;
  subTypeName: string;
  marketPrice: number | null;
  lowPrice: number | null;
  midPrice: number | null;
  highPrice: number | null;
};

/** [edition, market, low, mid, high] */
export type EditionPrice = [string, number | null, number | null, number | null, number | null];
/** [productId, groupId, approx (0/1), prices per edition] */
export type VersionEntry = [number, number, 0 | 1, EditionPrice[]];
/** [setCode, rarity, versions]: setCode and rarity exactly as YGOPRODeck spells them. */
export type PrintingEntry = [string, string, VersionEntry[]];

/** The file the app downloads. Keep `format` in step with the app's reader. */
export type PriceFile = {
  format: 1;
  source: string;
  /** tcgcsv's last-updated.txt for this data: the "price as of" time. */
  tcgcsvUpdatedAt: string;
  builtAt: string;
  /** TCGplayer set (group) id → name, for naming versions. */
  groups: Record<string, string>;
  printings: PrintingEntry[];
};

const money = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;

/** `editionOf` turns a TCGplayer price sub-type into the app's edition id (Pokémon: its finishes). */
export function buildPriceFile(
  matches: PrintingMatch[],
  prices: Map<number, TcgPrice[]>,
  groupNames: Map<number, string>,
  tcgcsvUpdatedAt: string,
  builtAt: string,
  editionOf: (subTypeName: string) => string = editionFromSubType
): { file: PriceFile; matchedWithoutPrice: number } {
  const usedGroups = new Set<number>();
  const printings: PrintingEntry[] = [];
  let matchedWithoutPrice = 0;

  for (const match of matches) {
    const versions: VersionEntry[] = [];
    for (const product of match.products) {
      const rows = prices.get(product.productId) ?? [];
      const editions: EditionPrice[] = rows
        .filter((row) => [row.marketPrice, row.lowPrice, row.midPrice].some((v) => v !== null))
        .map((row) => [
          editionOf(row.subTypeName),
          money(row.marketPrice),
          money(row.lowPrice),
          money(row.midPrice),
          money(row.highPrice),
        ]);
      if (!editions.length) continue;
      usedGroups.add(product.groupId);
      versions.push([product.productId, product.groupId, match.approx ? 1 : 0, editions]);
    }
    if (versions.length) printings.push([match.setCode, match.rarity, versions]);
    else matchedWithoutPrice++;
  }

  const groups: Record<string, string> = {};
  for (const id of [...usedGroups].sort((a, b) => a - b)) groups[id] = groupNames.get(id) ?? `Set ${id}`;

  return {
    file: {
      format: 1,
      source: 'TCGplayer prices via tcgcsv.com',
      tcgcsvUpdatedAt,
      builtAt,
      groups,
      printings,
    },
    matchedWithoutPrice,
  };
}

export type MatchStats = {
  printings: number;
  matched: number;
  exact: number;
  alias: number;
  placeholder: number;
  regional: number;
  override: number;
  unmatched: number;
  withVersions: number;
  /** Printings with a modern English code ("-EN###"). */
  enPrintings: number;
  enMatched: number;
  rate: number;
  enRate: number;
};

export function matchStats(result: MatchResult): MatchStats {
  const count = (method: string) => result.matches.filter((m) => m.method === method).length;
  const isEn = (code: string) => splitSetCode(code)?.region === 'EN';
  const enMatched = result.matches.filter((m) => isEn(m.setCode)).length;
  const enUnmatched = result.unmatchedPrintings.filter((p) => isEn(p.setCode)).length;
  const printings = result.matches.length + result.unmatchedPrintings.length;
  const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round((a / b) * 1000) / 10);
  return {
    printings,
    matched: result.matches.length,
    exact: count('exact'),
    alias: count('alias'),
    placeholder: count('placeholder'),
    regional: count('regional'),
    override: count('override'),
    unmatched: result.unmatchedPrintings.length,
    withVersions: result.matches.filter((m) => m.products.length > 1).length,
    enPrintings: enMatched + enUnmatched,
    enMatched,
    rate: pct(result.matches.length, printings),
    enRate: pct(enMatched, enMatched + enUnmatched),
  };
}

const top = <T,>(map: Map<T, number>, n: number) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);

function countBy<T>(items: T[], key: (item: T) => string): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) map.set(key(item), (map.get(key(item)) ?? 0) + 1);
  return map;
}

/** A readable Markdown report of what matched and what didn't. */
export function buildReport(
  result: MatchResult,
  stats: MatchStats,
  matchedWithoutPrice: number,
  groupNames: Map<number, string>,
  subTypes: Map<string, number>,
  tcgcsvUpdatedAt: string
): string {
  const lines: string[] = [];
  lines.push(`# Price match report`, '', `TCGplayer data as of ${tcgcsvUpdatedAt} (tcgcsv.com).`, '');
  lines.push(`## Match rate`, '');
  lines.push(`| | Printings | Matched | Rate |`, `|---|---:|---:|---:|`);
  lines.push(`| All YGOPRODeck TCG printings | ${stats.printings} | ${stats.matched} | ${stats.rate}% |`);
  lines.push(`| Modern English codes (-EN###) | ${stats.enPrintings} | ${stats.enMatched} | ${stats.enRate}% |`);
  lines.push('');
  lines.push(
    `How they matched: exact ${stats.exact}, rarity alias ${stats.alias}, placeholder rarity ${stats.placeholder}, ` +
      `regional fallback (approximate) ${stats.regional}, manual override ${stats.override}.`
  );
  lines.push(`Printings sold in more than one TCGplayer set (versions): ${stats.withVersions}.`);
  lines.push(`Matched but TCGplayer has no price yet: ${matchedWithoutPrice}.`, '');

  lines.push(`## Unmatched printings by set (top 40)`, '', `| Set | Unmatched |`, `|---|---:|`);
  for (const [name, n] of top(countBy(result.unmatchedPrintings, (p) => p.setName), 40)) lines.push(`| ${name} | ${n} |`);
  lines.push('');

  lines.push(`## Unmatched printings by region letters`, '', `| Region | Unmatched |`, `|---|---:|`);
  for (const [region, n] of top(
    countBy(result.unmatchedPrintings, (p) => {
      const parts = splitSetCode(p.setCode);
      return parts ? parts.region || '(none)' : '(odd code)';
    }),
    20
  ))
    lines.push(`| ${region} | ${n} |`);
  lines.push('');

  lines.push(`## Code found but rarity differs (top 30)`, '', `| YGOPRODeck → TCGplayer | Printings |`, `|---|---:|`);
  for (const [label, n] of top(result.rarityMisses, 30)) lines.push(`| ${label} | ${n} |`);
  lines.push('');

  lines.push(`## Unmatched TCGplayer products by set (top 40)`, '', `| TCGplayer set | Products |`, `|---|---:|`);
  for (const [name, n] of top(
    countBy(result.unmatchedProducts, (p) => groupNames.get(p.groupId) ?? String(p.groupId)),
    40
  ))
    lines.push(`| ${name} | ${n} |`);
  lines.push('');

  lines.push(`## TCGplayer price sub-types seen`, '');
  for (const [name, n] of top(subTypes, 20)) lines.push(`- ${name}: ${n}`);
  lines.push('', `Full lists: unmatched-printings.csv and unmatched-products.csv.`);
  return lines.join('\n') + '\n';
}

const csvCell = (value: string | number) => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function toCsv(header: string[], rows: (string | number)[][]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

export function unmatchedPrintingsCsv(printings: YgoPrinting[]): string {
  return toCsv(
    ['set_code', 'rarity', 'card', 'set_name'],
    printings.map((p) => [p.setCode, p.rarity, p.cardName, p.setName])
  );
}
