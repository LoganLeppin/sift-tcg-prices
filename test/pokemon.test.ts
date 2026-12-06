import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildPriceFile, type TcgPrice } from '../src/build.ts';
import type { TcgProduct } from '../src/match.ts';
import {
  buildCardFile,
  formatLetters,
  imageId,
  padNumber,
  tidyRarity,
  type UpstreamCard,
  type UpstreamSet,
} from '../src/pokemon/cards.ts';
import { finishFromSubType, matchPokemon, nameKey, numberKey } from '../src/pokemon/match.ts';

const set = (id: string, name: string, ptcgoCode: string | undefined, releaseDate: string, printedTotal = 100): UpstreamSet => ({
  id,
  name,
  series: 'Test',
  ptcgoCode,
  releaseDate,
  printedTotal,
});

const card = (setId: string, number: string, name: string, extra: Partial<UpstreamCard> = {}): UpstreamCard => ({
  id: `${setId}-${number}`,
  name,
  supertype: 'Pokémon',
  subtypes: ['Basic'],
  number,
  rarity: 'Common',
  legalities: { unlimited: 'Legal' },
  images: { small: `https://images.pokemontcg.io/${setId}/${number}.png` },
  ...extra,
});

const SETS = [
  set('sv3pt5', '151', 'MEW', '2023/09/22', 165),
  set('base1', 'Base', 'BS', '1999/01/09', 102),
  set('cel25', 'Celebrations', 'CEL', '2021/10/08', 25),
  set('cel25c', 'Celebrations: Classic Collection', 'CEL', '2021/10/08', 25),
  set('svp', 'Scarlet & Violet Black Star Promos', 'PR-SV', '2023/01/01', 102),
  set('swsh9tg', 'Brilliant Stars Trainer Gallery', 'BRS', '2022/02/25', 30),
  set('mcd19', "McDonald's Collection 2019", undefined, '2019/10/15', 12),
];

const CARDS = new Map<string, UpstreamCard[]>([
  [
    'sv3pt5',
    [
      card('sv3pt5', '25', 'Pikachu', {
        hp: '60',
        types: ['Lightning'],
        attacks: [{ name: 'Pika Punch', cost: ['Lightning', 'Colorless'], damage: '30', text: '' }],
        weaknesses: [{ type: 'Fighting', value: '×2' }],
        retreatCost: ['Colorless'],
        convertedRetreatCost: 1,
        regulationMark: 'G',
        legalities: { unlimited: 'Legal', standard: 'Legal', expanded: 'Legal' },
      }),
      card('sv3pt5', '26', 'Raichu'),
      card('sv3pt5', '29', 'Nidoran ♀'),
      card('sv3pt5', '200', 'Missing Card'),
    ],
  ],
  ['base1', [card('base1', '4', 'Charizard', { rarity: 'Rare Holo' }), card('base1', '58', 'Pikachu')]],
  ['cel25', [card('cel25', '4', 'Mew')]],
  ['cel25c', [{ ...card('cel25c', '4', 'Charizard', { rarity: 'Classic Collection' }), id: 'cel25c-4_A' }]],
  [
    'svp',
    [
      card('svp', '1', 'Sprigatito', {
        supertype: 'Pokémon',
        images: { small: 'https://images.scrydex.com/pokemon/svp-1/small' },
        legalities: { unlimited: 'Legal', expanded: 'Banned' },
      }),
    ],
  ],
  ['swsh9tg', [card('swsh9tg', 'TG01', 'Flareon', { rarity: 'Trainer Gallery Rare Holo' })]],
  ['mcd19', [card('mcd19', '1', 'Rowlet', { rarity: undefined, images: {} }), card('mcd19', '2', 'Litten', { rarity: 'MEGA_ATTACK_RARE' })]],
]);

test('small helpers: padding, rarity names, picture ids, format letters', () => {
  assert.equal(padNumber('25'), '025');
  assert.equal(padNumber('TG01'), 'TG01');
  assert.equal(padNumber('1000'), '1000');
  assert.equal(tidyRarity('MEGA_ATTACK_RARE'), 'Mega Attack Rare');
  assert.equal(tidyRarity(undefined), 'None');
  assert.equal(tidyRarity('Rare Holo'), 'Rare Holo');
  assert.equal(imageId('https://images.pokemontcg.io/sv3pt5/25.png'), 'p:sv3pt5/25');
  assert.equal(imageId('https://images.scrydex.com/pokemon/me6-1/small'), 's:me6-1');
  assert.equal(imageId('https://example.com/x.jpg'), 'u:https://example.com/x.jpg');
  assert.equal(imageId('http://example.com/x.jpg'), null);
  assert.equal(formatLetters({ standard: 'Legal', expanded: 'Legal', unlimited: 'Legal' }, 'Legal'), 'SEU');
  assert.equal(formatLetters({ unlimited: 'Legal', expanded: 'Banned' }, 'Banned'), 'E');
});

