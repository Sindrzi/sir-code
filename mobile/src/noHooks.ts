// In place of node:async_hooks: one worker has one person, so there is nothing to keep apart (src/worker/scope.ts).
export class AsyncLocalStorage {
  getStore() {
    return undefined
  }
  run<T>(_: unknown, work: () => T): T {
    return work()
  }
}
