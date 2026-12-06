import { createHash } from 'node:crypto';

/**
 * The Pokémon card list for the Sift TCG app (pokemon/cards.json), built from the open
 * PokemonTCG/pokemon-tcg-data files (the data behind pokemontcg.io). Pure functions only.
 *
 * The app reads this exact shape in src/games/pokemon/map-cards.ts (PokemonCardFile):
 * keep the two in step, and bump POKEMON_CARD_FILE_FORMAT on both sides for any change
 * an older app can't read.
 */
export const POKEMON_CARD_FILE_FORMAT = 1;

/** A set in pokemon-tcg-data's sets/en.json. */
export type UpstreamSet = {
  id: string;
  name: string;
  series: string;
  printedTotal?: number;
  total?: number;
  ptcgoCode?: string;
  releaseDate?: string;
  legalities?: Record<string, string>;
};

/** A card in pokemon-tcg-data's cards/en/<set id>.json. */
export type UpstreamCard = {
  id: string;
  name: string;
  supertype: string;
  subtypes?: string[];
  hp?: string;
  types?: string[];
  evolvesFrom?: string;
  abilities?: { name: string; text: string; type: string }[];
  attacks?: { name: string; cost?: string[]; damage?: string; text?: string }[];
  weaknesses?: { type: string; value: string }[];
  resistances?: { type: string; value: string }[];
  retreatCost?: string[];
  convertedRetreatCost?: number;
  number: string;
  artist?: string;
  rarity?: string;
  rules?: string[];
  regulationMark?: string;
  legalities?: Record<string, string>;
  nationalPokedexNumbers?: number[];
  images?: { small?: string; large?: string };
};

export type FileCard = {
  i: string;
  s: number;
  n: string;
  c: string;
  m: string;
  r: string;
  k: 'P' | 'T' | 'E';
  st?: string[];
  hp?: number;
  ty?: string[];
  ef?: string;
  ab?: [string, string, string][];
  at?: [string, string[], string, string][];
  wk?: string[];
  rs?: string[];
  rc?: number;
  ru?: string[];
  rm?: string;
  lg?: string;
  bn?: string;
  dx?: number[];
  a?: string;
  im: string;
};

export type PokemonCardFile = {
  format: number;
  version: string;
  builtAt: string;
  /** [id, name, series, code, released (YYYY-MM-DD), printed total] */
  sets: [string, string, string, string, string | null, number | null][];
  cards: FileCard[];
};

const FORMAT_LETTERS: [string, string][] = [
  ['standard', 'S'],
  ['expanded', 'E'],
  ['unlimited', 'U'],
];

/** Formats with the given status as letters: { standard: "Legal", unlimited: "Legal" } → "SU". */
export function formatLetters(legalities: Record<string, string> | undefined, status: string): string {
  return FORMAT_LETTERS.filter(([format]) => legalities?.[format] === status)
    .map(([, letter]) => letter)
    .join('');
}

/** "25" → "025"; numbers with letters ("TG01", "SV1", "25a") stay as printed. */
export function padNumber(number: string): string {
  return /^\d+$/.test(number) ? number.padStart(3, '0') : number;
}