test('the card file: one entry per card, unique codes, short keys', () => {
  const { file, skipped } = buildCardFile(SETS, CARDS, '2026-12-06T00:00:00Z');
  assert.deepEqual(skipped, ['mcd19-1'], 'a card without a picture is left out');
  assert.equal(file.format, 1);
  assert.equal(file.sets[0][0], 'base1', 'sets oldest first');
  assert.deepEqual(file.sets.find((entry) => entry[0] === 'sv3pt5'), ['sv3pt5', '151', 'Test', 'MEW', '2023-09-22', 165]);

  const byId = new Map(file.cards.map((entry) => [entry.i, entry]));
  const pikachu = byId.get('sv3pt5-25')!;
  assert.equal(pikachu.c, 'MEW 025');
  assert.equal(pikachu.k, 'P');
  assert.equal(pikachu.hp, 60);
  assert.deepEqual(pikachu.at, [['Pika Punch', ['Lightning', 'Colorless'], '30', '']]);
  assert.deepEqual(pikachu.wk, ['Fighting ×2']);
  assert.equal(pikachu.rc, 1);
  assert.equal(pikachu.lg, 'SEU');
  assert.equal(pikachu.rm, 'G');
  assert.equal(pikachu.im, 'p:sv3pt5/25');

  assert.equal(byId.get('cel25-4')!.c, 'CEL 004', 'the original set keeps the code');
  assert.equal(byId.get('cel25c-4_A')!.c, 'CEL25C 004', 'the Classic Collection gets its set id instead');
  assert.equal(byId.get('svp-1')!.c, 'PR-SV 001');
  assert.equal(byId.get('svp-1')!.im, 's:svp-1');
  assert.equal(byId.get('svp-1')!.bn, 'E');
  assert.equal(byId.get('swsh9tg-TG01')!.c, 'BRS TG01');
  assert.equal(byId.get('mcd19-2')!.c, 'MCD19 002', 'sets without a code use their id');
  assert.equal(byId.get('mcd19-2')!.r, 'Mega Attack Rare');
  assert.equal(new Set(file.cards.map((entry) => entry.c.replace(/[^A-Z0-9]/gi, ''))).size, file.cards.length);
  assert.ok(!JSON.stringify(file).includes('null,"cards"') && !JSON.stringify(byId.get('base1-58')).includes('"hp"'), 'empty fields are left out');

  // The version changes with the content, not with the build time.
  const again = buildCardFile(SETS, CARDS, '2026-12-07T00:00:00Z').file;
  assert.equal(again.version, file.version);
  const changed = new Map(CARDS);
  changed.set('base1', [card('base1', '4', 'Charizard', { rarity: 'Rare Holo', hp: '120' })]);
  assert.notEqual(buildCardFile(SETS, changed, '2026-12-06T00:00:00Z').file.version, file.version);
});

test('card numbers and names are compared the way TCGplayer writes them', () => {
  assert.equal(numberKey('025/165'), '25');
  assert.equal(numberKey('25'), '25');
  assert.equal(numberKey('TG01/TG30'), 'TG1');
  assert.equal(numberKey('SV001/SV122'), 'SV1');
  assert.equal(numberKey('SWSH001'), 'SWSH1');
  assert.equal(numberKey('100'), '100');
  assert.equal(nameKey('Pikachu ex - 057/191'), 'pikachuex');
  assert.equal(nameKey("Professor's Research (Professor Oak)"), 'professorsresearch');
  assert.equal(nameKey('Flabébé'), 'flabebe');
  assert.equal(nameKey('Pikachu - SVP001'), 'pikachu');
  assert.equal(nameKey('Pikachu - 025/165 (Cosmos Holo)'), 'pikachu');
  assert.equal(nameKey('Basic Lightning Energy'), nameKey('Lightning Energy'));
  assert.equal(nameKey('Basic Energy Retrieval'), 'basicenergyretrieval', 'only Basic ... Energy loses "Basic"');
  assert.deepEqual(
    ['Normal', 'Holofoil', 'Reverse Holofoil', '1st Edition Holofoil', '1st Edition', 'Unlimited Holofoil', 'Unlimited'].map(finishFromSubType),
    ['normal', 'holofoil', 'reverse-holofoil', '1st-edition-holofoil', '1st-edition', 'unlimited-holofoil', 'unlimited']
  );
});

let nextId = 1;
const product = (groupId: number, number: string, name: string, rarity = 'Common'): TcgProduct => ({
  productId: nextId++,
  groupId,
  number,
  rarity,
  name,
});

