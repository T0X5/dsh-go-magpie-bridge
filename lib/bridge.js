import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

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
