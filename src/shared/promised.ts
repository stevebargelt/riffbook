// A function that must return a promise (a fake keeping a real interface's async shape, an Agent
// SDK tool's handler) but has nothing to wait on. Dropping `async` alone would turn a throw into a
// synchronous throw that a caller's `.catch` never sees; this keeps it a rejection, as `async` did.

/** `work()`'s result as a promise; a throw in `work` rejects it rather than escaping. */
export function promised<T>(work: () => T): Promise<Awaited<T>> {
  return new Promise<Awaited<T>>((resolve) => resolve(work() as Awaited<T>));
}
