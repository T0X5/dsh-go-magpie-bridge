import {
  createReadStream,
  createWriteStream,
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** Shared storage root as seen inside the DSH Go guest. */
export const STORAGE_GUEST = '/sdcard'

/**
 * Bridge directories on shared storage, in preference order: the stable
 * Magpie channel wins when both channels left a bridge behind, and the
 * Magpie Debug channel is the fallback.
 */
export const BRIDGE_DIRS = [
  'Download/Magpie/dsh-go-home',
  'Download/Magpie-debug/dsh-go-home',
]

function entriesFor(homeDir, dshHome) {
  return [
    {
      id: 'skills',
      label: '~/.agents/skills',
      root: homeDir,
      rel: '.agents/skills',
      bridgeName: 'skills',
      directory: true,
    },
    {
      id: 'agents',
      label: '~/.agents/AGENTS.md',
      root: homeDir,
      rel: '.agents/AGENTS.md',
      bridgeName: 'AGENTS.md',
      directory: false,
    },
    {
      id: 'patch',
      label: '~/.dsh/cordis.patch.yml',
      root: dshHome,
      rel: 'cordis.patch.yml',
      bridgeName: 'dsh-home.patch.yml',
      directory: false,
    },
  ]
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isOwnedTarget(target, guestStorageRoot) {
  return BRIDGE_DIRS.some((rel) => target.startsWith(`${guestStorageRoot}/${rel}/`))
}

/**
 * Resolves an entry inside its root without walking through symlinked parent
 * directories. Missing parents are created only when asked.
 */
function destination(entry, createParents) {
  const root = resolve(entry.root)
  let rootStat
  try {
    rootStat = lstatSync(root)
  } catch (error) {
    if (error?.code !== 'ENOENT' || !createParents) return null
    try {
      mkdirSync(root, { recursive: true })
    } catch {
      return null
    }
  }
  if (rootStat !== undefined && (!rootStat.isDirectory() || rootStat.isSymbolicLink())) return null

  const target = resolve(root, entry.rel)
  const rel = relative(root, target)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null

  const segments = rel.split(sep)
  let current = root
  for (let i = 0; i < segments.length - 1; i++) {
    current = join(current, segments[i])
    let part
    try {
      part = lstatSync(current)
    } catch (error) {
      if (error?.code !== 'ENOENT' || !createParents) return null
      try {
        mkdirSync(current)
      } catch {
        return null
      }
      continue
    }
    if (part.isSymbolicLink() || !part.isDirectory()) return null
  }
  return join(current, segments[segments.length - 1])
}

function ensureLink(entry, target, guestStorageRoot) {
  const path = destination(entry, true)
  if (path === null) return 'skipped'
  try {
    const stat = lstatSync(path)
    if (!stat.isSymbolicLink()) return 'skipped'
    const current = readlinkSync(path)
    if (current === target) return 'unchanged'
    if (!isOwnedTarget(current, guestStorageRoot)) return 'skipped'
    unlinkSync(path)
  } catch (error) {
    if (error?.code !== 'ENOENT') return 'skipped'
  }
  try {
    symlinkSync(target, path, entry.directory ? 'dir' : 'file')
    return 'linked'
  } catch {
    return 'skipped'
  }
}

function removeOwned(entry, guestStorageRoot) {
  const path = destination(entry, false)
  if (path === null) return 'unchanged'
  try {
    const stat = lstatSync(path)
    if (!stat.isSymbolicLink()) return 'unchanged'
    const current = readlinkSync(path)
    if (!isOwnedTarget(current, guestStorageRoot)) return 'unchanged'
    unlinkSync(path)
    return 'removed'
  } catch {
    return 'unchanged'
  }
}

function pickBridge(storageRoot, entries) {
  if (!isDirectory(storageRoot)) return null
  for (const rel of BRIDGE_DIRS) {
    const dir = join(storageRoot, rel)
    if (!isDirectory(dir)) continue
    const hasSource = entries.some((entry) => {
      const source = join(dir, entry.bridgeName)
      return entry.directory ? isDirectory(source) : isFile(source)
    })
    if (hasSource) return rel
  }
  return null
}

/**
 * Makes the DSH Go bridge links match the Magpie bridge found on shared
 * storage. Only links owned by Magpie are created or removed: an existing
 * file, directory or foreign symlink at a destination is left untouched, and
 * a symlinked parent directory is never written through.
 *
 * @param {object} [options]
 * @param {string} [options.homeDir] DSH Go home (`~`).
 * @param {string} [options.dshHome] DSH home (`$DSH_HOME`, default `~/.dsh`).
 * @param {string} [options.storageRoot] Host path where shared storage is mounted.
 * @param {string} [options.guestStorageRoot] Guest path used as the symlink target.
 */
export function syncBridge(options = {}) {
  const homeDir = options.homeDir ?? homedir()
  const dshHome = options.dshHome ?? process.env.DSH_HOME ?? join(homeDir, '.dsh')
  const storageRoot = options.storageRoot ?? STORAGE_GUEST
  const guestStorageRoot = options.guestStorageRoot ?? STORAGE_GUEST
  const entries = entriesFor(homeDir, dshHome)
  const bridge = pickBridge(storageRoot, entries)
  const linked = []
  const removed = []
  const skipped = []
  const unchanged = []

  for (const entry of entries) {
    if (bridge === null) {
      if (removeOwned(entry, guestStorageRoot) === 'removed') removed.push(entry.label)
      continue
    }
    const source = join(storageRoot, bridge, entry.bridgeName)
    const present = entry.directory ? isDirectory(source) : isFile(source)
    if (!present) {
      if (removeOwned(entry, guestStorageRoot) === 'removed') removed.push(entry.label)
      continue
    }
    const target = `${guestStorageRoot}/${bridge}/${entry.bridgeName}`
    const outcome = ensureLink(entry, target, guestStorageRoot)
    if (outcome === 'linked') linked.push(entry.label)
    else if (outcome === 'unchanged') unchanged.push(entry.label)
    else skipped.push(entry.label)
  }

  return {
    bridge,
    linked,
    removed,
    skipped,
    unchanged,
    get changed() {
      return linked.length > 0 || removed.length > 0
    },
  }
}

function parentBlocked(entry) {
  const root = resolve(entry.root)
  try {
    const stat = lstatSync(root)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return true
  } catch {
    return false
  }
  const segments = entry.rel.split(/[\\/]/)
  let current = root
  for (let i = 0; i < segments.length - 1; i++) {
    current = join(current, segments[i])
    try {
      const stat = lstatSync(current)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return true
    } catch {
      return false
    }
  }
  return false
}

/**
 * Read-only view of the bridge links for the web plugin page. It never
 * creates, replaces or removes anything.
 *
 * Each entry reports one of:
 * - `linked`: owned symlink to the current bridge source, which exists.
 * - `missing`: destination absent (resync links it when the source exists).
 * - `stale`: owned symlink that points elsewhere or whose source is gone.
 * - `blocked`: real file/directory, foreign symlink, or non-directory parent.
 *
 * @param {object} [options] Same options as {@link syncBridge}.
 */
export function inspectBridge(options = {}) {
  const homeDir = options.homeDir ?? homedir()
  const dshHome = options.dshHome ?? process.env.DSH_HOME ?? join(homeDir, '.dsh')
  const storageRoot = options.storageRoot ?? STORAGE_GUEST
  const guestStorageRoot = options.guestStorageRoot ?? STORAGE_GUEST
  const entries = entriesFor(homeDir, dshHome)
  const bridge = pickBridge(storageRoot, entries)
  return {
    bridge,
    entries: entries.map((entry) => {
      const target = bridge === null ? null : `${guestStorageRoot}/${bridge}/${entry.bridgeName}`
      const source = bridge === null ? null : join(storageRoot, bridge, entry.bridgeName)
      const available = source !== null && (entry.directory ? isDirectory(source) : isFile(source))
      const path = destination(entry, false)
      let state
      if (path === null) {
        state = parentBlocked(entry) ? 'blocked' : 'missing'
      } else {
        try {
          const stat = lstatSync(path)
          if (!stat.isSymbolicLink()) {
            state = 'blocked'
          } else {
            const current = readlinkSync(path)
            if (current === target && available) state = 'linked'
            else if (isOwnedTarget(current, guestStorageRoot)) state = 'stale'
            else state = 'blocked'
          }
        } catch (error) {
          state = error?.code === 'ENOENT' ? 'missing' : 'blocked'
        }
      }
      return { id: entry.id, label: entry.label, state, target, available }
    }),
  }
}

/** English one-line log summary for startup diagnostics. */
export function summarize(result) {
  const parts = []
  if (result.bridge !== null) parts.push(`bridge ${result.bridge}`)
  if (result.linked.length > 0) parts.push(`linked ${result.linked.join(', ')}`)
  if (result.removed.length > 0) parts.push(`removed ${result.removed.join(', ')}`)
  if (result.skipped.length > 0) parts.push(`kept ${result.skipped.join(', ')}`)
  if (parts.length === 0) parts.push(result.bridge === null ? 'no bridge found' : 'up to date')
  return parts.join('; ')
}

/** User-facing message for the native "resync" action. */
export function describe(result, zh) {
  if (result.bridge === null) {
    if (result.removed.length > 0) {
      return zh ? '未找到 Magpie 桥接目录，已移除失效链接' : 'Magpie bridge missing; removed stale links'
    }
    return zh ? '未找到 Magpie 桥接目录，请先启动 Magpie 服务' : 'Magpie bridge not found; start Magpie first'
  }
  const kept = result.skipped.length > 0
    ? (zh ? `；保留了 ${result.skipped.length} 处原有文件或链接` : `; kept ${result.skipped.length} existing item(s)`)
    : ''
  if (result.linked.length > 0) {
    return zh
      ? `已建立 ${result.linked.length} 个桥接链接${kept}；MCP 中枢需重启引擎后生效`
      : `Linked ${result.linked.length} bridge path(s)${kept}; restart the engine for the MCP hub`
  }
  if (result.removed.length > 0) {
    return zh ? `已清理 ${result.removed.length} 个失效链接${kept}` : `Removed ${result.removed.length} stale link(s)${kept}`
  }
  if (result.skipped.length > 0) {
    return zh
      ? `桥接已存在；保留了 ${result.skipped.length} 处原有文件或链接`
      : `Bridge exists; kept ${result.skipped.length} existing item(s)`
  }
  return zh ? 'Magpie 桥接已就绪' : 'Magpie bridge is ready'
}


// ---------------------------------------------------------------------------
// DSH Go sessions -> Magpie bridge home
//
// Magpie's DSH reader looks in `$DSH_HOME/sessions/<project>/<session>/`.
// In the Android app `DSH_HOME` is the bridge home on shared storage, so the
// DSH Go engine (which owns the real sessions in its private DSH home) keeps a
// one-way, append-aware mirror there. Only the user's sessions are mirrored:
// `session-*` conversations and their UUID-named subagents; the mnemon
// plugin's internal `mnemon-*` sessions are left out.

const SESSION_FILE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SESSION_LOCK = '.magpie-bridge-sessions.lock'
const SESSION_STATE = '.magpie-bridge-sessions.json'

function wantedSession(name) {
  return name.startsWith('session-') || SESSION_ID.test(name)
}

function sessionStatePath(bridgeDir) {
  return join(bridgeDir, SESSION_STATE)
}

function acquireSessionLock(bridgeDir) {
  const dir = join(bridgeDir, SESSION_LOCK)
  try {
    mkdirSync(dir)
    return dir
  } catch (error) {
    if (error?.code !== 'EEXIST') return null
    try {
      const st = statSync(dir)
      // A crashed sync must not block forever; real syncs are minutes at most.
      if (Date.now() - st.mtimeMs > 30 * 60 * 1000) {
        rmSync(dir, { recursive: true, force: true })
        mkdirSync(dir)
        return dir
      }
    } catch {
      // let the next interval try again
    }
    return null
  }
}

async function readSessionState(file) {
  try {
    const state = JSON.parse(await readFile(file, 'utf8'))
    if (state?.version === 1 && state.files && typeof state.files === 'object') return state
  } catch {
    // first run, or an unreadable state: fall back to size/inode checks
  }
  return { version: 1, files: {} }
}

async function writeSessionState(file, state) {
  const tmp = `${file}.tmp-${process.pid}`
  try {
    await writeFile(tmp, JSON.stringify(state))
    await rename(tmp, file)
  } catch {
    try {
      await rm(tmp, { force: true })
    } catch {
      // best effort
    }
  }
}

async function writeFileAtomic(from, to) {
  const tmp = `${to}.magpie-tmp-${process.pid}`
  try {
    await copyFile(from, tmp)
    await rename(tmp, to)
  } finally {
    try {
      await rm(tmp, { force: true })
    } catch {
      // best effort
    }
  }
}

async function appendFileFrom(from, to, offset, end) {
  await pipeline(
    createReadStream(from, { start: offset, end: end - 1 }),
    createWriteStream(to, { flags: 'a' }),
  )
}

async function latestSessionFile(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  let best = null
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const match = SESSION_FILE.exec(entry.name)
    if (match === null) continue
    let st
    try {
      st = await stat(join(dir, entry.name))
    } catch {
      continue
    }
    const candidate = {
      name: entry.name,
      gen: Number(match[1] ?? 0),
      mtimeMs: st.mtimeMs,
      size: st.size,
    }
    if (
      best === null ||
      candidate.gen > best.gen ||
      (candidate.gen === best.gen && candidate.mtimeMs > best.mtimeMs)
    ) {
      best = candidate
    }
  }
  return best
}

async function listSessionProjects(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  const projects = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue
    projects.push(entry.name)
  }
  return projects
}

