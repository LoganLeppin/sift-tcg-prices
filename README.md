# Sift TCG prices

A daily snapshot of TCGplayer Yu-Gi-Oh! prices, matched to YGOPRODeck printings, for the Sift TCG app.

- **Source:** [tcgcsv.com](https://tcgcsv.com), a free nightly mirror of TCGplayer data. Card identity comes from [YGOPRODeck](https://ygoprodeck.com).
- **Published at:** https://loganleppin.github.io/sift-tcg-prices/
  - `prices.json`: what the app downloads.
  - `meta.json`: the "price as of" time; the app checks it first.
  - `report.md`: the match rate and problem areas.
  - `unmatched-printings.csv`, `unmatched-products.csv`: every miss.
  - `products-cache.json`: product lists, so only changed sets are re-fetched the next day.
- **Schedule:** `.github/workflows/sync.yml` runs daily at 21:40 UTC. It rebuilds only when tcgcsv's `last-updated.txt` has changed. To rebuild on demand: Actions → Daily price sync → Run workflow (tick "force").
- **Politeness:** one request at a time, a 250 ms pause between requests, a descriptive User-Agent, and gentle retries.

## How matching works (`src/match.ts`)

Each YGOPRODeck printing (set code + rarity) is matched to TCGplayer singles (`Number` + `Rarity`). Case, spaces, dashes and apostrophes are ignored. It tries, in order:

1. A manual pin from `overrides.json` → `printings`.
2. The same code and rarity, also trying rarity aliases (`rarityAliases`, plus `setRarityAliases` for one set).
3. A placeholder rarity like "New": matched when the code has only one TCGplayer rarity.
4. A regional code (European `LOB-E001`): the price is borrowed from `LOB-EN001`, then `LOB-001` (`regionFallbacks`), and marked approximate.

When TCGplayer sells the same code + rarity in several sets (25th Anniversary or "2020 Date Reprint" sets), each becomes a **version** of the printing.

## overrides.json

- `rarityAliases`: YGOPRODeck rarity → TCGplayer rarities to also try.
- `setRarityAliases`: the same, for one set prefix only (e.g. `RA05`).
- `placeholderRarities`: YGOPRODeck placeholders such as "New".
- `regionFallbacks`: region letters → regions to borrow from.
- `printings`: `"SET-CODE|Rarity"` (exactly as YGOPRODeck spells it) → `{ "productIds": [123] }` to pin, `{ "none": true }` to block, and `"approx": true` to mark it approximate.

## Running it

Needs Node 24 or newer.

```
npm test
node src/sync.ts --out site --cache .cache    # .cache keeps raw responses for re-runs
node src/sync.ts --out site --cache .cache --offline   # re-match from the cache, no network
```

## Gotcha

GitHub turns off scheduled workflows in public repos after 60 days with no commits. If prices stop updating, open Actions and re-enable the workflow, or push any commit.
