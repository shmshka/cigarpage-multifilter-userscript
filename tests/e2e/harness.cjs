// Tiny assertion + reporting harness used by the e2e suites.
//
// Three outcomes, not two. A live suite depends on a third-party feed, on sale
// pages that rotate daily, and on a real cart; when the environment cannot supply
// what a test needs, saying PASS would be a lie and saying FAIL would send someone
// hunting a product bug that is not there. `skip` is that third answer, and it is
// visible in the summary and counted separately.
'use strict';

class Suite {
  constructor(name) {
    this.name = name;
    this.results = [];
    this.failures = 0;
    this.passes = 0;
    this.skips = 0;
  }

  // record(ok:boolean|null, testName, detail)
  record(ok, testName, detail) {
    this.results.push({
      ok: ok === null ? null : !!ok,
      testName,
      detail: detail == null ? '' : String(detail),
    });
    if (ok === null) this.skips++;
    else if (ok) this.passes++;
    else this.failures++;
    return ok;
  }

  // assert(cond, name, detail) — returns boolean.
  assert(cond, name, detail) {
    return this.record(!!cond, name, detail);
  }

  // skip(name, reason) — the environment could not supply what the test needs.
  // Never used to hide a failure: the caller must have established that the
  // precondition is genuinely absent, not that the assertion is inconvenient.
  skip(name, reason) {
    console.log(`  [SKIP] ${name}${reason ? '  — ' + reason : ''}`);
    return this.record(null, name, reason);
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
    return this.record(
      Math.abs(actual - expected) <= tol,
      name,
      detail || `expected~${expected} (±${tol}) actual=${actual}`
    );
  }

  section(title) {
    this.results.push({ ok: null, testName: title, detail: '', section: true });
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
    for (const r of this.results) {
      if (r.section) {
        lines.push('');
        lines.push(`— ${r.testName}`);
        continue;
      }
      const mark = r.ok === null ? 'SKIP' : r.ok ? 'PASS' : 'FAIL';
      lines.push(`  [${mark}] ${r.testName}${r.detail ? '  — ' + r.detail : ''}`);
    }
    lines.push('');
    const skipped = this.skips ? `, ${this.skips} skipped` : '';
    lines.push(`RESULT: ${this.passes} passed, ${this.failures} failed${skipped}`);
    lines.push('='.repeat(72));
    return lines.join('\n');
  }
}

module.exports = { Suite };
