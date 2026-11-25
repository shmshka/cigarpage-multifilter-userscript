// Tiny assertion + reporting harness used by the e2e suites.
'use strict';

class Suite {
  constructor(name) {
    this.name = name;
    this.results = [];
    this.failures = 0;
    this.passes = 0;
    this.failed = false;
  }

  // record(ok:boolean, testName, detail)
  record(ok, testName, detail) {
    this.results.push({ ok: !!ok, testName, detail: detail == null ? '' : String(detail) });
    if (ok) this.passes++; else this.failures++;
    return ok;
  }

  // assert(cond, name, detail) — returns boolean.
  assert(cond, name, detail) {
    return this.record(!!cond, name, detail);
  }

  // Assert two values are deep-equal (JSON).
  eq(actual, expected, name, detail) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    return this.record(a === e, name, detail || `expected=${e} actual=${a}`);
  }

  // Assert an array's sorted form equals expected sorted array.
  sortedEq(actual, expected, name, detail) {
    const a = JSON.stringify([...(actual || [])].slice().sort());
    const e = JSON.stringify([...(expected || [])].slice().sort());
    return this.record(a === e, name, detail || `expected=${e} actual=${a}`);
  }

  // Assert a numeric value is within a tolerance.
  near(actual, expected, tol, name, detail) {
    return this.record(Math.abs(actual - expected) <= tol, name,
      detail || `expected~${expected} (±${tol}) actual=${actual}`);
  }

  // Assert the page contains no JS console errors when re-checked by caller.
  section(title) {
    this.results.push({ ok: null, testName: title, detail: '' });
    // Print as the section starts, so a harness timeout names the section that
    // was running instead of leaving only a pass count.
    console.log(`— ${title}`);
  }

  summary() {
    const lines = [];
    lines.push('');
    lines.push('='.repeat(72));
    lines.push(`E2E SUITE: ${this.name}`);
    lines.push('='.repeat(72));
    let cur = null;
    for (const r of this.results) {
      if (r.ok === null) { lines.push(''); lines.push(`— ${r.testName}`); cur = null; continue; }
      if (cur !== r.testName) { /* group by section only */ }
      const mark = r.ok ? 'PASS' : 'FAIL';
      lines.push(`  [${mark}] ${r.testName}${r.detail ? '  — ' + r.detail : ''}`);
    }
    lines.push('');
    lines.push(`RESULT: ${this.passes} passed, ${this.failures} failed`);
    lines.push('='.repeat(72));
    return lines.join('\n');
  }
}

module.exports = { Suite };
