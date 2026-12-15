export type BoundedSchedulerOptions = {
  maxConcurrent: number;
  maxQueued: number;
};

type QueuedTask<T> = {
  task: () => Promise<T> | T;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

/**
 * FIFO, per-process task scheduler. It deliberately does not claim to enforce
 * a service-wide limit across multiple server instances.
 */
export function createBoundedScheduler(options: BoundedSchedulerOptions) {
  const { maxConcurrent, maxQueued } = options;
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error('maxConcurrent must be a positive safe integer');
  }
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0) {
    throw new Error('maxQueued must be a non-negative safe integer');
  }

  let active = 0;
  const queue: QueuedTask<unknown>[] = [];

  const pump = () => {
    while (active < maxConcurrent && queue.length > 0) {
      const queued = queue.shift()!;
      active += 1;
      void (async () => {
        try {
          queued.resolve(await queued.task());
        } catch (error) {
          queued.reject(error);
        } finally {
          active -= 1;
          pump();
        }
      })();
    }
  };

  return {
    run<T>(task: () => Promise<T> | T): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (active >= maxConcurrent && queue.length >= maxQueued) {
          reject(new Error('DRO_ANALYSIS_QUEUE_FULL'));
          return;
        }
        queue.push({ task, resolve, reject } as QueuedTask<unknown>);
        pump();
      });
    },
    getStats() {
      return { active, queued: queue.length, maxConcurrent, maxQueued };
    },
  };
}
