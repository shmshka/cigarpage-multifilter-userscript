// Ordering for the Alphabetize action: brand first, then product name.
//
// The brand compared here is the canonical one the panel displays, not the raw
// `data-product-brand`. That matters because aliases fold a sub-brand into its
// house: sorting on the raw value would file "Acid" under A while the panel
// lists it under "Drew Estate", and the list would look unsorted against the
// Brand tab.

// Resolved products always come before unresolved ones, so the named brands stay
// together at the top instead of being split by an "Unknown" run.
const COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function compareProductEntries(a, b) {
  const left = a || {};
  const right = b || {};
  const leftUnknown = !left.brand || left.brand === 'Unknown';
  const rightUnknown = !right.brand || right.brand === 'Unknown';
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;

  const byBrand = COLLATOR.compare(String(left.brand || ''), String(right.brand || ''));
  if (byBrand !== 0) return byBrand;
  return COLLATOR.compare(String(left.name || ''), String(right.name || ''));
}
