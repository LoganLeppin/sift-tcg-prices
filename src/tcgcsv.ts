import type { TcgPrice } from './build.ts';
import { getJson, type FetchOptions } from './http.ts';
import type { TcgProduct } from './match.ts';

export const TCGCSV = 'https://tcgcsv.com';

type Group = { groupId: number; name: string; abbreviation: string; modifiedOn: string };
type Product = {
  productId: number;
  groupId: number;
  name: string;
  extendedData?: { name: string; value: string }[];
};
type Envelope<T> = { success: boolean; results: T[] };

/** groupId → { modifiedOn, products: [productId, number, rarity, name] } */
export type ProductsCache = Record<string, { modifiedOn: string; products: [number, string, string, string][] }>;

export type CategoryData = {
  groupNames: Map<number, string>;
  groupCount: number;
  /** Singles: products with a card number. */
  products: TcgProduct[];
  prices: Map<number, TcgPrice[]>;
  /** Price sub-type name → rows, for the report. */
  subTypes: Map<string, number>;
  /** Product lists by set, for tomorrow's run. */
  cache: ProductsCache;
  productRequests: number;
};

/**
 * Every set, single and price of one TCGplayer category (2 = Yu-Gi-Oh!, 3 = Pokémon) from
 * tcgcsv. Product lists only change when a set's modifiedOn does, so they come from
 * `oldCache` when they can; prices are fetched every time.
 */
export async function downloadCategory(
  category: number,
  oldCache: ProductsCache,
  fetchOptions: FetchOptions,
  log: (message: string) => void
): Promise<CategoryData> {
  const groupsResponse = await getJson<Envelope<Group>>(`${TCGCSV}/tcgplayer/${category}/groups`, fetchOptions);
  if (!groupsResponse?.success) throw new Error(`tcgcsv groups request failed (category ${category})`);
  const groups = groupsResponse.results;
  const groupNames = new Map(groups.map((group) => [group.groupId, group.name]));
  log(`${groups.length} TCGplayer sets`);

  const cache: ProductsCache = {};
  const products: TcgProduct[] = [];
  const prices = new Map<number, TcgPrice[]>();
  const subTypes = new Map<string, number>();
  let productRequests = 0;

  for (const [index, group] of groups.entries()) {
    const base = `${TCGCSV}/tcgplayer/${category}/${group.groupId}`;
    let cached = oldCache[group.groupId];
    if (!cached || cached.modifiedOn !== group.modifiedOn) {
      productRequests++;
      const response = await getJson<Envelope<Product>>(`${base}/products`, fetchOptions);
      cached = {
        modifiedOn: group.modifiedOn,
        products: (response?.results ?? []).flatMap((product): [number, string, string, string][] => {
          const field = (name: string) => product.extendedData?.find((entry) => entry.name === name)?.value;
          const number = field('Number');
          return number ? [[product.productId, number, field('Rarity') ?? '', product.name]] : [];
        }),
      };
    }
    cache[group.groupId] = cached;
    for (const [productId, number, rarity, name] of cached.products) {
      products.push({ productId, groupId: group.groupId, number, rarity, name });
    }

    const priceResponse = await getJson<Envelope<TcgPrice>>(`${base}/prices`, fetchOptions);
    for (const row of priceResponse?.results ?? []) {
      if (!prices.has(row.productId)) prices.set(row.productId, []);
      prices.get(row.productId)!.push(row);
      subTypes.set(row.subTypeName, (subTypes.get(row.subTypeName) ?? 0) + 1);
    }
    if ((index + 1) % 50 === 0) log(`${index + 1}/${groups.length} sets (${productRequests} product lists fetched)`);
  }
  log(`${products.length} TCGplayer singles; product lists fetched for ${productRequests} sets`);
  return { groupNames, groupCount: groups.length, products, prices, subTypes, cache, productRequests };
}
