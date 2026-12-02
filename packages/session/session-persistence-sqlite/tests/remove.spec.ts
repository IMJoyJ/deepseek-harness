/** SQLite Session removal: preserves shared immutable segments for child forks and cleans route markers. @module */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import * as SqliteSessionPersistence from '../src/index.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sqlite-remove-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await ctx.plugin(SqliteSessionPersistence, { root, compression: 'none' })
  return { ctx, root }
}

describe('SqliteSessionPersistence.remove', () => {
  it('returns false for missing session and rejects while write handle is active', async () => {
    const { ctx, root } = await fixture()
    expect(await ctx.sessionPersistence.remove(SessionId('absent'))).toBe(false)

    const id = SessionId('live-owned')
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, cwd: root, createdAt: 1000, isSeeded: false }
    const writer = await ctx.sessionPersistence.create(header)
    await writer.append([{
      type: 'turn/start',
      seq: SessionSeq(0),
      time: 1000,
      data: { turn: 1 },
    }])
    await writer.flush()

    await expect(ctx.sessionPersistence.remove(id)).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await writer.close()

    const removed: SessionId[] = []
    ctx.on('session-persistence/removed', (sid) => { removed.push(sid) })
    expect(await ctx.sessionPersistence.remove(id)).toBe(true)
    expect(removed).toEqual([id])
    expect(await ctx.sessionPersistence.stat(id)).toBeUndefined()
    expect(await ctx.sessionPersistence.list()).toEqual([])
  })

  it('keeps parentSource child forks readable and listable cleanly after removing parent', async () => {
    const { ctx, root } = await fixture()
    const parentId = SessionId('fork-parent')
    const childId = SessionId('fork-child')
    const parentHeader: SessionHeader = { version: SESSION_FORMAT_VERSION, id: parentId, cwd: root, createdAt: 1000, isSeeded: false }
    const parentEvents: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1000, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: 1001,
        surfaceOp: 'append',
        data: createUserMessage({ content: [{ type: 'text', text: 'shared prefix' }], source: { kind: 'user' } }),
      },
      { type: 'turn/end', seq: SessionSeq(2), time: 1002, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    const parentWriter = await ctx.sessionPersistence.create(parentHeader)
    await parentWriter.append(parentEvents)
    await parentWriter.flush()

    const childSeed = buildForkSeed(parentEvents, SessionSeq(2), {
      tail: [{ type: 'turn/start', time: 1003, data: { turn: 2 } }],
    })
    const childHeader: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: childId,
      cwd: root,
      parentSession: parentId,
      createdAt: 1003,
      isSeeded: true,
    }
    const childWriter = await ctx.sessionPersistence.create(childHeader, {
      inheritedEventCount: SessionLogOffset(3),
      parentSource: { sessionId: parentId, endSeq: SessionLogOffset(3), events: childSeed },
    })
    await childWriter.flush()
    await childWriter.close()
    await parentWriter.close()

    // Remove the parent session; routing marker and SQLite session row disappear cleanly.
    expect(await ctx.sessionPersistence.remove(parentId)).toBe(true)
    expect(await ctx.sessionPersistence.stat(parentId)).toBeUndefined()
    await expect(ctx.sessionPersistence.open(parentId, 'read')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)

    // list() must succeed (no orphaned routing marker error) and only show the child.
    const listed = await ctx.sessionPersistence.list()
    expect(listed.map(entry => entry.header.id)).toEqual([childId])

    // Child still reads its full shared prefix + own tail intact!
    const reader = await ctx.sessionPersistence.open(childId, 'read')
    try {
      const read = await reader.read()
      expect(read.events).toEqual(childSeed)
    } finally {
      await reader.close()
    }
  })
})
