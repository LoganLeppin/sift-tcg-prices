import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  editionFromSubType,
  normalizeRarity,
  normalizeSetCode,
  regionalAlternatives,
  setPrefix,
  splitSetCode,
} from '../src/normalize.ts';

test('set codes ignore case, spaces and dashes', () => {
  assert.equal(normalizeSetCode('LOB-EN001'), 'LOBEN001');
  assert.equal(normalizeSetCode(' lob-en001 '), 'LOBEN001');
  assert.equal(normalizeSetCode('LOB EN001'), 'LOBEN001');
  assert.equal(normalizeSetCode('ra05-en002'), 'RA05EN002');
  // Old codes stay different from new ones (they are different printings).
  assert.notEqual(normalizeSetCode('LOB-001'), normalizeSetCode('LOB-EN001'));
  assert.notEqual(normalizeSetCode('LOB-E001'), normalizeSetCode('LOB-EN001'));
});

test('rarities ignore case, spacing, dashes and apostrophes', () => {
  assert.equal(normalizeRarity('Quarter Century Secret Rare'), 'quartercenturysecretrare');
  assert.equal(normalizeRarity('quarter-century  secret rare '), 'quartercenturysecretrare');
  assert.equal(normalizeRarity("Collector's Rare"), normalizeRarity('Collectors Rare'));
  assert.equal(normalizeRarity('Collector’s Rare'), normalizeRarity("Collector's Rare"));
  // YGOPRODeck's "PLatinum" typo.
  assert.equal(normalizeRarity('PLatinum Secret Rare'), normalizeRarity('Platinum Secret Rare'));
  assert.notEqual(normalizeRarity('Secret Rare'), normalizeRarity('Ultra Rare'));
});

test('set codes split into prefix, region and number', () => {
  assert.deepEqual(splitSetCode('LOB-E001'), { prefix: 'LOB', region: 'E', number: '001' });
  assert.deepEqual(splitSetCode('LOB-EN001'), { prefix: 'LOB', region: 'EN', number: '001' });
  assert.deepEqual(splitSetCode('LOB-005'), { prefix: 'LOB', region: '', number: '005' });
  assert.deepEqual(splitSetCode('RA05-EN002'), { prefix: 'RA05', region: 'EN', number: '002' });
  assert.equal(splitSetCode('weird code'), null);
  assert.equal(setPrefix('ra05-en002'), 'RA05');
});

test('regional codes fall back to other regions in order', () => {
  const fallbacks = { E: ['EN', ''], A: ['EN', ''] };
  assert.deepEqual(regionalAlternatives('LOB-E001', fallbacks), ['LOB-EN001', 'LOB-001']);
  assert.deepEqual(regionalAlternatives('SDY-A022', fallbacks), ['SDY-EN022', 'SDY-022']);
  assert.deepEqual(regionalAlternatives('LOB-EN001', fallbacks), []);
  assert.deepEqual(regionalAlternatives('not a code', fallbacks), []);
});

test('TCGplayer sub-types become app editions', () => {
  assert.equal(editionFromSubType('1st Edition'), '1st');
  assert.equal(editionFromSubType('Unlimited'), 'unlimited');
  assert.equal(editionFromSubType('Limited'), 'limited');
  assert.equal(editionFromSubType('Limited Edition'), 'limited');
  assert.equal(editionFromSubType('Normal'), 'normal');
});