/** "MEGA_ATTACK_RARE" → "Mega Attack Rare"; a missing rarity → "None". */
export function tidyRarity(rarity: string | undefined): string {
  const text = (rarity ?? '').trim();
  if (!text) return 'None';
  if (!/_/.test(text)) return text;
  return text
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * The picture's short id: "p:sv3pt5/25" for images.pokemontcg.io, "s:me6-1" for
 * images.scrydex.com, "u:<address>" for anything else (the app turns it back into an address).
 */
export function imageId(url: string | undefined): string | null {
  if (!url) return null;
  const pokemontcg = /^https:\/\/images\.pokemontcg\.io\/(.+)\.png$/.exec(url);
  if (pokemontcg) return `p:${pokemontcg[1]}`;
  const scrydex = /^https:\/\/images\.scrydex\.com\/pokemon\/([^/]+)\/(small|large)$/.exec(url);
  if (scrydex) return `s:${scrydex[1]}`;
  return url.startsWith('https://') ? `u:${url}` : null;
}

const SUPERTYPES: Record<string, 'P' | 'T' | 'E'> = { 'Pokémon': 'P', Trainer: 'T', Energy: 'E' };
const isoDate = (date: string | undefined) => (date ? date.replace(/\//g, '-').slice(0, 10) : null);
const compact = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
const nonEmpty = <T>(list: T[] | undefined): T[] | undefined => (list && list.length ? list : undefined);

/**
 * Builds the card file. Sets are taken oldest first, so when two sets would share a
 * printing code (Celebrations and its Classic Collection both print "CEL 2"), the
 * original keeps it and the later one gets its set id instead ("CEL25C 2A").
 * `version` is a hash of the content: it changes only when a card does.
 */
export function buildCardFile(
  sets: UpstreamSet[],
  cardsBySet: Map<string, UpstreamCard[]>,
  builtAt: string
): { file: PokemonCardFile; skipped: string[] } {
  const ordered = [...sets].sort(
    (a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999') || a.id.localeCompare(b.id)
  );
  const fileSets: PokemonCardFile['sets'] = [];
  const cards: FileCard[] = [];
  const usedCodes = new Set<string>();
  const skipped: string[] = [];

  for (const set of ordered) {
    const list = cardsBySet.get(set.id);
    if (!list?.length) continue;
    const setIndex = fileSets.length;
    const setCode = set.ptcgoCode?.trim() || set.id.toUpperCase();
    fileSets.push([set.id, set.name, set.series, setCode, isoDate(set.releaseDate), set.printedTotal ?? null]);

    for (const card of list) {
      const image = imageId(card.images?.small);
      if (!card.id || !card.name || !card.number || !image) {
        skipped.push(card.id ?? '(no id)');
        continue;
      }
      const suffix = card.id.startsWith(`${set.id}-`) ? card.id.slice(set.id.length + 1) : card.number;
      const candidates = [
        `${setCode} ${padNumber(card.number)}`,
        `${set.id.toUpperCase()} ${padNumber(card.number)}`,
        `${set.id.toUpperCase()} ${padNumber(suffix.replace(/_/g, ''))}`,
      ];
      const code = candidates.find((candidate) => compact(candidate).length > 0 && !usedCodes.has(compact(candidate)));
      if (!code) {
        skipped.push(card.id);
        continue;
      }
      usedCodes.add(compact(code));

      const hp = card.hp && /^\d+$/.test(card.hp) ? Number(card.hp) : undefined;
      const retreat = card.convertedRetreatCost ?? (card.retreatCost ? card.retreatCost.length : undefined);
      const entry: FileCard = {
        i: card.id,
        s: setIndex,
        n: card.number,
        c: code,
        m: card.name,
        r: tidyRarity(card.rarity),
        k: SUPERTYPES[card.supertype] ?? 'P',
        st: nonEmpty(card.subtypes),
        hp,
        ty: nonEmpty(card.types),
        ef: card.evolvesFrom || undefined,
        ab: nonEmpty(card.abilities?.map((ability): [string, string, string] => [ability.type, ability.name, ability.text ?? ''])),
        at: nonEmpty(
          card.attacks?.map((attack): [string, string[], string, string] => [
            attack.name,
            attack.cost ?? [],
            attack.damage ?? '',
            attack.text ?? '',
          ])
        ),
        wk: nonEmpty(card.weaknesses?.map((weakness) => `${weakness.type} ${weakness.value}`)),
        rs: nonEmpty(card.resistances?.map((resistance) => `${resistance.type} ${resistance.value}`)),
        rc: card.supertype === 'Pokémon' ? retreat : undefined,
        ru: nonEmpty(card.rules),
        rm: card.regulationMark || undefined,
        lg: formatLetters(card.legalities, 'Legal') || undefined,
        bn: formatLetters(card.legalities, 'Banned') || undefined,
        dx: nonEmpty(card.nationalPokedexNumbers),
        a: card.artist || undefined,
        im: image,
      };
      cards.push(entry);
    }
  }

  // JSON.stringify drops the undefined fields, keeping the file small.
  const content = JSON.stringify({ sets: fileSets, cards });
  const version = createHash('sha256').update(content).digest('hex').slice(0, 12);
  return {
    file: { format: POKEMON_CARD_FILE_FORMAT, version, builtAt, sets: fileSets, cards },
    skipped,
  };
}
