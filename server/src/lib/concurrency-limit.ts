// A small semaphore: at most `maxConcurrent` tasks run at once, at most
// `maxQueue` wait, and anything beyond that is rejected immediately with the
// error from `busyError`. A slot is freed however its task ends.
export function createConcurrencyLimit(maxConcurrent: number, maxQueue: number, busyError: () => Error) {
  let active = 0;
  const waiting: Array<() => void> = [];

  const release = () => {
    const next = waiting.shift();
    if (next) next(); // hand the slot straight to the next waiter
    else active -= 1;
  };

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < maxConcurrent) {
      active += 1;
    } else {
      if (waiting.length >= maxQueue) throw busyError();
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      release();
    }
  };
}
