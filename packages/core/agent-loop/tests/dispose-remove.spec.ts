/** End-to-end agent disposal + JSONL reserveDeletion after assistant-edit fork. @module */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import * as jsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agent-dispose-remove-jsonl-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(jsonlPersistence, { root, compression: 'none' })
  await mountAgentLoopTestHarness(ctx)
  return { ctx, root }
}

it('disposes live parent via ctx.agents.dispose and deletes it via reserveDeletion while preserving edited-assistant child', async () => {
  const { ctx, root } = await fixture()
  const parentId = SessionId('parent-jsonl')
  const childId = SessionId('child-jsonl')

  const parentHandle = await ctx.agents.create({
    sessionId: parentId,
    meta: { cwd: root },
  })
  const parentSession = parentHandle.agent.session
  parentSession.append('turn/start', { turn: 1 })
  parentSession.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Act as a wizard.' }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const stepStart = parentSession.append('step/start', { turn: 1, step: 1 })
  parentSession.append('assistant/message', {
    turn: 1,
    step: 1,
    message: createMessage({
      role: 'assistant',
      source: { kind: 'model', provider: 'mock', model: 'mock-1' },
      content: [
        { type: 'reasoning', text: 'old thought' },
        { type: 'text', text: 'old reply' },
      ],
    }),
    stream: [],
  }, { surfaceOp: 'append' })
  parentSession.append('step/end', { turn: 1, step: 1 })
  parentSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await ctx.sessions.flush(parentSession)

  const now = Date.now()
  const seed = buildForkSeed(parentSession.snapshotEvents(), stepStart.seq, {
    tail: [
      {
        type: 'assistant/message',
        time: now,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createMessage({
            role: 'assistant',
            source: { kind: 'model', provider: 'mock', model: 'mock-1' },
            content: [
              { type: 'reasoning', text: 'new thought' },
              { type: 'text', text: 'new reply' },
            ],
          }),
          stream: [],
        },
      },
      { type: 'step/end', time: now, data: { turn: 1, step: 1 } },
      { type: 'turn/end', time: now, data: { turn: 1, reason: { kind: 'completed' } } },
    ],
  })

  const childData = await ctx.sessionData.create(
    childId,
    { cwd: root, isSeeded: true, parentSession: parentId },
    {
      seed,
      parentSource: { sessionId: parentId, endSeq: SessionLogOffset(stepStart.seq + 1) },
      inheritedEventCount: SessionLogOffset(stepStart.seq + 1),
    },
  )
  const childHandle = await ctx.agents.createFromData(childData, {
    setup: (_agentCtx, agent) => { agent.inbox.clear() },
  })
  await ctx.sessions.flush(childHandle.agent.session)

  // Dispose parent by sessionId via AgentRegistry.dispose (without holding parentHandle).
  expect(await ctx.agents.dispose(parentId)).toBe(true)
  expect(await ctx.agents.dispose(parentId)).toBe(false)
  expect(ctx.agents.get(parentId)).toBeUndefined()
  expect(ctx.sessions.get(parentId)).toBeUndefined()

  const removed: SessionId[] = []
  ctx.on('session-persistence/removed', (sessionId) => { removed.push(sessionId) })

  // Delete parent through official reserveDeletion() and observe the removal event.
  expect(ctx.sessionPersistence.capabilities().delete).toBe(true)
  const reservation = await ctx.sessionPersistence.reserveDeletion(parentId)
  await reservation.delete()
  expect(removed).toEqual([parentId])
  expect(await ctx.sessionPersistence.stat(parentId)).toBeUndefined()
  expect((await ctx.sessionPersistence.list()).map(e => e.header.id)).toEqual([childId])

  // Dispose and cold-resume child to prove full persistence integrity.
  await childHandle.dispose()
  const resumed = await ctx.agents.resume({ resumeSessionId: childId })
  expect(resumed.agent.session.deriveMessages().map(m => m.content)).toEqual([
    [{ type: 'text', text: 'Act as a wizard.' }],
    [{ type: 'reasoning', text: 'new thought' }, { type: 'text', text: 'new reply' }],
  ])
  await resumed.dispose()
})
