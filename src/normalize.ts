/**
 * Turning YGOPRODeck and TCGplayer spellings into the same comparable form.
 * Pure functions only, so they're easy to test.
 */

/** "lob-en001", "LOB EN001" → "LOBEN001". */
export function normalizeSetCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** "Quarter Century Secret Rare", "quarter-century secret rare " → "quartercenturysecretrare". */
export function normalizeRarity(rarity: string): string {
  return rarity
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/** The part of a set code before the dash: "RA05-EN002" → "RA05". */
export function setPrefix(code: string): string {
  return code.toUpperCase().split('-')[0].trim();
}

/**
 * A set code split into prefix, region letters and card number:
 * "LOB-E001" → { prefix: "LOB", region: "E", number: "001" }; "LOB-005" → region "".
 * Null when the code doesn't follow that shape (some promos).
 */
export function splitSetCode(code: string): { prefix: string; region: string; number: string } | null {
  const match = /^([A-Z0-9]+)-([A-Z]*)(\d+[A-Z]?)$/.exec(code.toUpperCase().trim());
  if (!match) return null;
  return { prefix: match[1], region: match[2], number: match[3] };
}

/**
 * Other codes to try when a regional code (e.g. European "LOB-E001") has no
 * TCGplayer listing: the same card number with the fallback regions, in order.
 * `regionFallbacks` comes from overrides.json, e.g. { "E": ["EN", ""] }.
 */
export function regionalAlternatives(code: string, regionFallbacks: Record<string, string[]>): string[] {
  const parts = splitSetCode(code);
  if (!parts) return [];
  const fallbacks = regionFallbacks[parts.region] ?? [];
  return fallbacks.map((region) => `${parts.prefix}-${region}${parts.number}`);
}

/** TCGplayer price sub-type → the app's edition id ("1st", "unlimited", "limited"). */
export function editionFromSubType(subTypeName: string): string {
  const name = subTypeName.trim().toLowerCase();
  if (name === '1st edition') return '1st';
  if (name === 'unlimited') return 'unlimited';
  if (name === 'limited' || name === 'limited edition') return 'limited';
  return name.replace(/[^a-z0-9]+/g, '-');
}
