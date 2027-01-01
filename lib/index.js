import { describe, inspectBridge, summarize, syncBridge } from './bridge.js'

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
    return Response.json({ ok: true, message: describe(result, zh), result })
  } catch (error) {
    const message = zh ? `接桥失败：${errorText(error)}` : `Bridge failed: ${errorText(error)}`
    return Response.json({ ok: false, message }, { status: 500 })
  }
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (host) => {
    host.dshGo.on(ACTION_ID, (scope, event) => {
      const zh = wantsChinese(event?.locale)
      try {
        return { toast: describe(syncBridge(), zh) }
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
}
