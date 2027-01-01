import { describe, summarize, syncBridge } from './bridge.js'

/** Cordis plugin name; must match package.json and cordis.patch.yml. */
export const name = 'dsh-magpie-bridge'

const ACTION_ID = 'resync'

function errorText(error) {
  return String(error?.message ?? error).split('\n')[0]
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (host) => {
    host.dshGo.on(ACTION_ID, (scope, event) => {
      const zh = !String(event?.locale ?? '').startsWith('en')
      try {
        return { toast: describe(syncBridge(), zh) }
      } catch (error) {
        return { toast: zh ? `接桥失败：${errorText(error)}` : `Bridge failed: ${errorText(error)}` }
      }
    })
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
