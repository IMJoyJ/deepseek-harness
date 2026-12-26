/** One Host-generation model catalog shared by every Session selector. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelCatalog, ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Observable lifecycle of the shared model catalog. */
export interface ModelCatalogState {
  value: ModelCatalog | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
}

/** Loads at most one model catalog for the current Host generation. */
export class ModelCatalogDirectory {
  /** Current shared catalog value and load lifecycle. */
  readonly store: SnapshotStore<ModelCatalogState> = createSnapshotStore({
    value: null,
    status: 'idle',
    error: null,
  })

  private readonly reasoning = new Map<string, ModelProviderGroup['models'][number]['reasoning']>()

  /**
   * Read the last advertised reasoning metadata, including unavailable models.
   * @param selection - provider and model whose effort is displayed.
   * @returns reasoning metadata observed during this Host generation.
   */
  reasoningFor(selection: ModelSelection): ModelProviderGroup['models'][number]['reasoning'] {
    return this.reasoning.get(JSON.stringify([selection.provider, selection.model]))
  }

  private generation = 0
  private inflight: Promise<ModelCatalog> | undefined
  /** Readers follow the latest request even if an invalidation supersedes their own. */
  private pending: PromiseWithResolvers<ModelCatalogState> | undefined
  private reloadScheduled = false
  private readonly modelsRemote: Pick<ClientContext['remote']['models'], 'catalog'>

  /**
   * @param ctx - the providing plugin's context, whose `remote:models`
   * namespace carries the Host-generation catalog.
   */
  constructor(ctx: ClientContext) {
    this.modelsRemote = ctx.remote.models
  }

  /**
   * Return the current generation's catalog, sharing its one in-flight load.
   * @returns the loaded global catalog.
   */
  load(): Promise<ModelCatalog> {
    const state = this.store.getSnapshot()
    if (state.status === 'ready' && state.value !== null) return Promise.resolve(state.value)
    if (this.inflight !== undefined) return this.inflight
    const generation = this.generation
    const operation = this.modelsRemote.catalog().then((response) => {
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
      if (generation === this.generation) {
        for (const group of response.value.groups) {
          for (const model of group.models) {
            this.reasoning.set(JSON.stringify([group.id, model.id]), model.reasoning)
          }
        }
        this.store.set({ value: response.value, status: 'ready', error: null })
      }
      return response.value
    }).catch((error: unknown) => {
      if (generation === this.generation) {
        this.store.update((draft) => {
          draft.status = 'error'
          draft.error = error instanceof Error ? error.message : String(error)
        })
      }
      throw error
    }).finally(() => {
      if (generation !== this.generation || this.inflight !== operation) return
      this.inflight = undefined
      this.pending?.resolve(this.store.getSnapshot())
      this.pending = undefined
    })
    // A subscriber can open a selector synchronously when loading starts.
    this.inflight = operation
    this.pending ??= Promise.withResolvers<ModelCatalogState>()
    this.store.update((draft) => {
      draft.status = 'loading'
      draft.error = null
    })
    return operation
  }

  /**
   * Join the current read without retrying a failed catalog or invalidating a ready one.
   * @returns The latest settled snapshot, including any discovery error.
   */
  read(): Promise<ModelCatalogState> {
    if (this.store.getSnapshot().status === 'idle') {
      void this.load().catch(() => { /* the selector exposes the shared error */ })
    }
    return this.pending?.promise ?? Promise.resolve(this.store.getSnapshot())
  }

  /**
   * Retire the old request before starting a replacement.
   * @param clear - whether values from the previous Host generation must be hidden.
   */
  private invalidate(clear = false): void {
    this.generation += 1
    this.inflight = undefined
    const prev = this.store.getSnapshot()
    const value = clear ? null : prev.value
    // A refresh volley republishes nothing when the state is already idle.
    if (prev.status === 'idle' && prev.value === value && prev.error === null) return
    this.store.set({ value, status: 'idle', error: null })
  }

  /**
   * Coalesced reload: a volley of refresh events collapses into ONE RPC on the
   * microtask boundary. Skips the reload if a synchronous load/reset already moved
   * the store out of `idle`.
   */
  private scheduleReload(): void {
    if (this.reloadScheduled) return
    this.reloadScheduled = true
    queueMicrotask(() => {
      this.reloadScheduled = false
      if (this.store.getSnapshot().status === 'idle') {
        void this.load().catch(() => { /* the selector exposes the shared error */ })
      }
    })
  }

  /**
   * Invalidate and reload the catalog after a Host-side model input changes.
   * Multiple calls in the same synchronous turn coalesce into one RPC.
   * @returns Settlement after the latest read publishes its catalog or error.
   */
  async refresh(): Promise<void> {
    this.pending ??= Promise.withResolvers<ModelCatalogState>()
    const pending = this.pending.promise
    this.invalidate()
    this.scheduleReload()
    await pending
  }

  /** Clear Host-specific values and load the replacement Host generation. */
  resetGeneration(): void {
    this.reasoning.clear()
    this.invalidate(true)
    void this.read()
  }
}
