/**
 * Undo/redo stack shared by every canvas operation.
 *
 * Kept as pure functions over an immutable record so the interaction layer
 * stays thin and the rules (single entry per logical action, bounded depth)
 * are directly testable.
 */

export const MAX_HISTORY = 50;

export type History<T> = {
  /** Snapshots; `stack[index]` is the state currently displayed. */
  stack: T[];
  index: number;
};

export function emptyHistory<T>(): History<T> {
  return { stack: [], index: -1 };
}

/**
 * Commit one logical transition `previous → next`.
 *
 * The first commit seeds the stack with the pre-change baseline. Redo entries
 * ahead of the cursor are discarded, and the stack is capped at `max` (the
 * oldest entries fall off).
 */
export function commitHistory<T>(
  history: History<T>,
  previous: T,
  next: T,
  max: number = MAX_HISTORY,
): History<T> {
  const base = history.index < 0 ? [previous] : history.stack.slice(0, history.index + 1);
  // Push semantics, deliberately NOT `base.concat(next)`: `concat` flattens
  // array states one level, which would splice individual nodes into the
  // stack instead of storing each snapshot as one entry.
  let stack: T[] = [...base, next];
  if (stack.length > max) stack = stack.slice(stack.length - max);
  return { stack, index: stack.length - 1 };
}

/** Step back one committed state (no-op at the start of history). */
export function undoHistory<T>(history: History<T>): History<T> {
  if (history.index <= 0) return history;
  return { stack: history.stack, index: history.index - 1 };
}

/** Step forward one committed state (no-op at the end of history). */
export function redoHistory<T>(history: History<T>): History<T> {
  if (history.index < 0 || history.index >= history.stack.length - 1) return history;
  return { stack: history.stack, index: history.index + 1 };
}
