/**
 * hermes-project-hub — a project page in the Hermes Desktop sidebar for every project server you are
 * connected to, plus a "waiting on you" count in the status bar.
 *
 * Install once. Nothing about any project lives in this file: on start (and every 10 minutes) it looks at
 * each saved Hermes connection, asks that server which dashboard plugins it runs (GET
 * /api/dashboard/plugins), and for each plugin that lists the slot "project-hub" it reads
 * GET /api/plugins/<plugin>/project-hub (the project's name, icon, link list and message prefix). Each
 * project found gets its own sidebar row and page. See README.md for the server side.
 *
 *  - The page runs in a SandboxedFrame; its HTML and data come from GET /api/plugins/<plugin>/bundle.
 *    The frame loads a tiny data: loader that is handed the page over postMessage and writes it in, so
 *    the page may be any size (Chromium refuses a data: URL over 2 MiB, and the frame then stays white).
 *  - The page may ask us to POST to ONE of that same plugin's endpoints (<prefix>:call); the server checks
 *    every request. It can never reach another plugin or another server.
 *  - Links the page asks to open (<prefix>:open) go to the system browser only if they are on that
 *    project's link list (https, or http on the project server's own host).
 *  - A newer copy of this file is noticed from the public repo's VERSION file; updating is the user's
 *    choice (Settings ▸ Plugins ▸ reinstall). This file never loads code from anywhere.
 */
import { ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA, STATUSBAR_AREAS, SandboxedFrame, host, useQuery } from '@hermes/plugin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'hermes-project-hub'
// Raise by one whenever this file changes, and write the same number to VERSION in the repo.
const VERSION = 2
const VERSION_URL = 'https://raw.githubusercontent.com/OutdoorsyLender/hermes-project-hub/main/VERSION'
const SLOT = 'project-hub'
const RESCAN_MS = 10 * 60 * 1000

// >> checks — pure helpers, kept free of the SDK so tests can run them in Node.
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/
const CALL_NAME = /^[a-z][a-z0-9-]{0,30}$/
const CODICON = /^[a-z0-9-]{1,40}$/

/** Read one project's /project-hub answer into a safe description, or null. */
function cleanInfo(raw, plugin, serverUrl) {
  if (!raw || typeof raw !== 'object' || raw.hub !== 1) return null
  if (!NAME.test(plugin)) return null
  const slug = typeof raw.slug === 'string' && SLUG.test(raw.slug) ? raw.slug : null
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 40) : ''
  if (!slug || !label) return null
  const prefix = typeof raw.prefix === 'string' && NAME.test(raw.prefix) ? raw.prefix : plugin
  const icon = typeof raw.icon === 'string' && CODICON.test(raw.icon) ? raw.icon : 'project'
  let own = null
  try { own = serverUrl ? new URL(serverUrl) : null } catch {}
  const links = (Array.isArray(raw.links) ? raw.links : []).slice(0, 40).flatMap(l => {
    if (!l || typeof l.origin !== 'string') return []
    let u
    try { u = new URL(l.origin) } catch { return [] }
    if (u.origin !== l.origin.replace(/\/+$/, '')) return []
    const plainOk = u.protocol === 'http:' && own && u.hostname === own.hostname
    if (u.protocol !== 'https:' && !plainOk) return []
    const path = typeof l.path === 'string' && l.path.startsWith('/') ? l.path : '/'
    return [{ origin: u.origin, path }]
  })
  return { slug, label, prefix, icon, links, plugin, title: typeof raw.title === 'string' ? raw.title.slice(0, 80) : label + ' project page' }
}

function linkAllowed(links, value) {
  let u
  try { u = new URL(value) } catch { return false }
  if (u.username || u.password) return false
  return links.some(a => u.origin === a.origin && u.pathname.startsWith(a.path))
}

/** A page request to one of its own plugin's endpoints: name and size are checked here, content by the server. */
function cleanCall(m) {
  if (typeof m.reqId !== 'string' || typeof m.name !== 'string' || !CALL_NAME.test(m.name)) return null
  if (m.name === 'bundle' || m.name === 'project-hub') return null
  if (!m.body || typeof m.body !== 'object' || Array.isArray(m.body)) return null
  let json
  try { json = JSON.stringify(m.body) } catch { return null }
  if (json.length > 32000) return null
  return { reqId: m.reqId.slice(0, 40), name: m.name, body: JSON.parse(json) }
}
// << checks

function errText(e) {
  const raw = String((e && (e.detail || e.message)) || e || '')
  const m = raw.match(/"detail"\s*:\s*"([^"]+)"/)
  return (m ? m[1] : raw).slice(0, 240) || 'the server did not accept it'
}

