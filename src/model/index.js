// The enrichment index: the bridge between the two ID spaces.
//
// A category card identifies a parent product (data-product-id = SearchSpring
// uid). A deal row identifies a pack (data-entity-id + data-member-price-sku).
// Those two spaces never meet directly. SearchSpring's per-product variant list
// is the join: it maps every pack SKU back to its parent product and therefore
// to a brand.
//
// Unresolved IDs are recorded, never guessed. A product the index cannot place
// keeps brand null so the panel can say so.

function createEnrichmentIndex() {
  const productsById = new Map();
  const productsBySku = new Map();
  const variantsBySku = new Map();
  const productNamesBySku = new Map();
  const unresolved = new Set();
  let complete = false;
  let expected = 0;

  // Accepts either a raw SearchSpring hit or an already-normalised product, so
  // a cached index round-trips without being parsed twice. Returns whether a new
  // unique product was inserted: a repeated page must not look like progress,
  // or a short catalogue reports itself complete.
  function addHit(hit) {
    const product =
      hit &&
      hit.variants &&
      hit.layout === undefined &&
      hit.productId !== undefined &&
      hit.categories
        ? hit
        : parseSearchSpringHit(hit);
    if (!product || !product.productId) return false;
    const isNew = !productsById.has(product.productId);
    productsById.set(product.productId, product);
    const parentSku = normalizeSku(product.sku);
    if (parentSku) productsBySku.set(parentSku, product);
    for (const variant of product.variants || []) {
      if (!variant.sku) continue;
      // Keyed by the normalised SKU, the same form resolve() looks up: a raw
      // key would miss whenever the catalogue SKU carries a suffix the row
      // SKU does not (or the other way round).
      const key = normalizeSku(variant.sku);
      if (!key) continue;
      variantsBySku.set(key, {
        productId: product.productId,
        brand: product.brand,
        name: product.name,
        price: variant.price,
        msrp: variant.msrp,
        quantity: variant.quantity,
        available: variant.available,
        optionId: variant.optionId,
        optionValue: variant.optionValue,
        optionLabel: variant.optionLabel,
      });
      // A few catalogue SKUs are shared by two parents. Keep every candidate so
      // the row title can choose the right family instead of load order deciding.
      if (!productNamesBySku.has(key)) productNamesBySku.set(key, []);
      const candidates = productNamesBySku.get(key);
      if (!candidates.some(candidate => candidate.productId === product.productId)) {
        candidates.push({ productId: product.productId, name: product.name });
      }
    }
    return isNew;
  }

  // Local-single packs reuse the catalogue code+size under the K1- prefix and
  // a trailing singles suffix: K1-OLN5052-5-B is the K5-OLN5052 stick sold
  // loose, K1-TBN6560-BP-5-B is the KB- variant. The meaningful tail (-M,
  // -C, -BP) stays: it is what separates the Maduro from the Natural variant.
  function singlesAliases(sku) {
    const key = normalizeSku(sku);
    const match = /^K1-(.+)$/i.exec(key);
    if (!match) return [];
    const rest = match[1].replace(/-5-B$/i, '');
    return ['K5-' + rest, 'KB-' + rest].filter(alias => normalizeSku(alias) !== key);
  }

  // A product row on any layout, resolved to a brand. `by` states what the
  // lookup used, so the panel can distinguish "site told us" from "index says".
  // `productId` is the parent the SKU belongs to, so a caller holding a pack SKU
  // can ask this index for that parent's variants.
  function resolve(row) {
    if (!row) return { brand: null, sku: null, productId: null, source: 'none' };

    if (row.brand) {
      return {
        brand: row.brand,
        sku: row.sku || null,
        productId: row.productId == null ? null : String(row.productId),
        source: 'dom',
      };
    }

    const rawSku = normalizeSku(row.sku);
    if (rawSku) {
      const variant = variantsBySku.get(rawSku);
      if (variant) {
        return {
          brand: variant.brand,
          sku: rawSku,
          productId: variant.productId,
          source: 'variant',
        };
      }
      const product = productsBySku.get(rawSku);
      if (product) {
        return {
          brand: product.brand,
          sku: rawSku,
          productId: product.productId,
          source: 'product',
        };
      }
      for (const alias of singlesAliases(rawSku)) {
        const aliasVariant = variantsBySku.get(alias);
        if (aliasVariant) {
          return {
            brand: aliasVariant.brand,
            sku: rawSku,
            productId: aliasVariant.productId,
            source: 'variant',
          };
        }
        const aliasProduct = productsBySku.get(alias);
        if (aliasProduct) {
          return {
            brand: aliasProduct.brand,
            sku: rawSku,
            productId: aliasProduct.productId,
            source: 'product',
          };
        }
      }
      unresolved.add('sku:' + rawSku);
      return { brand: null, sku: rawSku, productId: null, source: 'unresolved' };
    }

    const id = row.productId == null ? '' : String(row.productId);
    if (id) {
      const product = productsById.get(id);
      if (product) {
        return { brand: product.brand, sku: product.sku || null, productId: id, source: 'uid' };
      }
      unresolved.add('id:' + id);
      return { brand: null, sku: null, productId: null, source: 'unresolved' };
    }

    unresolved.add('row:unknown');
    return { brand: null, sku: null, productId: null, source: 'unresolved' };
  }

  // The pack-level option list for a parent product, used when a category card
  // is expanded into its variants.
  function variantsFor(productId) {
    const product = productsById.get(String(productId));
    return product ? product.variants : [];
  }

  // The canonical product behind a parent ID, for callers that need its name.
  function productFor(productId) {
    return productsById.get(String(productId)) || null;
  }

  // The parent product a pack SKU belongs to, or '' when it cannot be identified.
  // When a SKU is shared, the row title chooses between the candidate parents.
  //
  // The parent's `name` is the storefront's own title for the product family —
  // "Oliva Serie V Melanio" — which is what a shopper calls the line. A row's own
  // title carries the size and packaging on top of it, so the family name is the
  // better authority when the catalogue knows the pack.
  function productNameForSku(sku, title) {
    const key = normalizeSku(sku);
    if (!key) return '';
    const candidates = productNamesBySku.get(key) || [];
    if (candidates.length === 1) return candidates[0].name || '';
    if (candidates.length > 1) {
      const titleKey = brandKey(title);
      if (!titleKey) return '';
      let best = null;
      let bestScore = 0;
      for (const candidate of candidates) {
        const nameKey = brandKey(candidate.name);
        if (!nameKey) continue;
        const score =
          titleKey === nameKey
            ? nameKey.length + 1
            : titleKey.startsWith(nameKey + ' ')
              ? nameKey.length
              : 0;
        if (score > bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
      // An ambiguous SKU with no matching title is not evidence for any parent.
      return best && best.name ? best.name : '';
    }
    const variant = variantsBySku.get(key);
    if (variant && variant.name) return variant.name;
    const product = productsBySku.get(key);
    if (product && product.name) return product.name;
    for (const alias of singlesAliases(key)) {
      const aliasCandidates = productNamesBySku.get(alias) || [];
      if (aliasCandidates.length === 1) return aliasCandidates[0].name || '';
      const aliasVariant = variantsBySku.get(alias);
      if (aliasVariant && aliasVariant.name) return aliasVariant.name;
      const aliasProduct = productsBySku.get(alias);
      if (aliasProduct && aliasProduct.name) return aliasProduct.name;
    }
    return '';
  }

  return {
    addHit,
    resolve,
    variantsFor,
    productFor,
    productNameForSku,
    get size() {
      return productsById.size;
    },
    get variantSize() {
      return variantsBySku.size;
    },
    get unresolved() {
      return [...unresolved];
    },
    get complete() {
      return complete;
    },
    get expected() {
      return expected;
    },
    markStarted(count) {
      expected = Number(count) || 0;
    },
    markComplete() {
      complete = true;
    },
  };
}

// The cache shape for one catalogue product.
//
// The parsed hit is ~4 KB and the catalogue is 2,537 parents, so the full index
// (~10 MB) cannot be written to sessionStorage at all: the write throws and the
// cache silently never exists. Only the fields resolution and row labelling read
// are kept, which is a few hundred bytes per product. Variants are positional
// (`[sku, productId, optionLabel]`) because their field names would otherwise be
// repeated thousands of times; `expandCompactIndexProduct` restores the object.
function compactIndexProduct(product) {
  if (!product || !product.productId) return null;
  return {
    productId: String(product.productId),
    sku: String(product.sku || ''),
    name: String(product.name || ''),
    brand: String(product.brand || ''),
    categories: Array.isArray(product.categories) ? product.categories.slice() : [],
    variants: (product.variants || []).map(variant => [
      String(variant.sku || ''),
      variant.productId == null ? String(product.productId) : String(variant.productId),
      String(variant.optionLabel || ''),
    ]),
  };
}

// The inverse of compactIndexProduct, so a cache hit feeds addHit the same shape
// a fresh API hit does. Named variants are accepted too, for a cache written by
// an older build.
function expandCompactIndexProduct(compact) {
  if (!compact || !compact.productId) return null;
  return {
    productId: String(compact.productId),
    sku: String(compact.sku || ''),
    name: String(compact.name || ''),
    brand: String(compact.brand || ''),
    categories: Array.isArray(compact.categories) ? compact.categories.slice() : [],
    variants: (compact.variants || []).map(variant =>
      Array.isArray(variant)
        ? { sku: variant[0], productId: variant[1], optionLabel: variant[2] }
        : variant
    ),
  };
}

// The catalogue is 2,537 parents at 100 per page. Fetching it is 26 requests, so
// the loader is explicit about progress and about shortfall: a partial index is
// usable but must be reported, never presented as complete.
async function loadCatalogue(index, options) {
  const opts = options || {};
  const origin = opts.origin || 'https://h6158n.a.searchspring.io';
  const siteId = opts.siteId || 'h6158n';
  const perPage = 100;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const pause = Number(opts.pauseMs) >= 0 ? Number(opts.pauseMs) : 120;

  const url = page =>
    origin +
    '/api/search/search.json?siteId=' +
    encodeURIComponent(siteId) +
    '&resultsFormat=native&resultsPerPage=' +
    perPage +
    '&page=' +
    page;

  const first = await fetchJson(url(1));
  if (!first || !first.pagination) throw new Error('catalogue: unexpected response');
  index.markStarted(first.pagination.totalResults);

  let fetched = 0;
  const onHit = typeof opts.onHit === 'function' ? opts.onHit : null;
  const consume = payload => {
    const results = Array.isArray(payload.results) ? payload.results : [];
    for (const hit of results) {
      const product = parseSearchSpringHit(hit);
      if (index.addHit(product)) {
        fetched++;
        if (onHit) onHit(product);
      }
    }
    return results.length;
  };

  let pageSize = consume(first);
  if (onProgress) onProgress(fetched, first.pagination.totalResults);

  const totalPages = Math.max(1, Math.ceil(Number(first.pagination.totalResults) / perPage));
  for (let page = 2; page <= totalPages; page++) {
    if (pause) await delay(pause);
    let payload;
    try {
      payload = await fetchJson(url(page));
    } catch (err) {
      // One failed page leaves a hole; stop rather than pretend the rest covers.
      throw new Error(
        'catalogue: page ' + page + ' failed: ' + (err && err.message ? err.message : err)
      );
    }
    pageSize = consume(payload);
    if (onProgress) onProgress(fetched, first.pagination.totalResults);
    if (pageSize === 0) break;
  }

  // Completeness is unique products, not pages consumed: a repeated or short
  // page leaves the index incomplete and it must say so rather than mark itself
  // finished because the loop ran out of pages.
  const expectedTotal = Number(first.pagination.totalResults);
  const complete = fetched >= expectedTotal;
  if (complete) index.markComplete();
  return {
    fetched,
    expected: expectedTotal,
    complete,
  };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    credentials: 'omit',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
