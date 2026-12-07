// Deal page, grid layout: article.card[data-member-price-sku].
//
// Each card sits inside its own `li.product`. The list item is the unit that
// must be hidden and moved: hiding the article alone leaves an empty cell, and
// sorting the article cannot reorder anything because every card is the only
// child of its own parent.
function createDealGridAdapter() {
  return {
    layout: 'deal-grid',
    rows() {
      // Recommendation carousels reuse the card shape; they are not rows of the
      // listing and must not be filtered, sorted or walked as if they were.
      return Array.from(document.querySelectorAll('article.card[data-member-price-sku]')).filter(
        card => !recommendationWrapperFor(card)
      );
    },
    parse(card) {
      return parseDealCard(card);
    },
    hideTargetFor(card) {
      return card.closest('li.product') || card.closest('[class*="col-"]') || card;
    },
    // The element that must be cloned to append another card of this layout.
    wrapperFor(card) {
      return card.closest('li.product') || card;
    },
    expectedCount(group) {
      return group && Array.isArray(group.products) ? group.products.length : null;
    },
  };
}
