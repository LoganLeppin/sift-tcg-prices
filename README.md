# Sift TCG prices

A daily snapshot of TCGplayer prices for the Sift TCG app: Yu-Gi-Oh! prices matched to YGOPRODeck printings, and (since Dec 2026) the Pokémon card list plus its TCGplayer prices, in `pokemon/`.

- **Source:** [tcgcsv.com](https://tcgcsv.com), a free nightly mirror of TCGplayer data. Card identity comes from [YGOPRODeck](https://ygoprodeck.com).
- **Published at:** https://loganleppin.github.io/sift-tcg-prices/
  - `prices.json`: what the app downloads.
  - `meta.json`: the "price as of" time; the app checks it first.
  - `report.md`: the match rate and problem areas.
  - `unmatched-printings.csv`, `unmatched-products.csv`: every miss.
  - `products-cache.json`: product lists, so only changed sets are re-fetched the next day.
- **Schedule:** `.github/workflows/sync.yml` runs daily at 21:40 UTC. It rebuilds only when tcgcsv's `last-updated.txt` has changed or the Pokémon card list has a new version. To rebuild on demand: Actions → Daily price sync → Run workflow (tick "force").
- **Politeness:** one request at a time, a 250 ms pause between requests, a descriptive User-Agent, and gentle retries.

## How Yu-Gi-Oh! matching works (`src/match.ts`)

Each YGOPRODeck printing (set code + rarity) is matched to TCGplayer singles (`Number` + `Rarity`). Case, spaces, dashes and apostrophes are ignored. It tries, in order:

1. A manual pin from `overrides.json` → `printings`.
2. The same code and rarity, also trying rarity aliases (`rarityAliases`, plus `setRarityAliases` for one set).
3. A placeholder rarity like "New": matched when the code has only one TCGplayer rarity.
4. A regional code (European `LOB-E001`): the price is borrowed from `LOB-EN001`, then `LOB-001` (`regionFallbacks`), and marked approximate.

When TCGplayer sells the same code + rarity in several sets (25th Anniversary or "2020 Date Reprint" sets), each becomes a **version** of the printing.

## Pokémon (`src/pokemon/`)

The app never calls a Pokémon API itself. Everything comes from this site, so the card source can change without an app update.

- **Card list source:** the open [PokemonTCG/pokemon-tcg-data](https://github.com/PokemonTCG/pokemon-tcg-data) files (`sets/en.json` and `cards/en/<set>.json`), downloaded from raw.githubusercontent.com. The pokemontcg.io API that used to serve them stopped giving out keys and shuts down on March 1, 2027, so it isn't used.
- **Prices:** tcgcsv category 3 (TCGplayer Pokémon), downloaded the same polite way as Yu-Gi-Oh!.
- **Published at** `https://loganleppin.github.io/sift-tcg-prices/pokemon/`:
  - `cards.json`: the whole card list in a compact form (about 20,800 cards, about 1.5 MB gzipped). `cards-meta.json` holds its version, so phones only download it when it changes.
  - `prices.json`, `meta.json`: the same shape as the Yu-Gi-Oh! files.
  - `report.md`, `unmatched-cards.csv`, `unmatched-products.csv`, `set-groups.csv` (which TCGplayer group each set was paired with): check these after a run.
- **Printing codes:** `"SET NNN"` with the number padded to 3 (`MEW 025`, `PR-SV 001`, `BRS TG01`). If two cards would get the same code, the set id is used instead (`CEL25C 004`); the report counts these.
- **Matching (`src/pokemon/match.ts`):** each set is first paired with the TCGplayer groups that share the most card numbers (a group must share at least 30% of a set's cards, or all of them for a set of 3 or fewer, so one shared Pikachu doesn't pair a promo set with 151). Inside the paired groups a card matches on number plus name; a name-less match on number alone is allowed only when it is the only product at that number and the first word agrees. TCGplayer finishes (Normal, Holofoil, Reverse Holofoil, 1st Edition ...) become the app's "editions".
- **Failure isolation:** each game builds on its own. If one game fails, yesterday's files for that game are copied back from the live site (a Pages deploy replaces the whole site) and the run still publishes the other game. The run fails only when every game fails. If the card list download fails, yesterday's `pokemon/cards.json` is reused.

## overrides.json (Yu-Gi-Oh! only)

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
node src/sync.ts --out site --cache .cache --pokemon-data ../pokemon-tcg-data   # Pokémon cards from a local copy
```

## Gotcha

GitHub turns off scheduled workflows in public repos after 60 days with no commits. If prices stop updating, open Actions and re-enable the workflow, or push any commit.
