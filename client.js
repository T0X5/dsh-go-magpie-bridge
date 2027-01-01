/* global window, document, fetch */
/**
 * dsh-magpie-bridge — 浏览器半侧。
 *
 * 1) conversation.input.left：输入框旁的「重建桥接」按钮
 * 2) plugins.detail.actions：插件详情页顶部的「重建桥接」按钮
 * 3) plugins.detail.section：插件详情页的桥接状态区块（只读检查 + 重建）
 *
 * 宿主半侧在 lib/index.js 提供 /api/magpie-bridge/status 与
 * /api/magpie-bridge/resync 两条路由（Connection 仅限 owner 访问）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-magpie-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    // 结果提示通过 portal 挂到 body，避免被输入框所在容器的 overflow 裁切；
    // 宿主没有提供 react-dom 时退回原地渲染。
    let portalToBody
    try {
      const dom = require('react-dom')
      const portal = dom?.createPortal ?? dom?.default?.createPortal
      if (typeof portal === 'function') portalToBody = (node) => portal(node, document.body)
    } catch {
      portalToBody = undefined
    }
    const NS = 'dsh-magpie-bridge'
    const PKG = 'dsh-magpie-bridge'
    const STATUS_API = '/api/magpie-bridge/status'
    const RESYNC_API = '/api/magpie-bridge/resync'
    const NOTICE_MS = 9000

    const DICTIONARIES = {
      zh: {
        relink: '重建桥接',
        relinking: '正在重建…',
        resyncHint: '重新检查并补齐 Magpie 桥接链接（skills / AGENTS.md / cordis.patch.yml）',
        failed: '重建失败，请查看引擎日志',
        sectionTitle: 'Magpie 桥接',
        sectionDesc:
          '让 DSH Go 使用 Magpie 的资源库（指令 / 技能）与 MCP 中枢。每次引擎启动会自动接桥，也可以在这里手动重建。',
        loading: '正在检查桥接状态…',
        statusFailed: '读取桥接状态失败',
        bridgeLabel: '桥接目录',
        bridgeMissing: '未找到 Magpie 桥接目录，请先启动 Magpie 服务',
        stateLinked: '已链接',
        stateMissing: '未链接',
        stateStale: '需更新',
        stateBlocked: '已占用',
        linkNote: 'Magpie 桥接已就绪',
      },
      en: {
        relink: 'Relink',
        relinking: 'Relinking…',
        resyncHint: 'Re-check and restore the Magpie bridge links (skills / AGENTS.md / cordis.patch.yml)',
        failed: 'Relink failed; check the engine log',
        sectionTitle: 'Magpie Bridge',
        sectionDesc:
          'Connects DSH Go to the Magpie library (instructions / skills) and MCP hub. Links are synced on every engine start and can be rebuilt here.',
        loading: 'Checking bridge status…',
        statusFailed: 'Could not read the bridge status',
        bridgeLabel: 'Bridge folder',
        bridgeMissing: 'Magpie bridge not found; start Magpie first',
        stateLinked: 'Linked',
        stateMissing: 'Missing',
        stateStale: 'Needs update',
        stateBlocked: 'Occupied',
        linkNote: 'Magpie bridge is ready',
      },
    }

    const tokens = {
      text: 'var(--dsw-alias-label-primary, currentColor)',
      secondary: 'var(--dsw-alias-label-secondary, currentColor)',
      tertiary: 'var(--dsw-alias-label-tertiary, currentColor)',
      caption: 'var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, currentColor))',
      border: 'var(--dsw-alias-border-l3, rgba(127,127,127,.45))',
      cardFill: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-interactive-bg-secondary, transparent))',
      cardStroke: 'var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1, transparent))',
      success: 'var(--dsw-alias-state-success-primary, #2ea043)',
      warning: 'var(--dsw-alias-state-warning-primary, #d97706)',
      error: 'var(--dsw-alias-state-error-primary, #e5534b)',
      toastBg: 'var(--dsw-alias-toast-bg, #1f2733)',
      toastText: 'var(--dsw-alias-toast-label, #ffffff)',
      toastShadow: 'var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,.35))',
      radiusMd: 'var(--dsw-radius-md, 8px)',
      radiusLg: 'var(--dsw-radius-xl, 12px)',
    }

    const STYLE = [
      '.dshmb-btn{transition:background .12s ease}',
      '.dshmb-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))}',
      '.dshmb-toast{position:fixed;left:50%;z-index:1100;pointer-events:none;display:flex;align-items:center;gap:8px;width:max-content;max-width:min(360px,calc(100vw - 32px));padding:10px 14px;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-toast-bg,#1f2733);color:var(--dsw-alias-toast-label,#fff);font-size:13px;line-height:20px;box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.35));transform:translateX(-50%);animation:dshmb-toast-in .16s ease-out}',
      '.dshmb-toast-icon{flex:none;display:inline-flex;align-items:center}',
      '.dshmb-toast-text{min-width:0;overflow-wrap:anywhere}',
      '@keyframes dshmb-toast-in{from{opacity:0;transform:translate(-50%,6px)}to{opacity:1;transform:translate(-50%,0)}}',
      '@media (prefers-reduced-motion: reduce){.dshmb-toast{animation:none}}',
    ].join('\n')

    function currentLocale(localeApi) {
      try {
        const active = localeApi?.getSnapshot?.()?.active
        if (typeof active === 'string' && active !== '') return active
      } catch {}
      try {
        const lang = typeof document !== 'undefined' && document.documentElement ? document.documentElement.lang : ''
        if (lang) return lang
      } catch {}
      return 'zh'
    }

    async function callResync(localeApi) {
      const response = await fetch(RESYNC_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale: currentLocale(localeApi) }),
      })
      let data
      try {
        data = await response.json()
      } catch {
        data = undefined
      }
      if (!response.ok || data?.ok !== true) {
        const error = new Error(data?.message || 'HTTP ' + response.status)
        error.userMessage = data?.message
        throw error
      }
      return data
    }

    async function loadStatus(localeApi) {
      const url = STATUS_API + '?locale=' + encodeURIComponent(currentLocale(localeApi))
      const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const data = await response.json()
      if (data?.ok !== true || data.status === undefined) throw new Error('bad status payload')
      return data.status
    }

    function stateKey(state) {
      if (state === 'linked') return 'stateLinked'
      if (state === 'stale') return 'stateStale'
      if (state === 'blocked') return 'stateBlocked'
      return 'stateMissing'
    }

    function stateColor(state) {
      if (state === 'linked') return tokens.success
      if (state === 'stale') return tokens.warning
      if (state === 'blocked') return tokens.error
      return tokens.tertiary
    }

    function isOurSubject(subject) {
      if (!subject || typeof subject !== 'object') return false
      if (subject.kind === 'bundle') return subject.pkg?.name === PKG
      if (subject.kind === 'row') {
        return subject.pkg?.name === PKG || subject.row?.moduleName === PKG || subject.row?.rowId === PKG
      }
      return false
    }

    function BoltIcon() {
      return h(
        'svg',
        {
          width: 14,
          height: 14,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', {
          d: 'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z',
        }),
      )
    }

    function CheckIcon() {
      return h(
        'svg',
        {
          width: 14,
          height: 14,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M20 6 9 17l-5-5' }),
      )
    }

    /**
     * 底部浮动提示的位置：优先放在输入框卡片上方，避免盖住输入框；
     * 找不到输入框时贴近屏幕底部（并避开安全区）。
     */
    function toastBottom() {
      try {
        if (typeof document !== 'undefined' && typeof window !== 'undefined') {
          const card = document.querySelector?.('[data-composer-card]')
          const rect = card?.getBoundingClientRect?.()
          if (rect && rect.height > 0) {
            const offset = Math.round(window.innerHeight - rect.top + 10)
            if (offset > 0) return offset
          }
        }
      } catch {}
      return undefined
    }

    /** 底部浮动提示：portal 到 body，完整显示结果文案，不挤占输入框行。 */
    function toastNode(notice) {
      if (!notice) return null
      const node = h(
        'div',
        {
          className: 'dshmb-toast',
          role: 'status',
          'aria-live': 'polite',
          'data-kind': notice.kind,
          style: {
            bottom:
              typeof notice.bottom === 'number'
                ? notice.bottom + 'px'
                : 'calc(env(safe-area-inset-bottom, 0px) + 24px)',
          },
        },
        h('style', null, STYLE),
        h(
          'span',
          {
            className: 'dshmb-toast-icon',
            style: {
              color:
                notice.kind === 'ok'
                  ? 'var(--dsw-alias-state-success-primary, #2ea043)'
                  : notice.kind === 'error'
                    ? 'var(--dsw-alias-state-error-primary, #e5534b)'
                    : tokens.toastText,
            },
          },
          notice.kind === 'ok' ? h(CheckIcon) : h(BoltIcon),
        ),
        h('span', { className: 'dshmb-toast-text' }, notice.text),
      )
      if (portalToBody && typeof document !== 'undefined' && document.body) {
        try {
          return portalToBody(node)
        } catch {}
      }
      return node
    }

    function chipStyle(busy) {
      return {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        height: 24,
        padding: '0 6px',
        border: 'none',
        borderRadius: 6,
        background: 'transparent',
        color: tokens.tertiary,
        font: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        cursor: busy ? 'default' : 'pointer',
        opacity: busy ? 0.6 : 1,
        whiteSpace: 'nowrap',
      }
    }

    function actionButtonStyle(busy) {
      return {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 28,
        padding: '0 10px',
        borderRadius: tokens.radiusMd,
        border: '0.5px solid ' + tokens.border,
        background: 'transparent',
        color: tokens.text,
        font: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        cursor: busy ? 'default' : 'pointer',
        opacity: busy ? 0.6 : 1,
        whiteSpace: 'nowrap',
      }
    }

    const styles = {
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '12px 14px',
        borderRadius: tokens.radiusLg,
        border: '0.5px solid ' + tokens.cardStroke,
        background: tokens.cardFill,
        color: tokens.text,
      },
      sectionHead: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap',
      },
      sectionTitle: { margin: 0, fontSize: 14, fontWeight: 500, lineHeight: '22px' },
      sectionDesc: { margin: 0, fontSize: 13, lineHeight: '20px', color: tokens.secondary },
      hint: { margin: 0, fontSize: 12, lineHeight: '18px', color: tokens.caption },
      statusBox: { display: 'flex', flexDirection: 'column', gap: 6 },
      bridgeLine: { display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap', fontSize: 13, lineHeight: '20px' },
      bridgeLabel: { color: tokens.tertiary },
      code: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 12,
        color: tokens.text,
        wordBreak: 'break-all',
      },
      entryList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 },
      entryRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        fontSize: 13,
        lineHeight: '20px',
      },
      entryLabel: {
        color: tokens.secondary,
        minWidth: 0,
        overflowWrap: 'anywhere',
      },
    }

    function useResync(t, localeApi) {
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const aliveRef = React.useRef(true)

      React.useEffect(() => {
        aliveRef.current = true
        return () => {
          aliveRef.current = false
        }
      }, [])

      React.useEffect(() => {
        if (notice === null) return undefined
        const timer = setTimeout(() => {
          setNotice(null)
        }, NOTICE_MS)
        return () => clearTimeout(timer)
      }, [notice])

      const run = React.useCallback(() => {
        if (busy) return
        setBusy(true)
        setNotice({ kind: 'info', text: t('relinking'), bottom: toastBottom() })
        callResync(localeApi)
          .then((data) => {
            if (aliveRef.current) setNotice({ kind: 'ok', text: data.message || t('linkNote'), bottom: toastBottom() })
          })
          .catch((error) => {
            if (aliveRef.current) setNotice({ kind: 'error', text: error?.userMessage || t('failed'), bottom: toastBottom() })
          })
          .finally(() => {
            if (aliveRef.current) setBusy(false)
          })
      }, [busy, localeApi, t])

      return { busy, notice, run }
    }

    function RelinkButton(props) {
      const { t, localeApi } = props
      const { busy, notice, run } = useResync(t, localeApi)
      return h(
        'div',
        { style: { display: 'inline-flex', alignItems: 'center', minWidth: 0 } },
        h('style', null, STYLE),
        h(
          'button',
          {
            type: 'button',
            className: 'dshmb-btn',
            title: t('resyncHint'),
            onClick: run,
            disabled: busy,
            style: chipStyle(busy),
          },
          h(BoltIcon),
          h('span', { style: { whiteSpace: 'nowrap' } }, busy ? t('relinking') : t('relink')),
        ),
        toastNode(notice),
      )
    }

    function DetailRelinkInner(props) {
      const { t, localeApi } = props
      const { busy, notice, run } = useResync(t, localeApi)
      return h(
        'div',
        { style: { display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 } },
        h('style', null, STYLE),
        h(
          'button',
          {
            type: 'button',
            className: 'dshmb-btn',
            title: t('resyncHint'),
            onClick: run,
            disabled: busy,
            style: actionButtonStyle(busy),
          },
          h(BoltIcon),
          h('span', null, busy ? t('relinking') : t('relink')),
        ),
        toastNode(notice),
      )
    }

    function DetailRelink(props) {
      if (!isOurSubject(props.subject)) return null
      return h(DetailRelinkInner, { t: props.t, localeApi: props.localeApi })
    }

    function BridgeSectionInner(props) {
      const { t, localeApi } = props
      const [status, setStatus] = React.useState(undefined)
      const [loadError, setLoadError] = React.useState(false)
      const [reload, setReload] = React.useState(0)
      const { busy, notice, run: resync } = useResync(t, localeApi)

      React.useEffect(() => {
        let alive = true
        setLoadError(false)
        loadStatus(localeApi)
          .then((next) => {
            if (alive) setStatus(next)
          })
          .catch(() => {
            if (alive) setLoadError(true)
          })
        return () => {
          alive = false
        }
      }, [localeApi, reload])

      React.useEffect(() => {
        if (notice?.kind === 'ok') setReload((count) => count + 1)
      }, [notice])

      const entries = Array.isArray(status?.entries) ? status.entries : []

      return h(
        'section',
        { style: styles.section, 'data-magpie-bridge-section': '' },
        h(
          'div',
          { style: styles.sectionHead },
          h('h4', { style: styles.sectionTitle }, t('sectionTitle')),
          h(
            'button',
            {
              type: 'button',
              className: 'dshmb-btn',
              title: t('resyncHint'),
              onClick: resync,
              disabled: busy,
              style: actionButtonStyle(busy),
            },
            h(BoltIcon),
            h('span', null, busy ? t('relinking') : t('relink')),
          ),
        ),
        h('p', { style: styles.sectionDesc }, t('sectionDesc')),
        status === undefined
          ? h('p', { style: styles.hint }, loadError ? t('statusFailed') : t('loading'))
          : h(
              'div',
              { style: styles.statusBox },
              h(
                'div',
                { style: styles.bridgeLine },
                h('span', { style: styles.bridgeLabel }, t('bridgeLabel')),
                status.bridge === null || status.bridge === undefined
                  ? h('span', { style: { color: tokens.warning } }, t('bridgeMissing'))
                  : h('code', { style: styles.code }, String(status.bridge)),
              ),
              h(
                'ul',
                { style: styles.entryList },
                entries.map((entry) =>
                  h(
                    'li',
                    { key: entry.id, style: styles.entryRow },
                    h('span', { style: styles.entryLabel }, entry.label),
                    h('span', { style: { fontSize: 12, color: stateColor(entry.state), flexShrink: 0 } }, t(stateKey(entry.state))),
                  ),
                ),
              ),
            ),
        toastNode(notice),
      )
    }

    function BridgeSection(props) {
      if (!isOurSubject(props.subject)) return null
      return h(BridgeSectionInner, { t: props.t, localeApi: props.localeApi })
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'dsh-magpie-bridge: dictionaries')

        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'dsh-magpie-bridge-relink',
              order: 30,
              locale: NS,
              inject: () => ({ t, localeApi: ctx.locale }),
            },
            RelinkButton,
          ),
        )

        ctx.slots.inject('plugins.detail.actions', () =>
          ctx.slots.register(
            {
              name: 'plugins.detail.actions',
              id: 'dsh-magpie-bridge-relink',
              order: 20,
              locale: NS,
              inject: () => ({ t, localeApi: ctx.locale }),
            },
            DetailRelink,
          ),
        )

        ctx.slots.inject('plugins.detail.section', () =>
          ctx.slots.register(
            {
              name: 'plugins.detail.section',
              id: 'dsh-magpie-bridge-status',
              order: 20,
              locale: NS,
              inject: () => ({ t, localeApi: ctx.locale }),
            },
            BridgeSection,
          ),
        )
      },
    }
  },
})
