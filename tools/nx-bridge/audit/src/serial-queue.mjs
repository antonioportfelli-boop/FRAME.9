/**
 * Strict FIFO serial queue for async work.
 *
 * Appending to a hash chain is a read-modify-write (read head, compute digest,
 * write). With an async sink, two concurrent appends would both read the same head
 * and fork the chain. Every mutating service call runs through one queue so the
 * critical section is serialized without locks or busy waits. A failing task never
 * poisons the queue: the next task still runs.
 */
export function createSerialQueue() {
  let tail = Promise.resolve()
  let pending = 0
  let completed = 0
  let failed = 0

  /** Enqueue `task` (sync or async). Resolves/rejects with the task's own outcome. */
  function run(task) {
    pending++
    const result = tail.then(() => task())
    tail = result.then(
      () => {
        pending--
        completed++
      },
      () => {
        pending--
        failed++
      },
    )
    return result
  }

  /** Resolves once every task enqueued so far has settled. */
  function idle() {
    return tail
  }

  function stats() {
    return Object.freeze({ pending, completed, failed })
  }

  return Object.freeze({ run, idle, stats })
}