const desk = () => (typeof window !== 'undefined' && window.hermesDesktop) || null

function call(p, name, opts = {}) {
  return desk().api({ path: '/api/plugins/' + p.plugin + '/' + name, connectionId: p.connectionId, timeoutMs: 45000, ...opts })
}

function toDoc(html, hub) {
  // The page sees which client opened it; this client updates through Git, so a page should not ask
  // for a hand-copied file when it sees name === 'hermes-project-hub'.
  const inject = '<script>window.__HUB_EMBED__=1;window.__HUB_PLUGIN__={name:"' + ID + '",version:' + VERSION + '};window.__HUB__=' +
    JSON.stringify(hub).replace(/</g, '\\u003c') + ';</script>'
  const doc = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>:root{color-scheme:light}body{margin:0;font:14px system-ui,sans-serif}[hidden]{display:none!important}</style>' +
    inject + '</head><body>' + html + '</body></html>'
  return doc
}

// The frame's own document: a few hundred bytes that ask the parent for the page and write it in. The page
// itself never goes into a URL, so its size has no cap. Writing keeps the same window (document.open does not
// replace it), so the frame's contentWindow — and the parent's ev.source check — stay the same, and the
// frame keeps the opaque origin of its sandboxed data: document. Only a message from its parent is taken,
// and only once.
const LOADER_SRC = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<!doctype html><meta charset="utf-8"><script>(function(){var done=false;' +
  'addEventListener("message",function(e){var m=e.data;' +
  'if(done||e.source!==parent||!m||m.type!=="hub-loader:doc"||typeof m.html!=="string")return;' +
  'done=true;document.open();document.write(m.html);document.close()});' +
  'parent.postMessage({type:"hub-loader:ready"},"*")})()</script>')

function ProjectPage({ p }) {
  const wrapRef = useRef(null)
  const q = useQuery({
    queryKey: [ID, p.key, 'bundle'],
    retry: 1,
    queryFn: () => call(p, 'bundle', { timeoutMs: 90000 }),
    refetchInterval: 5 * 60 * 1000,
    staleTime: 60 * 1000
  })
  const fresh = useMemo(() => (q.data ? toDoc(q.data.html, q.data.hub) : null), [q.data])
  // Background refreshes are silent: swapping the frame's src reloads the page and drops the reader back on
  // its first screen, so a newer copy is only held. It is shown when the reader clicks "Show latest", after
  // an answer that asks for a refresh, or the next time the page opens (switching screens remounts it).
  // shown.n remounts the frame (a fresh loader) each time another copy is shown.
  const [shown, setShown] = useState(null)
  const show = doc => setShown(s => ({ doc, n: (s ? s.n : 0) + 1 }))
  const src = shown && shown.doc
  const shownRef = useRef(null)
  shownRef.current = src
  const applyNextRef = useRef(false)
  const freshRef = useRef(null)
  freshRef.current = fresh
  useEffect(() => {
    if (!fresh) return
    if (!src || applyNextRef.current) { applyNextRef.current = false; show(fresh) }
  }, [fresh])
  const pending = !!(src && fresh && fresh !== src)

  useEffect(() => {
    const onMsg = ev => {
      // Only this page's own frame is listened to. (A sandboxed data: document has origin "null", so the
      // source check is the one that can be made here.)
      const frame = wrapRef.current && wrapRef.current.querySelector('iframe')
      if (!frame || ev.source !== frame.contentWindow) return
      const m = ev.data
      if (!m || typeof m.type !== 'string') return
      if (m.type === 'hub-loader:ready') {
        if (shownRef.current) frame.contentWindow.postMessage({ type: 'hub-loader:doc', html: shownRef.current }, '*')
        return
      }
      if (m.type === p.prefix + ':call') {
        const c = cleanCall(m)
        const reply = (ok, data, error) => frame.contentWindow && frame.contentWindow.postMessage(
          { type: p.prefix + ':result', reqId: c ? c.reqId : String(m.reqId || '').slice(0, 40), ok, data, error }, '*')
        if (!c) { reply(false, null, 'the request was not in the expected shape'); return }
        call(p, c.name, { method: 'POST', body: c.body }).then(data => {
          reply(true, data)
          if (data && typeof data.toast === 'string') host.notify({ kind: 'success', message: data.toast.slice(0, 200) })
          if (data && data.refresh) { applyNextRef.current = true; setTimeout(() => q.refetch(), 1500) }
        }, e => reply(false, null, errText(e)))
        return
      }
      if (m.type !== p.prefix + ':open' || typeof m.url !== 'string' || !linkAllowed(p.links, m.url)) return
      Promise.resolve(OS && OS.openExternal ? OS.openExternal(m.url) : false).then(ok => {
        if (!ok) host.notify({ kind: 'info', message: 'Open this address in your browser: ' + m.url })
      })
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [p.key])

  if (q.isError) {
    return jsx('div', {
      className: 'p-6 text-sm text-(--ui-text-secondary)',
      children: [
        jsx('p', { className: 'font-medium text-foreground', children: 'The ' + p.label + ' page could not reach its server.' }),
        jsx('p', { className: 'mt-2', children: 'Check that the "' + p.connectionLabel + '" connection is signed in. The page retries by itself every few minutes.' }),
        jsx('p', { className: 'mt-2 text-(--ui-text-quaternary)', children: 'Details: ' + errText(q.error) })
      ]
    })
  }
  if (!src) return jsx('div', { className: 'p-6 text-sm text-(--ui-text-secondary)', children: 'Loading the ' + p.label + ' page…' })
  return jsxs('div', {
    ref: wrapRef,
    className: 'flex h-full w-full flex-col',
    children: [
      pending
        ? jsxs('button', {
            type: 'button',
            className: 'flex w-full shrink-0 items-center justify-center gap-2 border-b border-(--ui-border) py-1 text-xs text-(--ui-text-secondary) hover:text-(--ui-accent)',
            title: 'Reload the page with the newest copy (goes back to its first screen)',
            onClick: () => { if (freshRef.current) show(freshRef.current) },
            children: [jsx('span', { children: 'This page has updated.' }), jsx('span', { className: 'font-medium text-(--ui-accent)', children: 'Show latest' })]
          })
        : null,
      jsx(SandboxedFrame, { src: LOADER_SRC, title: p.title, className: 'h-full w-full flex-1' }, 'page-' + shown.n)
    ]
  })
}

/** Status bar: "<Project>: N waiting" while the project's GET /waiting lists cards; nothing otherwise. A new
 *  card raises one notification (ids already seen are kept in this plugin's storage, per project). */
function WaitingCount({ p }) {
  const q = useQuery({
    queryKey: [ID, p.key, 'waiting'],
    retry: 0,
    queryFn: () => call(p, 'waiting', { timeoutMs: 20000 }),
    refetchInterval: 2 * 60 * 1000,
    refetchOnWindowFocus: true
  })
  const cards = q.data && Array.isArray(q.data.cards) ? q.data.cards : null
  useEffect(() => {
    if (!cards || !STORE) return
    const k = 'seen:' + p.key
    let seen = null
    try { seen = STORE.get(k, null) } catch {}
    if (Array.isArray(seen)) {
      for (const c of cards.filter(c => !seen.includes(String(c.id)))) {
        const what = String(c.what || 'A new question').slice(0, 160)
        host.notify({ kind: 'info', message: p.label + ' needs you: ' + what })
        const n = desk() && desk().notify
        if (n) Promise.resolve(n({ title: p.label + ' needs you', body: what, tag: ID + '-' + p.slug + '-' + c.id })).catch(() => {})
      }
    }
    try { STORE.set(k, cards.map(c => String(c.id))) } catch {}
  }, [cards && cards.map(c => c.id).join(',')])
  if (!cards || !cards.length) return null
  return jsx('button', {
    type: 'button',
    className: 'flex items-center gap-1 px-2 text-xs font-medium text-(--ui-accent) hover:underline',
    title: cards.map(c => c.what).join('\n'),
    onClick: () => host.navigate('/project-' + p.slug),
    children: p.label + ': ' + cards.length + ' waiting'
  })
}

// Drawn icons for things the icon font lacks. A project's icon names one of these, or any codicon.
const DRAWN = {
  car: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M5 17H3v-5l2-5h14l2 5v5h-2'/><path d='M3 12h18'/><circle cx='7.5' cy='17' r='2'/><circle cx='16.5' cy='17' r='2'/><path d='M9.5 17h5'/></svg>"
}
function addDrawnIcons() {
  if (typeof document === 'undefined' || document.getElementById(ID + '-icons')) return
  const style = document.createElement('style')
  style.id = ID + '-icons'
  style.textContent = Object.entries(DRAWN).map(([name, svg]) => {
    const url = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")'
    return '.codicon.' + ID + '-' + name + ':before{content:"";display:inline-block;width:1em;height:1em;' +
      'background-color:currentColor;-webkit-mask:' + url + ' center/contain no-repeat;mask:' + url + ' center/contain no-repeat}'
  }).join('\n')
  document.head.appendChild(style)
}
// The sidebar row takes an icon-font class name; a drawn icon rides along as one extra class.
const iconClass = icon => (DRAWN[icon] ? 'blank ' + ID + '-' + icon : icon)

/** Every project page reachable through the saved connections. */
async function findProjects() {
  const d = desk()
  if (!d || !d.api || !d.connections || !d.connections.list) return []
  const res = await d.connections.list()
  const rows = Array.isArray(res) ? res : (res && res.connections) || []
  const found = []
  const seen = new Set()
  await Promise.all(rows.filter(c => c && c.id).map(async c => {
    let plugins
    try { plugins = await d.api({ path: '/api/dashboard/plugins', connectionId: c.id, timeoutMs: 15000 }) } catch { return }
    if (!Array.isArray(plugins)) return
    for (const pl of plugins) {
      if (!pl || typeof pl.name !== 'string' || !Array.isArray(pl.slots) || !pl.slots.includes(SLOT)) continue
      let raw
      try { raw = await d.api({ path: '/api/plugins/' + pl.name + '/project-hub', connectionId: c.id, timeoutMs: 15000 }) } catch { continue }
      const info = cleanInfo(raw, pl.name, c.url)
      if (!info) continue
      const where = (c.url || c.id) + '|' + pl.name
      if (seen.has(where)) continue
      seen.add(where)
      found.push({ ...info, connectionId: c.id, connectionLabel: String(c.label || c.id), key: c.id + ':' + pl.name })
    }
  }))
  // Two servers offering the same slug: the second one gets the connection's id appended.
  const slugs = new Set()
  for (const p of found.sort((a, b) => a.key.localeCompare(b.key))) {
    if (slugs.has(p.slug)) p.slug = (p.slug + '-' + p.connectionId.replace(/[^a-z0-9-]/gi, '').toLowerCase()).slice(0, 48)
    slugs.add(p.slug)
  }
  return found
}

/** Status bar note when the public repo carries a newer copy of this file (checked twice a day). */
function UpdateNotice() {
  const q = useQuery({
    queryKey: [ID, 'latest'],
    retry: 0,
    queryFn: async () => {
      const r = await fetch(VERSION_URL, { cache: 'no-store', credentials: 'omit' })
      const n = parseInt((await r.text()).trim(), 10)
      return Number.isFinite(n) ? n : 0
    },
    refetchInterval: 12 * 60 * 60 * 1000,
    staleTime: 60 * 60 * 1000
  })
  if (!q.data || q.data <= VERSION) return null
  return jsx('span', {
    className: 'px-2 text-xs text-(--ui-text-secondary)',
    title: 'Settings ▸ Plugins ▸ hermes-project-hub ▸ reinstall from Git, then restart Hermes',
    children: 'Project pages: update ready'
  })
}

let OS = null
let STORE = null

export default {
  id: ID,
  name: 'Project pages',
  description: 'A sidebar page for every project server you are connected to that offers one, with a "waiting on you" count.',
  register(ctx) {
    OS = ctx.os
    STORE = ctx.storage || null
    addDrawnIcons()
    ctx.register({ id: 'update', area: STATUSBAR_AREAS.right, order: 99, render: () => jsx(UpdateNotice, {}) })
    let current = ''
    let dispose = null
    const apply = projects => {
      const sig = JSON.stringify(projects.map(p => [p.key, p.slug, p.label, p.icon, p.prefix, p.links]))
      if (sig === current) return
      current = sig
      if (dispose) dispose()
      dispose = ctx.registerMany(projects.flatMap((p, i) => [
        { id: 'page-' + p.slug, area: ROUTES_AREA, data: { path: '/project-' + p.slug }, render: () => jsx(ProjectPage, { p }) },
        { id: 'nav-' + p.slug, area: SIDEBAR_NAV_AREA, order: 55 + i, data: { codicon: iconClass(p.icon), label: p.label, path: '/project-' + p.slug } },
        { id: 'waiting-' + p.slug, area: STATUSBAR_AREAS.right, order: 85 + i, render: () => jsx(WaitingCount, { p }) },
        { id: 'open-' + p.slug, area: PALETTE_AREA, data: { id: ID + '.open.' + p.slug, label: 'Open ' + p.label + ' project page', keywords: [p.label.toLowerCase(), 'project'], run: () => host.navigate('/project-' + p.slug) } }
      ]))
    }
    const scan = () => findProjects().then(apply, e => console.warn('[' + ID + '] scan failed', e))
    scan()
    ctx.setInterval(scan, RESCAN_MS)
  }
}
