// Deal page, list layout: tr.deals-card rows inside #grouped-list.
function createDealListAdapter() {
  return {
    layout: 'deal-list',
    // The only table on a deal page is #grouped-list, so scoping to it keeps
    // this from picking up unrelated rows.
    rows() {
      return Array.from(document.querySelectorAll('#grouped-list tr.deals-card'));
    },
    parse(row) {
      return parseDealRow(row);
    },
    hideTargetFor(row) {
      return row;
    },
    // A table row is already the appendable unit.
    wrapperFor(row) {
      return row;
    },
    // The deals feed states this group's exact product count, so a complete
    // listing is verifiable instead of guessed from scroll timing.
    expectedCount(group) {
      return group && Array.isArray(group.products) ? group.products.length : null;
    },
  };
}
