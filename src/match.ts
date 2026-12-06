import {
  normalizeRarity,
  normalizeSetCode,
  regionalAlternatives,
  setPrefix,
} from './normalize.ts';

/** One printing as YGOPRODeck lists it (the app's printing key is setCode + rarity, raw). */
export type YgoPrinting = { setCode: string; rarity: string; cardName: string; setName: string };

/** One TCGplayer single (a product with a card number). */
export type TcgProduct = { productId: number; groupId: number; number: string; rarity: string; name: string };

/**
 * overrides.json: fixes for spelling differences and odd cases.
 * Rarity names are written the way each site spells them; they're normalized on load.
 */
export type Overrides = {
  /** YGOPRODeck rarity → TCGplayer rarities to also try, everywhere. */
  rarityAliases?: Record<string, string[]>;
  /** Same, but only for one set prefix (e.g. "RA05"). */
  setRarityAliases?: Record<string, Record<string, string[]>>;
  /** YGOPRODeck rarities that are placeholders ("New"): match if the code has only one TCGplayer rarity. */
  placeholderRarities?: string[];
  /** Region letters → regions to borrow a price from, in order (approximate). "" means no region. */
  regionFallbacks?: Record<string, string[]>;
  /** Pins for single printings, keyed "SET-CODE|Rarity" exactly as YGOPRODeck spells them. */
  printings?: Record<string, { productIds?: number[]; none?: boolean; approx?: boolean }>;
};

/** `number`: Pokémon only, matched on the card number when the names are spelled differently. */
export type MatchMethod = 'exact' | 'alias' | 'placeholder' | 'regional' | 'override' | 'number';

export type PrintingMatch = {
  setCode: string;
  rarity: string;
  /** Usually one; more when TCGplayer sells the same code + rarity in several sets (reprints). */
  products: TcgProduct[];
  method: MatchMethod;
  /** True when the price is borrowed from a close printing (e.g. European code → North American). */
  approx: boolean;
};

export type MatchResult = {
  matches: PrintingMatch[];
  unmatchedPrintings: YgoPrinting[];
  unmatchedProducts: TcgProduct[];
  /** "ygo rarity → tcg rarities" for printings whose code exists but no rarity matched. */
  rarityMisses: Map<string, number>;
};

export const printingKey = (printing: { setCode: string; rarity: string }) => `${printing.setCode}|${printing.rarity}`;

/** Matches YGOPRODeck printings to TCGplayer products on set code + rarity, with overrides. */
export function matchPrintings(
  printings: YgoPrinting[],
  products: TcgProduct[],
  overrides: Overrides = {}
): MatchResult {
  const byCode = new Map<string, TcgProduct[]>();
  const byId = new Map<number, TcgProduct>();
  for (const product of products) {
    const code = normalizeSetCode(product.number);
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code)!.push(product);
    byId.set(product.productId, product);
  }

  const globalAliases = normalizeAliasMap(overrides.rarityAliases ?? {});
  const setAliases = new Map(
    Object.entries(overrides.setRarityAliases ?? {}).map(([prefix, map]) => [
      prefix.toUpperCase(),
      normalizeAliasMap(map),
    ])
  );
  const placeholders = new Set((overrides.placeholderRarities ?? []).map(normalizeRarity));
  const regionFallbacks = overrides.regionFallbacks ?? {};
  const pins = overrides.printings ?? {};

  /**
   * Products at a code with the printing's own rarity; only if there are none, with its
   * aliases (set-only aliases first). So an alias never adds a second, wrong product.
   */
  const findAt = (code: string, setCode: string, rarity: string): { found: TcgProduct[]; viaAlias: boolean } => {
    const candidates = byCode.get(normalizeSetCode(code)) ?? [];
    const own = normalizeRarity(rarity);
    const withRarity = (names: string[]) => candidates.filter((p) => names.includes(normalizeRarity(p.rarity)));
    const exact = withRarity([own]);
    if (exact.length) return { found: exact, viaAlias: false };
    for (const aliases of [setAliases.get(setPrefix(setCode))?.get(own), globalAliases.get(own)]) {
      const found = aliases ? withRarity(aliases) : [];
      if (found.length) return { found, viaAlias: true };
    }
    return { found: [], viaAlias: false };
  };

  const matches: PrintingMatch[] = [];
  const unmatchedPrintings: YgoPrinting[] = [];
  const rarityMisses = new Map<string, number>();
  const used = new Set<number>();
  const seen = new Set<string>();

  for (const printing of printings) {
    const key = printingKey(printing);
    if (seen.has(key)) continue;
    seen.add(key);

    const pin = pins[key];
    if (pin?.none) {
      unmatchedPrintings.push(printing);
      continue;
    }
    if (pin?.productIds?.length) {
      const pinned = pin.productIds.map((id) => byId.get(id)).filter((p): p is TcgProduct => !!p);
      if (pinned.length) {
        pinned.forEach((p) => used.add(p.productId));
        matches.push({ ...pick(printing), products: pinned, method: 'override', approx: !!pin.approx });
        continue;
      }
    }

    const direct = findAt(printing.setCode, printing.setCode, printing.rarity);
    if (direct.found.length) {
      direct.found.forEach((p) => used.add(p.productId));
      matches.push({
        ...pick(printing),
        products: direct.found,
        method: direct.viaAlias ? 'alias' : 'exact',
        approx: false,
      });
      continue;
    }

    const sameCode = byCode.get(normalizeSetCode(printing.setCode)) ?? [];
    const tcgRarities = [...new Set(sameCode.map((p) => normalizeRarity(p.rarity)))];
    if (placeholders.has(normalizeRarity(printing.rarity)) && tcgRarities.length === 1) {
      sameCode.forEach((p) => used.add(p.productId));
      matches.push({ ...pick(printing), products: sameCode, method: 'placeholder', approx: false });
      continue;
    }

    let borrowed: TcgProduct[] = [];
    for (const alternative of regionalAlternatives(printing.setCode, regionFallbacks)) {
      borrowed = findAt(alternative, printing.setCode, printing.rarity).found;
      if (borrowed.length) break;
    }
    if (borrowed.length) {
      matches.push({ ...pick(printing), products: borrowed, method: 'regional', approx: true });
      continue;
    }

    if (sameCode.length) {
      const label = `${printing.rarity} → ${[...new Set(sameCode.map((p) => p.rarity))].sort().join(' / ')}`;
      rarityMisses.set(label, (rarityMisses.get(label) ?? 0) + 1);
    }
    unmatchedPrintings.push(printing);
  }

  const unmatchedProducts = products.filter((product) => !used.has(product.productId));
  return { matches, unmatchedPrintings, unmatchedProducts, rarityMisses };
}

function pick(printing: YgoPrinting) {
  return { setCode: printing.setCode, rarity: printing.rarity };
}

function normalizeAliasMap(map: Record<string, string[] | string>): Map<string, string[]> {
  return new Map(
    Object.entries(map).map(([from, to]) => [
      normalizeRarity(from),
      (Array.isArray(to) ? to : [to]).map(normalizeRarity),
    ])
  );
}
