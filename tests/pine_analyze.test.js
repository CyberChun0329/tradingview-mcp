/**
 * Unit tests for pine_analyze static analysis logic.
 * No TradingView connection needed.
 *
 * Run: node --test tests/pine_analyze.test.js
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/core/pine.js';

describe('pine_analyze — static analysis', () => {
  it('clean v6 script — no issues', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test", overlay=true)
a = array.from(1, 2, 3)
val = array.get(a, 1)
plot(close)` }).diagnostics;
    assert.equal(diags.length, 0);
  });

  it('array.get out of bounds', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.from(1, 2, 3)
val = array.get(a, 5)` }).diagnostics;
    assert.equal(diags.length, 1);
    assert.equal(diags[0].severity, 'error');
    assert.ok(diags[0].message.includes('out of bounds'));
    assert.ok(diags[0].message.includes('index 5'));
    assert.ok(diags[0].message.includes('size is 3'));
  });

  it('v6 negative index within bounds is valid', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.from(1, 2)
val = array.get(a, -1)` }).diagnostics;
    assert.equal(diags.length, 0);
  });

  it('array.set out of bounds', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.new_float(3)
array.set(a, 10, 99.0)` }).diagnostics;
    assert.equal(diags.length, 1);
    assert.equal(diags[0].severity, 'error');
    assert.ok(diags[0].message.includes('array.set'));
  });

  it('array.get valid index — no issue', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.from(10, 20, 30, 40, 50)
val = array.get(a, 4)` }).diagnostics;
    assert.equal(diags.length, 0);
  });

  it('.first() on empty array', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.new_float(0)
x = a.first()` }).diagnostics;
    assert.equal(diags.length, 1);
    assert.equal(diags[0].severity, 'warning');
    assert.ok(diags[0].message.includes('empty array'));
  });

  it('.last() on empty array', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.new_float(0)
x = a.last()` }).diagnostics;
    assert.equal(diags.length, 1);
    assert.equal(diags[0].severity, 'warning');
  });

  it('.first() on non-empty array — no issue', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.from(1, 2, 3)
x = a.first()` }).diagnostics;
    assert.equal(diags.length, 0);
  });

  it('strategy.entry without strategy() declaration', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
strategy.entry("Long", strategy.long)` }).diagnostics;
    assert.equal(diags.length, 1);
    assert.equal(diags[0].severity, 'error');
    assert.ok(diags[0].message.includes('no strategy() declaration'));
  });

  it('strategy.entry WITH strategy() — no issue', () => {
    const diags = analyze({ source: `//@version=6
strategy("Test", overlay=true)
if close > open
    strategy.entry("Long", strategy.long)` }).diagnostics;
    assert.equal(diags.length, 0);
  });

  it('old version v3 warning', () => {
    const diags = analyze({ source: `//@version=3
study("Test")
plot(close)` }).diagnostics;
    assert.equal(diags.length, 1);
    assert.equal(diags[0].severity, 'info');
    assert.ok(diags[0].message.includes('v3'));
    assert.ok(diags[0].message.includes('upgrading'));
  });

  it('v5 — no version warning', () => {
    const diags = analyze({ source: `//@version=5
indicator("Test")
plot(close)` }).diagnostics;
    assert.equal(diags.length, 0);
  });

  it('multiple issues at once', () => {
    const diags = analyze({ source: `//@version=6
indicator("Test")
a = array.from(1, 2)
b = array.new_float(0)
x = array.get(a, 5)
y = b.first()
strategy.entry("Long", strategy.long)` }).diagnostics;
    assert.ok(diags.length >= 3, `Expected >= 3 issues, got ${diags.length}`);
    const errors = diags.filter(d => d.severity === 'error');
    const warnings = diags.filter(d => d.severity === 'warning');
    assert.ok(errors.length >= 2, 'Should have OOB error + strategy error');
    assert.ok(warnings.length >= 1, 'Should have empty array warning');
  });
  it('handles negative bounds by version, including empty arrays and set', () => {
    for (const method of ['get', 'set']) {
      for (const [version, index, expected] of [[6, -2, 0], [6, -3, 1], [5, -1, 1]]) {
        const result = analyze({ source: `//@version=${version}\na = array.from(1, 2)\narray.${method}(a, ${index}${method === 'set' ? ', 0' : ''})` });
        assert.equal(result.issue_count, expected);
      }
    }
    assert.equal(analyze({ source: '//@version=6\na = array.new_float(0)\nx = array.get(a, -1)' }).issue_count, 1);
  });

  it('ignores comments, strings, and dynamic index expressions', () => {
    const result = analyze({ source: `//@version=6
a = array.from(1, 2)
// array.get(a, 9)
x = "array.get(a, 9) strategy.entry(foo)"
y = array.get(a, 2 - 1)
z = array.get(a, 2.5)` });
    assert.equal(result.issue_count, 0);
  });

  it('counts nested and quoted array.from arguments and reports exact position', () => {
    const result = analyze({ source: `//@version=6
a = array.from(math.max(1, 2), "x,y")
x = array.get(a, 2)` });
    assert.equal(result.issue_count, 1);
    assert.equal(result.diagnostics[0].line, 3);
    assert.equal(result.diagnostics[0].column, 5);
    assert.match(result.diagnostics[0].message, /size is 2/);
  });

  it('recognizes typed and persistent arrays without treating reassignment as a constant', () => {
    for (const prefix of ['var ', 'varip float[] ', 'array<float> ']) {
      const source = prefix + 'a = array.new<float>(2)\nx = array.get(a, 2)';
      assert.equal(analyze({ source }).issue_count, 1);
      assert.equal(analyze({ source: source + '\na.push(3)' }).issue_count, 0);
    }
  });

  it('does not infer sizes for dynamic constructors or mutated arrays', () => {
    for (const source of [
      'a = array.new_float(size)\nx = array.get(a, 8)',
      'a = array.new_float(0)\narray.push(a, 1)\nx = a.first()',
      'a = array.from(1)\na.push(2)\nx = array.get(a, 1)',
      'a = array.from(1)\nb = a\narray.push(b, 2)\nx = array.get(a, 1)',
      'a = array.from(1)\na := other\nx = array.get(a, 1)',
    ]) assert.equal(analyze({ source }).issue_count, 0, source);
  });

  it('does not flag guarded indented operations and locates strategy use', () => {
    const result = analyze({ source: 'a = array.new_float(0)\nif array.size(a) > 0\n    x = a.first()\n    strategy.entry("L", strategy.long)' });
    assert.equal(result.issue_count, 1);
    assert.equal(result.diagnostics[0].line, 4);
    assert.equal(result.diagnostics[0].column, 5);
    assert.match(result.note, /Limited offline heuristics/);
  });

});
