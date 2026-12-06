import type { PrintingMatch, TcgProduct } from '../match.ts';
import type { FileCard, PokemonCardFile } from './cards.ts';

/**
 * Matching Pokémon cards (pokemon/cards.json) to TCGplayer singles (tcgcsv category 3).
 * Pure functions only.
 *
 * 1. Each set of the card list is paired with the TCGplayer sets ("groups") that share
 *    the most cards with it: same card number and same name. Names alone would not do
 *    (TCGplayer calls 151 "SV: Scarlet & Violet 151"), and set codes differ too.
 * 2. Each card is then found in those groups by number and name ("Pikachu - 025/165" is
 *    Pikachu, number 25), else by number alone when only one card has that number.
 *
 * Products that only differ by a pattern or stamp in brackets ("Pikachu (Master Ball
 * Pattern)") are used only when there is no plain product; several products for one
 * card become its versions.
 */

/** "025/165" → "25"; "TG01/TG30" → "TG1"; "SV001" → "SV1"; "SWSH001" → "SWSH1". */
export function numberKey(number: string): string {
  return number
    .toUpperCase()
    .split('/')[0]
    .replace(/[^A-Z0-9]/g, '')
    .replace(/(^|[A-Z])0+(?=\d)/g, '$1');
}

/** The number without its letters, for promos TCGplayer writes as "SVP001" and the card list as "1". */
function digitsKey(number: string): string | null {
  const key = numberKey(number);
  const match = /^[A-Z]+(\d+)$/.exec(key);
  return match ? match[1] : null;
}

const stripAccents = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * "Pikachu ex - 057/191" → "pikachuex"; "Professor's Research (Professor Oak)" →
 * "professorsresearch"; "Flabébé" → "flabebe"; "Basic Lightning Energy" → "lightningenergy".
 */
export function nameKey(name: string): string {
  return stripAccents(name)
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .trim()
    .replace(/\s+-\s+[a-z]*\d+[a-z]?(\/[a-z]*\d+)?$/, '')
    .replace(/^basic\s+(?=\S+\s+energy$)/, '')
    .replace(/[^a-z0-9]/g, '');
}

