import assert from "node:assert/strict";
import { test } from "node:test";
import { foldKey, foldsOn, withFolds, type FoldTarget } from "../src/fold-targets.ts";
import { keepFold, nextFold, revealTop } from "../src/fold-navigation.ts";

const owner = {};
const header = (id: string, row: number, parent?: object): FoldTarget => ({ key: foldKey(owner, id), row, toggle() {}, parent });
const rows = [header("old", 3), header("open", 31), header("child", 38), header("last", 78)];

test("fold metadata doesn't change rows or confuse identical text", () => {
  const a = ["same"], b = ["same"];
  assert.equal(withFolds(a, [rows[0]!]), a);
  assert.equal(withFolds(b, [rows[1]!]), b);
  assert.deepEqual(a, b);
  assert.notEqual(foldsOn(a)[0]?.key, foldsOn(b)[0]?.key);
  assert.equal(header("old", 90).key, rows[0]?.key);
  assert.deepEqual(foldsOn(withFolds(a, [])), []);
  const component = {};
  withFolds(a, [rows[0]!], component);
  withFolds(b, [rows[1]!], component);
  assert.equal(foldsOn(a, component)[0]?.key, rows[1]?.key, "fresh targets beat text-equal host cache");
  withFolds(b, [], component);
  assert.deepEqual(foldsOn(a, component), []);
});

test("movement starts in viewport, reaches offscreen folds and never wraps", () => {
  const view = { top: 26, height: 20 };
  assert.equal(nextFold(rows, undefined, -1, view), rows[2]);
  assert.equal(nextFold(rows, undefined, 1, view), rows[1]);
  assert.equal(nextFold(rows, rows[1]?.key, -1, view), rows[0]);
  assert.equal(nextFold(rows, rows[0]?.key, -1, view), rows[0]);
  assert.equal(nextFold(rows, rows[3]?.key, 1, view), rows[3]);
  assert.equal(nextFold(rows, undefined, -1, { top: 50, height: 10 }), rows[2]);
  assert.equal(nextFold(rows, undefined, 1, { top: 50, height: 10 }), rows[3]);
});

test("minimum reveal respects inclusive top and exclusive bottom", () => {
  const view = { top: 10, height: 5 };
  for (const [row, top] of [[9, 9], [10, 10], [14, 10], [15, 11], [50, 46]]) assert.equal(revealTop(row!, view), top);
  assert.equal(revealTop(1, { top: 10, height: 0 }), 10);
});

test("reflow preserves identity; a hidden child falls back to its parent or nearest surviving fold", () => {
  const a = header("turn", 20), b = header("group", 23, a.key), c = header("tool", 27, b.key);
  const siblings = [rows[0]!, a, b, c, rows[3]!];
  const moved = header("tool", 44, b.key);
  assert.equal(keepFold(siblings, [a, b, moved], c.key), moved);
  assert.equal(keepFold(siblings, [rows[0]!, a, rows[3]!], c.key), a);
  assert.equal(keepFold(siblings, [rows[0]!, rows[3]!], c.key), rows[3]);
  assert.equal(keepFold(siblings, [], c.key), undefined);
});
