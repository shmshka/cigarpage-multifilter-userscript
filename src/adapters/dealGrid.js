// Deal page, grid layout: article.card[data-member-price-sku].
//
// This layout publishes no stock state, so inStock stays null and the panel
// shows "unknown" rather than assuming availability.
function createDealGridAdapter() {
  return {
    layout: 'deal-grid',
    rows() {
      return Array.from(document.querySelectorAll('article.card[data-member-price-sku]'));
    },
    parse(card) {
      return parseDealCard(card);
    },
    hideTargetFor(card) {
      // Cards sit in a grid column; hiding the card alone leaves a hole.
      return card.closest('[class*="col-"]') || card;
    },
    expectedCount(group) {
      return group && Array.isArray(group.products) ? group.products.length : null;
    },
  };
}
