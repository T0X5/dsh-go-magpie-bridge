import { describe, inspectBridge, summarize, summarizeSessions, syncBridge, syncSessions } from './bridge.js'
import { watch } from 'node:fs'

/** Cordis plugin name; must match package.json and cordis.patch.yml. */
export const name = 'dsh-magpie-bridge'

const ACTION_ID = 'resync'

/** Host routes used by the web client half (Connection owner-only fence). */
export const STATUS_PATH = '/api/magpie-bridge/status'
export const RESYNC_PATH = '/api/magpie-bridge/resync'

function errorText(error) {
  return String(error?.message ?? error).split('\n')[0]
}

function wantsChinese(value) {
  const locale = String(value ?? '').trim().toLowerCase()
  return locale === '' || locale.startsWith('zh')
}

async function readJson(request) {
  try {
    const text = await request.text()
    return text ? JSON.parse(text) : {}
  } catch {
    return {}
  }
}

/** GET /api/magpie-bridge/status — read-only bridge link status. */
export async function handleStatus(request, options = {}) {
  try {
    return Response.json({ ok: true, status: inspectBridge(options) })
  } catch (error) {
    return Response.json({ ok: false, error: errorText(error) }, { status: 500 })
  }
}

/** POST /api/magpie-bridge/resync — same work as the native "resync" action. */
export async function handleResync(request, options = {}) {
  const payload = await readJson(request)
  const locale = payload?.locale ?? new URL(request.url).searchParams.get('locale')
  const zh = wantsChinese(locale)
  try {
    const result = syncBridge(options)
    void syncSessions(options).catch(() => {})
    return Response.json({ ok: true, message: describe(result, zh), result })
  } catch (error) {
    const message = zh ? `接桥失败：${errorText(error)}` : `Bridge failed: ${errorText(error)}`
    return Response.json({ ok: false, message }, { status: 500 })
  }
}

export function apply(ctx) {
  let kickSessions = () => {}

  ctx.inject(['dshGo'], (host) => {
    host.dshGo.on(ACTION_ID, (scope, event) => {
      const zh = wantsChinese(event?.locale)
      try {
        const result = syncBridge()
        kickSessions()
        return { toast: describe(result, zh) }
      } catch (error) {
        return { toast: zh ? `接桥失败：${errorText(error)}` : `Bridge failed: ${errorText(error)}` }
      }
    })
  })

  // Web client half: the routes live behind the Connection owner fence, so
  // only the local owner (or an authenticated remote owner) can call them.
  ctx.inject(['connection'], (scope) => {
    scope.effect(
      () =>
        scope.connection.fetch.register({
          path: STATUS_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: (request) => handleStatus(request),
        }),
      'dsh-magpie-bridge: status route',
    )
    scope.effect(
      () =>
        scope.connection.fetch.register({
          path: RESYNC_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: (request) => handleResync(request),
        }),
      'dsh-magpie-bridge: resync route',
    )
  })

  // Runs on every engine start. On non-DSH-Go hosts no bridge exists, so this
  // only clears links owned by Magpie and never touches unrelated files.
  try {
    const result = syncBridge()
    if (result.changed) ctx.logger?.info?.(`[magpie-bridge] ${summarize(result)}`)
    else if (result.skipped.length > 0) ctx.logger?.warn?.(`[magpie-bridge] ${summarize(result)}`)
  } catch (error) {
    ctx.logger?.warn?.(`[magpie-bridge] startup sync failed: ${errorText(error)}`)
  }

  // Magpie's Sessions page reads DSH sessions from its DSH_HOME (the bridge
  // home). The engine owns the real sessions, so keep a one-way mirror there:
  // once at startup, then on a timer while the engine is alive. The timer is
  // safe alongside another process (the mirror takes a directory lock).
  if (typeof ctx.effect === 'function') ctx.effect(() => {
    let stopped = false
    let running = false
    let pending = false
    let kickTimer = 0
    let watchers = []
    let watchedKey = ''
    const every = Math.max(2000, Number(process.env.MAGPIE_BRIDGE_SESSIONS_EVERY_MS) || 15000)
    const closeWatchers = () => {
      for (const watcher of watchers) {
        try { watcher.close() } catch {}
      }
      watchers = []
    }
    let kick = () => {}
    const watchDirs = (dirs) => {
      if (!Array.isArray(dirs) || dirs.length === 0) return
      const key = [...dirs].sort().join('\n')
      if (key === watchedKey) return
      closeWatchers()
      watchedKey = key
      for (const dir of dirs) {
        try {
          const watcher = watch(dir, { persistent: false }, () => kick())
          watcher.on('error', () => {})
          watchers.push(watcher)
        } catch {
          // A missing/unwatchable directory still has the timer below.
        }
      }
    }
    const run = async () => {
      if (stopped) return
      if (running) {
        pending = true
        return
      }
      running = true
      try {
        const result = await syncSessions()
        if (result.watchDirs.length > 0) watchDirs(result.watchDirs)
        if (result.copied > 0 || result.appended > 0 || result.removed > 0) {
          ctx.logger?.info?.(`[magpie-bridge] sessions: ${summarizeSessions(result)}`)
        }
        if (result.errors.length > 0) {
          ctx.logger?.warn?.(`[magpie-bridge] sessions: ${summarizeSessions(result)}`)
        }
      } catch (error) {
        ctx.logger?.warn?.(`[magpie-bridge] session mirror failed: ${errorText(error)}`)
      } finally {
        running = false
        if (pending && !stopped) {
          pending = false
          kick()
        }
      }
    }
    kick = () => {
      if (stopped || kickTimer) return
      kickTimer = setTimeout(() => {
        kickTimer = 0
        void run()
      }, 180)
      kickTimer.unref?.()
    }
    kickSessions = kick
    void run()
    const timer = setInterval(run, every)
    timer.unref?.()
    return () => {
      stopped = true
      kickSessions = () => {}
      clearInterval(timer)
      if (kickTimer) clearTimeout(kickTimer)
      closeWatchers()
    }
  }, 'dsh-magpie-bridge: session mirror')
}