/** True when the product name has a bracketed variant ("(Master Ball Pattern)", "(Staff)"). */
const isVariant = (name: string) => /\(|\[/.test(name.replace(/\s+-\s+\S+\s*$/, ''));

/** Words of a set name for comparing (TCGplayer prefixes like "SV02:" or "SM -" dropped). */
function nameWords(name: string): Set<string> {
  const plain = stripAccents(name)
    .toLowerCase()
    .replace(/^[a-z]{2,4}\d*[a-z]?\s*[:\-]\s*/, '');
  return new Set(plain.split(/[^a-z0-9]+/).filter((word) => word && !['set', 'the', 'and', 'cards', 'card'].includes(word)));
}

function nameSimilarity(a: string, b: string): number {
  const one = nameWords(a);
  const two = nameWords(b);
  const shared = [...one].filter((word) => two.has(word)).length;
  return shared / Math.max(1, new Set([...one, ...two]).size);
}

export type SetPairing = {
  setId: string;
  setName: string;
  /** TCGplayer groups, best first, with how many cards each shares with the set. */
  groups: { groupId: number; shared: number }[];
};

export type PokemonMatch = PrintingMatch & { cardId: string };

export type PokemonMatchResult = {
  matches: PokemonMatch[];
  unmatchedCards: FileCard[];
  unmatchedProducts: TcgProduct[];
  pairings: SetPairing[];
};

export function matchPokemon(
  file: PokemonCardFile,
  products: TcgProduct[],
  groupNames: Map<number, string>
): PokemonMatchResult {
  // Products by group, then by number key (and by digits, for promos).
  const byGroup = new Map<number, { byNumber: Map<string, TcgProduct[]>; byDigits: Map<string, TcgProduct[]> }>();
  const byCardKey = new Map<string, Set<number>>();
  const add = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const product of products) {
    let group = byGroup.get(product.groupId);
    if (!group) {
      group = { byNumber: new Map(), byDigits: new Map() };
      byGroup.set(product.groupId, group);
    }
    const number = numberKey(product.number);
    add(group.byNumber, number, product);
    const digits = digitsKey(product.number);
    if (digits) add(group.byDigits, digits, product);
    for (const key of [number, digits]) {
      if (!key) continue;
      const cardKey = `${key}|${nameKey(product.name)}`;
      if (!byCardKey.has(cardKey)) byCardKey.set(cardKey, new Set());
      byCardKey.get(cardKey)!.add(product.groupId);
    }
  }

  const cardsBySet = new Map<number, FileCard[]>();
  for (const card of file.cards) add(cardsBySet, card.s, card);

  const matches: PokemonMatch[] = [];
  const unmatchedCards: FileCard[] = [];
  const used = new Set<number>();
  const pairings: SetPairing[] = [];

  for (const [setIndex, cards] of cardsBySet) {
    const [setId, setName] = file.sets[setIndex];
    const shared = new Map<number, number>();
    for (const card of cards) {
      for (const groupId of byCardKey.get(`${numberKey(card.n)}|${nameKey(card.m)}`) ?? []) {
        shared.set(groupId, (shared.get(groupId) ?? 0) + 1);
      }
    }
    const ranked = [...shared.entries()]
      .map(([groupId, count]) => ({ groupId, shared: count, similarity: nameSimilarity(setName, groupNames.get(groupId) ?? '') }))
      .sort((a, b) => b.shared - a.shared || b.similarity - a.similarity || a.groupId - b.groupId);
    // A real pairing shares most of the set. One shared Pikachu 25 does not make a
    // McDonald's set the same as 151: such a set stays unpaired (no price beats a wrong one).
    const needed = cards.length <= 3 ? cards.length : Math.max(2, Math.ceil(cards.length * 0.3));
    const best = ranked[0]?.shared ?? 0;
    // More groups (a set TCGplayer splits in two) only fill in cards the best one lacks.
    const groups = best < needed
      ? []
      : ranked
          .filter((group, index) => index === 0 || group.shared >= Math.max(needed, 5, Math.ceil(best * 0.1)))
          .map(({ groupId, shared: count }) => ({ groupId, shared: count }));
    pairings.push({ setId, setName, groups });

    for (const card of cards) {
      const found = findCard(card, groups.map((group) => byGroup.get(group.groupId)!));
      if (!found) {
        unmatchedCards.push(card);
        continue;
      }
      found.products.forEach((product) => used.add(product.productId));
      matches.push({ cardId: card.i, setCode: card.c, rarity: card.r, products: found.products, method: found.method, approx: false });
    }
  }

  const unmatchedProducts = products.filter((product) => !used.has(product.productId));
  return { matches, unmatchedCards, unmatchedProducts, pairings };
}

type GroupIndex = { byNumber: Map<string, TcgProduct[]>; byDigits: Map<string, TcgProduct[]> };

function findCard(card: FileCard, groups: GroupIndex[]): { products: TcgProduct[]; method: PrintingMatch['method'] } | null {
  const number = numberKey(card.n);
  const name = nameKey(card.m);
  const plainFirst = (list: TcgProduct[]) => {
    const plain = list.filter((product) => !isVariant(product.name));
    return plain.length ? plain : list;
  };
  const atNumber = (group: GroupIndex) => [
    ...(group.byNumber.get(number) ?? []),
    // "SVP001" on TCGplayer, "1" in the card list.
    ...(/^\d+$/.test(number) ? (group.byDigits.get(number) ?? []) : []),
  ];

  for (const group of groups) {
    const named = atNumber(group).filter((product) => nameKey(product.name) === name);
    if (named.length) return { products: plainFirst(named), method: 'exact' };
  }
  // Same number, a differently spelled name ("Nidoran ♀" / "Nidoran F"): only when the
  // best group has one card at that number and the first word agrees.
  const best = groups[0];
  if (!best) return null;
  const sameNumber = plainFirst(atNumber(best));
  const firstWord = (text: string) => stripAccents(text).toLowerCase().split(/[^a-z0-9]+/).find(Boolean) ?? '';
  if (sameNumber.length === 1 && firstWord(sameNumber[0].name) === firstWord(card.m)) {
    return { products: sameNumber, method: 'number' };
  }
  return null;
}

/** TCGplayer price sub-type → the app's Pokémon finish id (src/collection/options.ts POKEMON_EDITIONS). */
export function finishFromSubType(subTypeName: string): string {
  const name = subTypeName.trim().toLowerCase();
  const holo = /holo|foil/.test(name);
  if (/1st edition/.test(name)) return holo ? '1st-edition-holofoil' : '1st-edition';
  if (/reverse/.test(name)) return 'reverse-holofoil';
  if (/unlimited/.test(name)) return holo ? 'unlimited-holofoil' : 'unlimited';
  if (holo) return 'holofoil';
  if (name === 'normal') return 'normal';
  return name.replace(/[^a-z0-9]+/g, '-');
}
