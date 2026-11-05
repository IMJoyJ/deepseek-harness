/**
 * Sync the temporary sibling before renaming it over the target and sync the parent directory afterward on
 * POSIX. Each unit write intentionally replaces the previous version. Transient Windows rename interference
 * is retried on a bounded backoff.
 * @see [Observable behavior](../README.md#observable-behavior)
 * @module @deepseek-ai/dsh-storage-json/src/atomic
 */

import { open, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** Windows rename failures caused by transient third-party holds (antivirus, indexer). */
const WINDOWS_TRANSIENT_RENAME_ERRORS: ReadonlySet<string> = new Set(['EACCES', 'EBUSY', 'EPERM'])
const WINDOWS_RENAME_RETRY_INITIAL_MS = 20
const WINDOWS_RENAME_RETRY_MAX_MS = 200
const WINDOWS_RENAME_RETRY_LIMIT = 8

/** Whether Windows reported temporary interference with an atomic replacement. */
function isTransientWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32') return false
  return WINDOWS_TRANSIENT_RENAME_ERRORS.has((error as NodeJS.ErrnoException | null)?.code ?? '')
}

/**
 * Rename the temp file over the target, retrying transient Windows
 * interference with exponential backoff; other failures propagate at once.
 * @param tmp - Same-directory temp file holding the complete new content.
 * @param path - Absolute target file path receiving the content.
 */
async function renameAtomicTemp(tmp: string, path: string): Promise<void> {
  let delay = WINDOWS_RENAME_RETRY_INITIAL_MS
  for (let retries = 0;; retries += 1) {
    try {
      await rename(tmp, path)
      return
    } catch (error) {
      if (!isTransientWindowsRenameError(error)) throw error
      if (retries >= WINDOWS_RENAME_RETRY_LIMIT) throw error
      if ((await stat(path).catch(() => undefined))?.isDirectory()) throw error
    }
    await new Promise(resolve => setTimeout(resolve, delay))
    delay = Math.min(delay * 2, WINDOWS_RENAME_RETRY_MAX_MS)
  }
}

/**
 * Durably replace `path` with `data`. Transient Windows rename interference
 * (`EACCES`, `EBUSY`, `EPERM`) is retried with exponential backoff (20ms
 * initial, 200ms cap, 8 retries); every other failure propagates at once.
 * @param path - Absolute target file path.
 * @param data - Full new file content.
 * @returns resolution after the replacement is crash-durable.
 */
export async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = join(dirname(path), `.${randomUUID()}.tmp`)
  try {
    const handle = await open(tmp, 'wx', 0o600)
    try {
      await handle.writeFile(data, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameAtomicTemp(tmp, path)
    await fsyncDirectory(dirname(path))
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

/**
 * Persist directory-entry changes on POSIX; skip this unsupported operation on Windows.
 * @param path - Absolute directory path.
 * @returns resolution after the directory is synced, or immediately on Windows.
 */
/* v8 ignore start -- Windows rejects O_RDONLY directory opens; POSIX coverage exercises this. */
export async function fsyncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
/* v8 ignore stop */
