// Category listing: article.card[data-product-id], infinite scroll, no brand,
// no SKU, no stock, no total count. Everything the filters need comes from the
// enrichment index, which is why the panel can run here at all.
function createCategoryAdapter() {
  return {
    layout: 'category',
    rows() {
      return Array.from(document.querySelectorAll('article.card[data-product-id]'));
    },
    parse(card) {
      return parseCategoryCard(card);
    },
    hideTargetFor(card) {
      return card.closest('[class*="col-"]') || card;
    },
    // No published total: only scroll exhaustion is available, and this page has
    // no end, so the adapter never claims completeness.
    expectedCount() {
      return null;
    },
  };
}
