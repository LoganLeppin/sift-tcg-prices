import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { buildPriceFile, matchStats, type TcgPrice } from '../src/build.ts';
import { matchPrintings, type Overrides, type TcgProduct, type YgoPrinting } from '../src/match.ts';

const realOverrides = JSON.parse(readFileSync(new URL('../overrides.json', import.meta.url), 'utf8')) as Overrides;

const ygo = (setCode: string, rarity: string, cardName = 'Card', setName = 'Set'): YgoPrinting => ({
  setCode,
  rarity,
  cardName,
  setName,
});
let nextId = 1;
const tcg = (number: string, rarity: string, groupId = 1, name = 'Card'): TcgProduct => ({
  productId: nextId++,
  groupId,
  number,
  rarity,
  name,
});

test('exact matches on set code + rarity, ignoring spelling noise', () => {
  const dm = tcg('LOB-005', 'Ultra Rare');
  const pwr = tcg('RA05-EN080', 'Platinum Secret Rare');
  const result = matchPrintings([ygo('LOB-005', 'Ultra Rare'), ygo('ra05-en080', 'PLatinum Secret Rare')], [dm, pwr]);
  assert.equal(result.matches.length, 2);
  assert.deepEqual(result.matches.map((m) => m.method), ['exact', 'exact']);
  assert.deepEqual(result.matches[1].products, [pwr]);
  assert.equal(result.unmatchedProducts.length, 0);
});

test('a different rarity does not match, and is reported', () => {
  const result = matchPrintings([ygo('LOB-001', 'Secret Rare')], [tcg('LOB-001', 'Ultra Rare')]);
  assert.equal(result.matches.length, 0);
  assert.equal(result.unmatchedPrintings.length, 1);
  assert.equal(result.unmatchedProducts.length, 1);
  assert.deepEqual([...result.rarityMisses.entries()], [['Secret Rare → Ultra Rare', 1]]);
});

test('global rarity aliases from overrides.json (short prints are Commons on TCGplayer)', () => {
  const product = tcg('LOB-041', 'Common');
  const result = matchPrintings(
    [ygo('LOB-041', 'Short Print'), ygo('LOB-092', 'Super Short Print')],
    [product, tcg('LOB-092', 'Common')],
    realOverrides
  );
  assert.deepEqual(result.matches.map((m) => m.method), ['alias', 'alias']);
  assert.deepEqual(result.matches[0].products, [product]);
});

test('Rarity Collection: YGOPRODeck Collector\'s / Ultimate Rare are TCGplayer\'s Prismatic ones', () => {
  const pcr = tcg('RA05-EN002', "Prismatic Collector's Rare");
  const pur = tcg('RA05-EN002', 'Prismatic Ultimate Rare');
  const result = matchPrintings(
    [ygo('RA05-EN002', "Collector's Rare"), ygo('RA05-EN002', 'Ultimate Rare')],
    [pcr, pur, tcg('RA05-EN002', 'Platinum Secret Rare')],
    realOverrides
  );
  assert.deepEqual(result.matches.map((m) => m.products), [[pcr], [pur]]);
  assert.deepEqual(result.matches.map((m) => m.method), ['alias', 'alias']);
});

test("a printing's own rarity wins over aliases (no second, wrong product)", () => {
  const cr = tcg('RA03-EN010', "Collector's Rare");
  const result = matchPrintings(
    [ygo('RA03-EN010', "Collector's Rare")],
    [cr, tcg('RA03-EN010', "Prismatic Collector's Rare")],
    realOverrides
  );
  assert.deepEqual(result.matches[0].products, [cr]);
  assert.equal(result.matches[0].method, 'exact');
});

test('set-only rarity aliases apply to that set only, before global ones', () => {
  const overrides: Overrides = {
    setRarityAliases: { ABC: { Rare: ['Mosaic Rare'] } },
    rarityAliases: { Rare: ['Gold Rare'] },
  };
  const mosaic = tcg('ABC-EN001', 'Mosaic Rare');
  const gold = tcg('XYZ-EN001', 'Gold Rare');
  const result = matchPrintings(
    [ygo('ABC-EN001', 'Rare'), ygo('XYZ-EN001', 'Rare'), ygo('XYZ-EN002', 'Rare')],
    [mosaic, tcg('ABC-EN001', 'Gold Rare'), gold, tcg('XYZ-EN002', 'Mosaic Rare')],
    overrides
  );
  assert.deepEqual(result.matches.map((m) => m.products), [[mosaic], [gold]]);
  assert.equal(result.unmatchedPrintings[0].setCode, 'XYZ-EN002');
});

test('Duel Terminal, Starfoil and Pharaoh rarity spellings', () => {
  const products = [
    tcg('HAC1-EN077', 'Duel Terminal Technology Common'),
    tcg('HAC1-EN001', 'Duel Terminal Technology Ultra Rare'),
    tcg('SP13-EN001', 'Starfoil Rare'),
    tcg('LCYW-EN001', 'Ultra Pharaoh’s Rare'),
  ];
  const result = matchPrintings(
    [
      ygo('HAC1-EN077', 'Duel Terminal Normal Parallel Rare'),
      ygo('HAC1-EN001', 'Duel Terminal Ultra Parallel Rare'),
      ygo('SP13-EN001', 'Starfoil'),
      ygo('LCYW-EN001', "Ultra Rare (Pharaoh's Rare)"),
    ],
    products,
    realOverrides
  );
  assert.deepEqual(result.matches.map((m) => m.products[0]), products);
});

