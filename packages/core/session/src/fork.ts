/**
 * Fork seed construction over an exact source-event prefix.
 * @module @deepseek-ai/dsh-session/fork
 */

import { openTurnClosers } from './repair.ts'
import type { OpenTurnCloseCause } from './repair.ts'
import { SessionSeq } from './types.ts'
import type { SessionEvent, SessionSeq as SessionSeqType } from './types.ts'

type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * One child-owned event appended immediately after the inherited cut by
 * {@link buildForkSeed}; its contiguous `seq` is assigned automatically.
 */
export type ForkSeedTailEvent =
  | DistributeOmit<SessionEvent, 'seq'>
  | {
    readonly type: string
    readonly time: number
    readonly data: unknown
    readonly ignorable: true
  }

/**
 * Optional child-owned tail events and open-turn closer policy for
 * {@link buildForkSeed}.
 */
export interface BuildForkSeedOptions {
  /**
   * Child-owned events appended immediately after `session/end-seed { inherited: true }`.
   * Contiguous `seq` values are assigned in order without mutating the supplied objects.
   * When these events already close an open inherited step/turn (for example, a replaced
   * `assistant/message` followed by `step/end` and `turn/end`), {@link openTurnClosers}
   * emits no extra forked closers.
   */
  readonly tail?: readonly ForkSeedTailEvent[]
  /**
   * Cause used when {@link openTurnClosers} still needs to close an open tail turn.
   * Defaults to `{ kind: 'forked' }`.
   */
  readonly closerCause?: OpenTurnCloseCause
}

/**
 * Copy an inclusive event prefix, mark its inherited cut, append any caller-supplied
 * child-owned tail events, and close any remaining open tail with synthetic results
 * and step/turn endings. Closed steps and turns are preserved unchanged.
 * The caller validates that the boundary is an existing contiguous event seq;
 * Session construction snapshots the borrowed events before publication.
 *
 * @param events - source log with contiguous seqs from zero.
 * @param boundary - inclusive source event seq the child inherits through.
 * @param options - optional child-owned tail events and open-turn closer policy.
 * @returns a new array retaining the source event objects, followed by the inherited
 *   marker, any supplied tail events, and synthetic closers outside the inherited
 *   prefix counted by `inheritedEventCount`.
 */
export function buildForkSeed(
  events: readonly SessionEvent[],
  boundary: SessionSeqType,
  options?: BuildForkSeedOptions,
): SessionEvent[] {
  const prefix: SessionEvent[] = events.slice(0, boundary + 1)
  let nextSeq = boundary + 1
  prefix.push({
    type: 'session/end-seed', seq: SessionSeq(nextSeq++),
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the caller validated this exact source event.
    time: events[boundary]!.time,
    data: { inherited: true },
  })
  if (options?.tail !== undefined) {
    for (const event of options.tail) {
      prefix.push({ ...event, seq: SessionSeq(nextSeq++) } as SessionEvent)
    }
  }
  return prefix.concat(openTurnClosers(prefix, options?.closerCause ?? { kind: 'forked' }))
}
