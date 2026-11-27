// Category listing: article.card[data-product-id], infinite scroll, no brand,
// no SKU, no stock, no total count. Everything the filters need comes from the
// enrichment index, which is why the panel can run here at all.
//
// Cards are wrapped in `li.product`, so that is the unit to hide and move; see
// the note in dealGrid.js.
//
// Scope matters. The same `article.card[data-product-id]` shape is used by the
// recommendation carousels on the cart, 404 and home pages, and those are not
// listings: treating one as a category page made the panel append the whole
// 2,587-product catalogue to a 404. Only the site's real results containers count.
const CATEGORY_LISTING_SCOPE =
  '#searchspring-content, #product-listing-container, ul.productGrid.ss__results';

function categoryListingRoot(doc) {
  const d = doc || document;
  for (const root of d.querySelectorAll(CATEGORY_LISTING_SCOPE)) {
    if (root.querySelector('article.card[data-product-id]')) return root;
  }
  return null;
}

function createCategoryAdapter() {
  return {
    layout: 'category',
    rows() {
      const root = categoryListingRoot(document);
      if (!root) return [];
      return Array.from(root.querySelectorAll('article.card[data-product-id]'));
    },
    parse(card) {
      return parseCategoryCard(card);
    },
    hideTargetFor(card) {
      return card.closest('li.product') || card.closest('[class*="col-"]') || card;
    },
    wrapperFor(card) {
      return card.closest('li.product') || card;
    },
    // No published total: only scroll exhaustion is available, and this page has
    // no end, so the adapter never claims completeness.
    expectedCount() {
      return null;
    },
  };
}