test('Portuguese OTS codes borrow the English price (approximate)', () => {
  const en = tcg('OP19-EN004', 'Super Rare');
  const result = matchPrintings([ygo('OP19-PT004', 'Super Rare')], [en], realOverrides);
  assert.deepEqual(result.matches[0].products, [en]);
  assert.equal(result.matches[0].approx, true);
});

test('placeholder rarity "New" matches only when the code has a single TCGplayer rarity', () => {
  const single = tcg('BLGG-EN012', 'Ultra Rare');
  const result = matchPrintings(
    [ygo('BLGG-EN012', 'New'), ygo('BLGG-EN013', 'New')],
    [single, tcg('BLGG-EN013', 'Ultra Rare'), tcg('BLGG-EN013', 'Starlight Rare')],
    realOverrides
  );
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].method, 'placeholder');
  assert.deepEqual(result.matches[0].products, [single]);
  assert.equal(result.unmatchedPrintings[0].setCode, 'BLGG-EN013');
});

test('European codes borrow the North American price and are marked approximate', () => {
  const en = tcg('LOB-EN001', 'Ultra Rare');
  const na = tcg('LOB-002', 'Rare');
  const result = matchPrintings(
    [ygo('LOB-E001', 'Ultra Rare'), ygo('LOB-E002', 'Rare'), ygo('LOB-E003', 'Rare')],
    [en, na],
    realOverrides
  );
  assert.equal(result.matches.length, 2);
  assert.deepEqual(result.matches[0], { setCode: 'LOB-E001', rarity: 'Ultra Rare', products: [en], method: 'regional', approx: true });
  assert.deepEqual(result.matches[1].products, [na]); // second fallback: no region
  assert.equal(result.unmatchedPrintings[0].setCode, 'LOB-E003');
  // Borrowed products still count as unmatched TCGplayer products (they have no own printing here).
  assert.equal(result.unmatchedProducts.length, 2);
});

test('the same code + rarity in two TCGplayer sets becomes two versions', () => {
  const worldwide = tcg('LOB-EN001', 'Ultra Rare', 22881);
  const anniversary = tcg('LOB-EN001', 'Ultra Rare', 23050);
  const result = matchPrintings([ygo('LOB-EN001', 'Ultra Rare')], [worldwide, anniversary]);
  assert.deepEqual(result.matches[0].products, [worldwide, anniversary]);
  assert.equal(matchStats(result).withVersions, 1);
});

test('manual overrides pin products or block a match', () => {
  const pinned = tcg('ODD-PROMO', 'Ultra Rare');
  const wrong = tcg('XYZ-EN001', 'Super Rare');
  const overrides: Overrides = {
    printings: {
      'PROMO1|Ultra Rare': { productIds: [pinned.productId] },
      'XYZ-EN001|Super Rare': { none: true },
    },
  };
  const result = matchPrintings([ygo('PROMO1', 'Ultra Rare'), ygo('XYZ-EN001', 'Super Rare')], [pinned, wrong], overrides);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].method, 'override');
  assert.deepEqual(result.matches[0].products, [pinned]);
  assert.equal(result.unmatchedPrintings[0].setCode, 'XYZ-EN001');
});

test('duplicate YGOPRODeck printings (same code + rarity on two set names) match once', () => {
  const result = matchPrintings(
    [ygo('LOB-EN001', 'Ultra Rare', 'Blue-Eyes', 'LOB'), ygo('LOB-EN001', 'Ultra Rare', 'Blue-Eyes', 'LOB 25th')],
    [tcg('LOB-EN001', 'Ultra Rare')]
  );
  assert.equal(result.matches.length, 1);
  assert.equal(matchStats(result).printings, 1);
});

test('price file: editions, rounding, approx flag, and versions without prices dropped', () => {
  const a = tcg('LOB-EN001', 'Ultra Rare', 22881);
  const b = tcg('LOB-EN001', 'Ultra Rare', 23050);
  const result = matchPrintings([ygo('LOB-EN001', 'Ultra Rare'), ygo('LOB-E001', 'Ultra Rare')], [a, b], realOverrides);
  const row = (productId: number, subTypeName: string, marketPrice: number | null): TcgPrice => ({
    productId,
    subTypeName,
    marketPrice,
    lowPrice: 1,
    midPrice: 2.005,
    highPrice: null,
  });
  const prices = new Map([[a.productId, [row(a.productId, 'Unlimited', 37.531), row(a.productId, '1st Edition', null)]]]);
  const { file, matchedWithoutPrice } = buildPriceFile(
    result.matches,
    prices,
    new Map([[22881, 'Worldwide'], [23050, '25th']]),
    'T',
    'B'
  );
  assert.equal(matchedWithoutPrice, 0);
  assert.deepEqual(file.groups, { '22881': 'Worldwide' });
  assert.deepEqual(file.printings[0], [
    'LOB-EN001',
    'Ultra Rare',
    [[a.productId, 22881, 0, [['unlimited', 37.53, 1, 2.01, null], ['1st', null, 1, 2.01, null]]]],
  ]);
  assert.equal(file.printings[1][2][0][2], 1); // European code: approximate
});
