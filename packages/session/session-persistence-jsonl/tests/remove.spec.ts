/** JSONL Session removal: active-writer refusal, directory cleanup, and removal events. @module */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import * as JsonlSessionPersistence from '../src/index.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-jsonl-remove-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  return { ctx, root }
}

describe('JsonlSessionPersistence.remove', () => {
  it('returns false when removing a missing session id', async () => {
    const { ctx } = await fixture()
    const removed: SessionId[] = []
    ctx.on('session-persistence/removed', (id) => { removed.push(id) })

    expect(await ctx.sessionPersistence.remove(SessionId('missing'))).toBe(false)
    expect(removed).toEqual([])
  })

  it('refuses removal while an active write handle owns the session, then removes cleanly after close', async () => {
    const { ctx, root } = await fixture()
    const id = SessionId('remove-me')
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, cwd: root, createdAt: 1000, isSeeded: false }
    const removed: SessionId[] = []
    ctx.on('session-persistence/removed', (sid) => { removed.push(sid) })

    const writer = await ctx.sessionPersistence.create(header)
    await writer.append([{
      type: 'user/message',
      seq: SessionSeq(0),
      time: 1000,
      surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }),
    }])
    await writer.flush()

    const beforeStat = await ctx.sessionPersistence.stat(id)
    expect(beforeStat?.location?.kind).toBe('jsonl')
    const sessionDirectory = beforeStat?.location?.kind === 'jsonl' ? dirname(beforeStat.location.path) : undefined
    expect(sessionDirectory).toBeDefined()

    await expect(ctx.sessionPersistence.remove(id)).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    expect(removed).toEqual([])

    await writer.close()
    expect(await ctx.sessionPersistence.remove(id)).toBe(true)
    expect(removed).toEqual([id])
    expect(await ctx.sessionPersistence.stat(id)).toBeUndefined()
    expect(await ctx.sessionPersistence.list()).toEqual([])
    await expect(ctx.sessionPersistence.open(id, 'read')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
    await expect(stat(sessionDirectory!)).rejects.toMatchObject({ code: 'ENOENT' })

    // Second remove is idempotent.
    expect(await ctx.sessionPersistence.remove(id)).toBe(false)
  })
})
