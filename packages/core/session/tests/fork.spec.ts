/**
 * Pure unit tests for `buildForkSeed` optional tail events and closer causes.
 * @module
 */
import { describe, expect, it } from 'vitest'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

describe('buildForkSeed options (tail and closerCause)', () => {
  it('appends child-owned tail events after session/end-seed and skips synthetic closers when tail closes the turn', () => {
    const baseTime = 1_700_000_000_000
    const source: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: baseTime, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: baseTime + 1,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Tell me a story' }],
          source: { kind: 'user' },
        }),
      },
      { type: 'step/start', seq: SessionSeq(2), time: baseTime + 2, data: { turn: 1, step: 1 } },
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: baseTime + 3,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createMessage({
            role: 'assistant',
            source: { kind: 'model', provider: 'mock', model: 'mock-1' },
            content: [
              { type: 'reasoning', text: 'original thought' },
              { type: 'text', text: 'original reply' },
            ],
          }),
          stream: [],
        },
      },
      { type: 'step/end', seq: SessionSeq(4), time: baseTime + 4, data: { turn: 1, step: 1 } },
      { type: 'turn/end', seq: SessionSeq(5), time: baseTime + 5, data: { turn: 1, reason: { kind: 'completed' } } },
    ]

    const now = baseTime + 10
    const replacementMessage = createMessage({
      role: 'assistant',
      source: { kind: 'model', provider: 'mock', model: 'mock-1' },
      content: [
        { type: 'reasoning', text: 'edited thought' },
        { type: 'text', text: 'edited reply' },
      ],
    })
    const tail = [
      {
        type: 'assistant/message' as const,
        time: now,
        surfaceOp: 'append' as const,
        data: { turn: 1, step: 1, message: replacementMessage, stream: [] },
      },
      { type: 'step/end' as const, time: now, data: { turn: 1, step: 1 } },
      { type: 'turn/end' as const, time: now, data: { turn: 1, reason: { kind: 'completed' as const } } },
      { type: 'message-tree/version', time: now, ignorable: true as const, data: { operation: 'edit-assistant' } },
    ]
    const seed = buildForkSeed(source, SessionSeq(2), { tail })

    // Supplied tail entries are not mutated with seq.
    for (const entry of tail) expect('seq' in entry).toBe(false)
    expect(seed.map(event => event.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(seed[3]).toMatchObject({ type: 'session/end-seed', data: { inherited: true } })
    expect(seed[4]).toMatchObject({ type: 'assistant/message', data: { message: replacementMessage } })
    expect(seed[5]).toMatchObject({ type: 'step/end', data: { turn: 1, step: 1 } })
    expect(seed[6]).toMatchObject({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    expect(seed[7]).toMatchObject({ type: 'message-tree/version', ignorable: true, data: { operation: 'edit-assistant' } })
    expect(seed.filter(event => event.type === 'turn/end')).toHaveLength(1)
  })

  it('closes an unclosed tail using closerCause when provided', () => {
    const baseTime = 1_700_000_000_000
    const source: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: baseTime, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: baseTime + 1,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'Hello' }],
          source: { kind: 'user' },
        }),
      },
    ]

    const seed = buildForkSeed(source, SessionSeq(1), {
      tail: [{ type: 'plugin:test/marker', time: baseTime + 1, ignorable: true, data: { tag: 1 } }],
      closerCause: { kind: 'interrupted' },
    })

    expect(seed.map(event => event.seq)).toEqual([0, 1, 2, 3, 4])
    expect(seed.at(-2)).toMatchObject({ type: 'plugin:test/marker', ignorable: true, data: { tag: 1 } })
    expect(seed.at(-1)).toMatchObject({ type: 'turn/end', data: { turn: 1, reason: { kind: 'interrupted' } } })
  })
})
