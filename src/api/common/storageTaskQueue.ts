import type { Storage } from '../storages/types';

import { createTaskQueue } from '../../util/schedulers';
import { getCurrentStorage } from '../storages';

/**
 * A task queue runs its tasks in the async context of the caller that started it. On Node, that context holds the
 * storage of a runtime, so every storage gets its own queue, and a task never reaches the storage of another runtime.
 */
export function createStorageTaskQueue() {
  const queues = new WeakMap<Storage, ReturnType<typeof createTaskQueue>>();

  function run<T>(task: () => MaybePromise<T>) {
    const storage = getCurrentStorage();
    let queue = queues.get(storage);
    if (!queue) {
      queue = createTaskQueue(1);
      queues.set(storage, queue);
    }

    return queue.run(task);
  }

  function wrap<Args extends unknown[], Return>(task: (...args: Args) => MaybePromise<Return>) {
    return (...args: Args) => run(() => task(...args));
  }

  return { run, wrap };
}