async function syncSessionFile(source, target, stateEntry) {
  let srcStat
  try {
    srcStat = await stat(source)
  } catch {
    return { outcome: 'missing' }
  }
  let dstStat = null
  try {
    dstStat = await stat(target)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  const known = stateEntry && stateEntry.ino === srcStat.ino
  if (dstStat === null || !dstStat.isFile()) {
    await mkdir(dirname(target), { recursive: true })
    await writeFileAtomic(source, target)
    const after = await stat(target)
    return { outcome: 'copied', state: { ino: srcStat.ino, size: after.size, mtimeMs: srcStat.mtimeMs } }
  }

  if (dstStat.size === srcStat.size) {
    if (!stateEntry || (known && stateEntry.size === srcStat.size && stateEntry.mtimeMs === srcStat.mtimeMs)) {
      return { outcome: 'unchanged', state: stateEntry ?? { ino: srcStat.ino, size: srcStat.size, mtimeMs: srcStat.mtimeMs } }
    }
    // Same length but the source was rewritten (or the state is unknown):
    // a full copy is the only safe answer.
    await writeFileAtomic(source, target)
    const after = await stat(target)
    return { outcome: 'copied', state: { ino: srcStat.ino, size: after.size, mtimeMs: srcStat.mtimeMs } }
  }

  if (dstStat.size < srcStat.size && (known || !stateEntry)) {
    // Session files are append-only zstd frames; copy only the new tail.
    await appendFileFrom(source, target, dstStat.size, srcStat.size)
    const after = await stat(target)
    return { outcome: 'appended', state: { ino: srcStat.ino, size: after.size, mtimeMs: srcStat.mtimeMs } }
  }

  // Source shrank or was replaced by a different file.
  await writeFileAtomic(source, target)
  const after = await stat(target)
  return { outcome: 'copied', state: { ino: srcStat.ino, size: after.size, mtimeMs: srcStat.mtimeMs } }
}

/**
 * Mirrors the DSH Go home's real sessions into the Magpie bridge home so the
 * Magpie Sessions page can read them. Incremental: session files are zstd
 * frames appended a batch at a time, so only the new tail is copied. Safe to
 * call repeatedly; a directory lock keeps the engine's timer and a manual
 * resync from writing the same file at once.
 *
 * @param {object} [options] Same options as {@link syncBridge}.
 */
export async function syncSessions(options = {}) {
  const homeDir = options.homeDir ?? homedir()
  const dshHome = options.dshHome ?? process.env.DSH_HOME ?? join(homeDir, '.dsh')
  const storageRoot = options.storageRoot ?? STORAGE_GUEST
  const entries = entriesFor(homeDir, dshHome)
  const bridge = options.bridge ?? pickBridge(storageRoot, entries)
  const result = {
    bridge,
    copied: 0,
    appended: 0,
    removed: 0,
    unchanged: 0,
    busy: false,
    errors: [],
    watchDirs: [],
  }
  if (bridge === null) return result

  const sourceRoot = join(dshHome, 'sessions')
  const bridgeDir = join(storageRoot, bridge)
  const targetRoot = join(bridgeDir, 'sessions')
  const projects = await listSessionProjects(sourceRoot)
  if (projects === null) {
    // The engine may still be starting; keep the previous mirror untouched.
    return result
  }

  let lock
  try {
    await mkdir(bridgeDir, { recursive: true })
    lock = acquireSessionLock(bridgeDir)
  } catch (error) {
    result.errors.push(`lock: ${error?.message ?? error}`)
    return result
  }
  if (lock === null) {
    result.busy = true
    return result
  }

  const stateFile = sessionStatePath(bridgeDir)
  const state = await readSessionState(stateFile)
  let stateChanged = false

  try {
    await mkdir(targetRoot, { recursive: true })
    const desiredSessions = new Map()
    const desiredFiles = new Map()
    const jobs = []

    for (const project of projects) {
      const projectDir = join(sourceRoot, project)
      let sessions
      try {
        sessions = await readdir(projectDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const session of sessions) {
        if (!session.isDirectory() || !wantedSession(session.name)) continue
        const sessionDir = join(projectDir, session.name)
        const latest = await latestSessionFile(sessionDir)
        if (latest === null) continue
        const sessionKey = `${project}/${session.name}`
        const fileKey = `${sessionKey}/${latest.name}`
        desiredSessions.set(sessionKey, latest.name)
        desiredFiles.set(fileKey, {
          source: join(sessionDir, latest.name),
          target: join(targetRoot, project, session.name, latest.name),
          size: latest.size,
        })
        jobs.push({ key: fileKey, ...desiredFiles.get(fileKey) })
      }
    }

    jobs.sort((a, b) => a.size - b.size)
    // Directories the engine should watch for near-real-time updates: the
    // source root and project dirs catch new sessions; each wanted session
    // dir catches zstd frames appended to its current log. Internal sessions
    // are deliberately left out so watching stays cheap.
    const watchDirs = new Set([sourceRoot])
    for (const project of projects) watchDirs.add(join(sourceRoot, project))
    for (const job of jobs) watchDirs.add(dirname(job.source))
    result.watchDirs = [...watchDirs]
    for (const job of jobs) {
      try {
        const out = await syncSessionFile(job.source, job.target, state.files[job.key])
        if (out.outcome === 'copied') result.copied += 1
        else if (out.outcome === 'appended') result.appended += 1
        else if (out.outcome === 'unchanged') result.unchanged += 1
        if (out.state) {
          const prev = state.files[job.key]
          if (
            !prev ||
            prev.ino !== out.state.ino ||
            prev.size !== out.state.size ||
            prev.mtimeMs !== out.state.mtimeMs
          ) {
            state.files[job.key] = out.state
            stateChanged = true
          }
        }
      } catch (error) {
        result.errors.push(`${job.key}: ${error?.message ?? error}`)
      }
    }

    // Drop mirror entries whose source session is gone; only own names are
    // touched so unrelated files in the bridge home stay safe.
    for (const entry of await readdir(targetRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const destProject = join(targetRoot, entry.name)
      let destSessions
      try {
        destSessions = await readdir(destProject, { withFileTypes: true })
      } catch {
        continue
      }
      for (const session of destSessions) {
        if (!session.isDirectory() || !wantedSession(session.name)) continue
        const sessionKey = `${entry.name}/${session.name}`
        if (!desiredSessions.has(sessionKey)) {
          await rm(join(destProject, session.name), { recursive: true, force: true })
          result.removed += 1
          for (const key of Object.keys(state.files)) {
            if (key.startsWith(`${sessionKey}/`)) {
              delete state.files[key]
              stateChanged = true
            }
          }
          continue
        }
        const wantedFile = desiredSessions.get(sessionKey)
        const destSessionDir = join(destProject, session.name)
        for (const file of await readdir(destSessionDir, { withFileTypes: true })) {
          if (!file.isFile() || !SESSION_FILE.test(file.name) || file.name === wantedFile) continue
          await rm(join(destSessionDir, file.name), { force: true })
          result.removed += 1
          const key = `${sessionKey}/${file.name}`
          if (state.files[key]) {
            delete state.files[key]
            stateChanged = true
          }
        }
      }
    }

    for (const key of Object.keys(state.files)) {
      if (!desiredFiles.has(key)) {
        delete state.files[key]
        stateChanged = true
      }
    }
  } catch (error) {
    result.errors.push(error?.message ?? String(error))
  } finally {
    if (stateChanged) await writeSessionState(stateFile, state)
    try {
      rmSync(lock, { recursive: true, force: true })
    } catch {
      // lock will expire on its own
    }
  }
  return result
}

/** English one-line summary for the session mirror log. */
export function summarizeSessions(result) {
  const parts = []
  if (result.copied > 0) parts.push(`${result.copied} copied`)
  if (result.appended > 0) parts.push(`${result.appended} updated`)
  if (result.removed > 0) parts.push(`${result.removed} removed`)
  if (result.unchanged > 0) parts.push(`${result.unchanged} unchanged`)
  if (result.errors.length > 0) parts.push(`${result.errors.length} error(s)`)
  return parts.join(', ') || (result.busy ? 'busy' : 'up to date')
}
