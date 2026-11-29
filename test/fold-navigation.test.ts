import assert from "node:assert/strict";
import { test } from "node:test";
import { foldKey, foldsOn, withFolds, type FoldTarget } from "../src/fold-targets.ts";
import { highlightFold, keepFold, nextFold, revealTop } from "../src/fold-navigation.ts";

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

test("reveal includes up to four prior rows without extra movement or hiding the fold", () => {
  const view = { top: 10, height: 7 };
  for (const [row, top] of [[2, 0], [9, 5], [12, 8], [14, 10], [16, 10], [17, 11]]) {
    assert.equal(revealTop(row!, view, 4), top);
  }
  assert.equal(revealTop(12, { top: 10, height: 3 }, 4), 10, "keep header in a short viewport");
  assert.equal(revealTop(12, { top: 10, height: 1 }, 4), 12);
  assert.equal(revealTop(12, { top: 10, height: 0 }, 4), 10);
});

test("selected text is underlined in accent, with no reverse video or underlined padding", () => {
  const open = "\x1b[4m\x1b[38;5;6m";
  const prefix = "\x1b]133;A\x07  \x1b[2m";
  const link = "\x1b]8;;file:///fixture\x07";
  const line = `${prefix}▸ ${link}read\x1b]8;;\x07\x1b[0m name   \x1b[39m`;
  assert.equal(highlightFold(line, "\x1b[38;5;6m"),
    `${prefix}${open}▸ ${link}read\x1b]8;;\x07\x1b[0m${open} name\x1b[24;39m   \x1b[39m`);
});

test("selected group styling starts at its disclosure glyph, not the preceding rails", () => {
  const accent = "\x1b[38;5;6m";
  const rails = "\x1b[38;5;5m│ ├─\x1b[39m ";
  for (const marker of ["▸", "▾", "▶"]) {
    assert.equal(highlightFold(`${rails}${marker} 7 calls  `, accent),
      `${rails}\x1b[4m${accent}${marker} 7 calls\x1b[24;39m  `);
  }
  assert.equal(highlightFold("│ read file-▸.txt", accent),
    `│ \x1b[4m${accent}read file-▸.txt\x1b[24;39m`, "a glyph in a filename is not a disclosure prefix");
});

test("tool selection skips every level of gutter and begins at the header rule or title", () => {
  const accent = "\x1b[38;5;6m";
  for (const gutter of ["  ", "│ │ ", "\x1b[38;5;8m│\x1b[39m │ │  ", "│ ├", "│ ╭"]) {
    for (const tool of ["edit", "write"]) {
      const title = `── ${tool} /tmp/file.ts ───`;
      assert.equal(highlightFold(`${gutter}${title}  `, accent), `${gutter}\x1b[4m${accent}${title}\x1b[24;39m  `);
    }
  }
  assert.equal(highlightFold("│ │ ✓ read file.ts", accent), `│ │ \x1b[4m${accent}✓ read file.ts\x1b[24;39m`);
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