test('cards are matched to TCGplayer singles through the sets they share', () => {
  const { file } = buildCardFile(SETS, CARDS, '2026-12-06T00:00:00Z');
  const groups = new Map([
    [1, 'SV: Scarlet & Violet 151'],
    [2, 'Base Set'],
    [3, 'Base Set (Shadowless)'],
    [4, 'Celebrations: Classic Collection'],
    [5, 'SV: Scarlet & Violet Promo Cards'],
    [6, 'SWSH09: Brilliant Stars Trainer Gallery'],
    [7, 'Celebrations'],
  ]);
  const pikachu = product(1, '025/165', 'Pikachu - 025/165');
  const masterBall = product(1, '025/165', 'Pikachu (Master Ball Pattern)');
  const raichu = product(1, '026/165', 'Raichu - 026/165', 'Uncommon');
  const nidoran = product(1, '029/165', 'Nidoran F - 029/165');
  const charizard = product(2, '4/102', 'Charizard', 'Holo Rare');
  const shadowless = product(3, '4/102', 'Charizard', 'Holo Rare');
  const basePikachu = product(2, '58/102', 'Pikachu');
  const shadowlessPikachu = product(3, '58/102', 'Pikachu');
  const classic = product(4, '4/102', 'Charizard', 'Classic Collection');
  const mew = product(7, '4/25', 'Mew', 'Holo Rare');
  const sprigatito = product(5, 'SVP001', 'Sprigatito - SVP001', 'Promo');
  const flareon = product(6, 'TG01/TG30', 'Flareon', 'Holo Rare');
  const stray = product(1, '999/165', 'Something Else');
  const products = [pikachu, masterBall, raichu, nidoran, charizard, shadowless, basePikachu, shadowlessPikachu, classic, mew, sprigatito, flareon, stray];

  const result = matchPokemon(file, products, groups);
  const matched = new Map(result.matches.map((match) => [match.cardId, match]));
  assert.deepEqual(matched.get('sv3pt5-25')!.products, [pikachu], 'the plain product, not the Master Ball pattern');
  assert.equal(matched.get('sv3pt5-25')!.setCode, 'MEW 025');
  assert.equal(matched.get('sv3pt5-25')!.rarity, 'Common', "the card list's rarity, as the app keys printings");
  assert.deepEqual(matched.get('sv3pt5-29')!.products, [nidoran]);
  assert.equal(matched.get('sv3pt5-29')!.method, 'number', 'Nidoran ♀ / Nidoran F: same number, same first word');
  assert.deepEqual(matched.get('base1-4')!.products, [charizard], 'Base Set, not Shadowless (closer name)');
  assert.deepEqual(matched.get('cel25c-4_A')!.products, [classic], 'the Classic Collection set, not Base Set');
  assert.deepEqual(matched.get('cel25-4')!.products, [mew]);
  assert.deepEqual(matched.get('svp-1')!.products, [sprigatito], 'promo numbers with letters on TCGplayer');
  assert.deepEqual(matched.get('swsh9tg-TG01')!.products, [flareon]);
  assert.deepEqual(result.unmatchedCards.map((entry) => entry.i).sort(), ['mcd19-2', 'sv3pt5-200'], 'cards TCGplayer does not sell are reported');
  assert.ok(result.unmatchedProducts.includes(stray));
  assert.deepEqual(result.pairings.find((pairing) => pairing.setId === 'base1')!.groups.map((group) => group.groupId), [2]);

  // One shared card does not pair a set: no price is better than a wrong one.
  const lonely = matchPokemon(
    { ...file, cards: [...file.cards, ...['26', '27', '28', '29'].map((n) => ({ ...file.cards.find((entry) => entry.i === 'mcd19-2')!, i: `mcd19-${n}`, n, c: `MCD19 0${n}`, m: `Card ${n}` }))] },
    [...products, product(1, '02/165', 'Litten')],
    groups
  );
  assert.ok(!lonely.matches.some((match) => match.cardId === 'mcd19-2'));
  assert.deepEqual(lonely.pairings.find((pairing) => pairing.setId === 'mcd19')!.groups, []);

  // The price file uses the finishes as editions.
  const prices = new Map<number, TcgPrice[]>([
    [
      pikachu.productId,
      [
        { productId: pikachu.productId, subTypeName: 'Normal', marketPrice: 0.25, lowPrice: 0.1, midPrice: 0.3, highPrice: 2 },
        { productId: pikachu.productId, subTypeName: 'Reverse Holofoil', marketPrice: 1.5, lowPrice: 1, midPrice: 2, highPrice: 5 },
      ],
    ],
  ]);
  const { file: priceFile } = buildPriceFile(result.matches, prices, groups, 'T', 'B', finishFromSubType);
  assert.deepEqual(priceFile.printings, [
    ['MEW 025', 'Common', [[pikachu.productId, 1, 0, [['normal', 0.25, 0.1, 0.3, 2], ['reverse-holofoil', 1.5, 1, 2, 5]]]]],
  ]);
  assert.deepEqual(priceFile.groups, { '1': 'SV: Scarlet & Violet 151' });
});
