import type { Lineup, LineupEvent } from '../src/index.js'

/** Wait until every pending microtask, and the promise callbacks it queues, has run. */
export const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0))

export type Deferred<A> = {
  readonly promise: Promise<A>
  readonly resolve: (value: A) => void
  readonly reject: (error: unknown) => void
}

/** A promise with its resolve and reject, for tasks a test finishes by hand. */
export function deferred<A = void>(): Deferred<A> {
  let resolve!: (value: A) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<A>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Every event a lineup sends, as `type:id` (and the progress, if any). */
export function record<P, M>(
  lineup: Lineup<P, M>
): { readonly events: LineupEvent<P, M>[]; readonly log: string[] } {
  const events: LineupEvent<P, M>[] = []
  const log: string[] = []
  lineup.subscribe((event) => {
    events.push(event)
    log.push(
      event.type === 'progress'
        ? `progress:${event.task.id}:${String(event.progress)}`
        : `${event.type}:${event.task.id}`
    )
  })
  return { events, log }
}

/** A task's `run` that waits until its signal is aborted, then rejects with the reason. */
export const untilAborted = ({
  signal,
}: {
  readonly signal: AbortSignal
}): Promise<never> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    })
  })
