import { liveSlot } from "./live.ts";

/** A fold's identity belongs to its rendered owner, not its label or row. */
export interface FoldTarget {
  key: object;
  row: number;
  toggle: () => void;
  parent?: object;
  /** Extra preceding transcript rows to reveal when navigating to this fold. */
  contextAbove?: number;
}

// Existing prototype patches outlive /reload; their publishers and the new
// navigation listener must use the same weak registries.
const { keys, targets, rendered } = liveSlot("fold-targets", {
  keys: new WeakMap<object, Map<string | number, object>>(),
  targets: new WeakMap<readonly string[], readonly FoldTarget[]>(),
  rendered: new WeakMap<object, readonly FoldTarget[]>(),
}).get();

export function foldKey(owner: object, part: string | number): object {
  let parts = keys.get(owner);
  if (!parts) keys.set(owner, parts = new Map());
  let key = parts.get(part);
  if (!key) parts.set(part, key = {});
  return key;
}

/** Attach geometry without putting markers into transcript text or ANSI output. */
export function withFolds<T extends readonly string[]>(lines: T, folds: readonly FoldTarget[], owner?: object): T {
  if (folds.length) targets.set(lines, folds);
  else targets.delete(lines);
  if (owner) rendered.set(owner, folds);
  return lines;
}

export function recordFoldOutput<T extends readonly string[]>(owner: object, lines: T, parent?: object): T {
  const folds = foldsOn(lines);
  rendered.set(owner, parent ? folds.map((fold) => fold.parent || fold.key === parent ? fold : { ...fold, parent }) : folds);
  return lines;
}

export function foldsOn(lines: readonly string[], owner?: object): readonly FoldTarget[] {
  // Pi's Container can retain the old array when freshly rendered rows are
  // textually equal. The owner supplies the current semantic targets instead.
  return (owner && rendered.get(owner)) || targets.get(lines) || [];
}
