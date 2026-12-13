/**
 * Offline verifier for dsh-draft-keepalive.
 *
 * Runs client.js inside a fake client runtime: a minimal React with per-instance
 * hook stores, a slot registry, a LocaleService, a fake `conversation` service
 * and a fake IndexedDB. It exists because the real failure mode of this plugin
 * was silence — storage stopped working and nothing said so — so the checks
 * below assert what the user sees, not just that no exception was thrown.
 *
 *   node verify.mjs
 */
import fs from 'node:fs'
import vm from 'node:vm'

const SOURCE = fs.readFileSync(
  process.env.DK_SOURCE ?? new URL('./client.js', import.meta.url),
  'utf8',
)
// The retry window is 20 x 500 ms in production; shrink it so the suite stays fast.
const SOURCE_FAST = SOURCE.replace('const SERVICE_RETRY_MS = 500', 'const SERVICE_RETRY_MS = 5')

let failures = 0
let checks = 0
function check(label, condition, detail) {
  checks += 1
  if (condition === true) {
    console.log(`  ok   ${label}`)
    return
  }
  failures += 1
  console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

/* ------------------------------------------------------------------ React */

/**
 * A React small enough for one component at a time. Each mounted instance owns
 * its hook cells, so re-rendering preserves state the way the real one does.
 */
function createReact() {
  let current = null
  const queue = []

  const depsChanged = (previous, next) => {
    if (previous === undefined || next === undefined) return true
    if (previous.length !== next.length) return true
    return previous.some((value, index) => !Object.is(value, next[index]))
  }

  function mount(component, props) {
    const instance = { component, props, cells: [], effects: [], index: 0, pending: false }
    const rerender = () => {
      if (instance.pending) return
      instance.pending = true
      queue.push(() => {
        instance.pending = false
        render(instance)
      })
    }
    instance.rerender = rerender
    render(instance)
    return instance
  }

  function render(instance) {
    current = instance
    instance.index = 0
    instance.effects = []
    const output = instance.component(instance.props)
    instance.output = output
    current = null
    for (const effect of instance.effects) effect()
  }

  const cell = initialise => {
    const instance = current
    const index = instance.index
    instance.index += 1
    if (instance.cells[index] === undefined) instance.cells[index] = initialise()
    return [instance.cells[index], next => { instance.cells[index] = next }, index, instance]
  }

  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat(),
      key: props?.key,
    }),
    Fragment: 'Fragment',
    useState(initial) {
      const [value, set, index, instance] = cell(() => (typeof initial === 'function' ? initial() : initial))
      return [value, next => {
        const resolved = typeof next === 'function' ? next(instance.cells[index]) : next
        if (Object.is(resolved, instance.cells[index])) return
        instance.cells[index] = resolved
        instance.rerender()
      }]
    },
    useRef(initial) {
      const [value] = cell(() => ({ current: initial }))
      return value
    },
    useMemo(factory, deps) {
      const [value, set, index, instance] = cell(() => ({ deps: undefined, value: factory() }))
      const slot = instance.cells[index]
      if (depsChanged(slot.deps, deps)) {
        slot.value = factory()
        slot.deps = deps
      }
      return slot.value
    },
    useCallback(factory, deps) {
      const [value, , index, instance] = cell(() => ({ deps: undefined, value: factory }))
      const slot = instance.cells[index]
      if (depsChanged(slot.deps, deps)) {
        slot.value = factory
        slot.deps = deps
      }
      return slot.value
    },
    useEffect(effect, deps) {
      const [, , index, instance] = cell(() => ({ deps: undefined }))
      const slot = instance.cells[index]
      if (depsChanged(slot.deps, deps)) {
        slot.deps = deps
        instance.effects.push(() => {
          if (typeof slot.cleanup === 'function') slot.cleanup()
          const cleanup = effect()
          slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined
        })
      }
    },
    useLayoutEffect(effect, deps) {
      React.useEffect(effect, deps)
    },
  }

  return {
    React,
    mount,
    /** Flush pending re-renders; returns how many ran. */
    flush(limit = 20) {
      let ran = 0
      while (queue.length > 0 && ran < limit) {
        const job = queue.shift()
        job()
        ran += 1
      }
      return ran
    },
  }
}

/* --------------------------------------------------------- fake IndexedDB */

function createIndexedDB({ failOnOpen = null } = {}) {
  const databases = new Map()

  const makeRequest = () => {
    const request = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null }
    return request
  }

  const makeStore = (records) => ({
    put(record) {
      records.set(record.sessionId, record)
      const request = makeRequest()
      request.result = record.sessionId
      queueMicrotask(() => request.onsuccess?.())
      return request
    },
    get(key) {
      const request = makeRequest()
      request.result = records.get(key)
      queueMicrotask(() => request.onsuccess?.())
      return request
    },
    delete(key) {
      records.delete(key)
      const request = makeRequest()
      queueMicrotask(() => request.onsuccess?.())
      return request
    },
    getAll() {
      const request = makeRequest()
      request.result = [...records.values()]
      queueMicrotask(() => request.onsuccess?.())
      return request
    },
  })

  const indexedDB = {
    open(name) {
      const request = makeRequest()
      queueMicrotask(() => {
        if (failOnOpen !== null) {
          request.error = failOnOpen
          request.onerror?.()
          return
        }
        if (!databases.has(name)) databases.set(name, new Map())
        const records = databases.get(name)
        const database = {
          objectStoreNames: { contains: () => records.__store === true },
          createObjectStore() {
            records.__store = true
          },
          transaction() {
            const transaction = { objectStore: () => makeStore(records), oncomplete: null, onerror: null, onabort: null }
            // Real transactions complete on their own; withStore only settles
            // the promise from `oncomplete`, so the fake must fire it.
            queueMicrotask(() => queueMicrotask(() => transaction.oncomplete?.()))
            return transaction
          },
        }
        // A fresh database needs the upgrade pass before it can transact.
        if (records.__store !== true) {
          request.result = database
          request.onupgradeneeded?.()
        }
        request.result = database
        request.onsuccess?.()
      })
      return request
    },
    databases,
  }

  return indexedDB
}

/* ------------------------------------------------------------- fake runtime */

async function load({ indexedDB, sessionId = 'session-1', withConversation = true, withInputActions = true, localeId = 'en' } = {}) {
  const react = createReact()
  const registrations = []
  const attachments = new Map()
  const added = []
  const released = []
  const warnings = []
  const logged = []
  let moduleFactory = null

  const sandbox = {
    console: {
      warn: (...args) => { warnings.push(args.join(' ')) },
      error: (...args) => { warnings.push(args.join(' ')) },
      info: (...args) => { logged.push(args.join(' ')) },
      log: () => {},
    },
    window: {
      __ModuleLoader__: { load: spec => { moduleFactory = spec.factory } },
    },
    // The rail attaches document-level drag listeners.
    document: { addEventListener() {}, removeEventListener() {} },
    queueMicrotask,
    setTimeout,
    clearTimeout,
    URL: { createObjectURL: () => 'blob:fake' },
    File: class {
      constructor(parts, name, options) {
        this.parts = parts
        this.name = name
        this.type = options?.type ?? ''
        this.size = parts[0]?.byteLength ?? 0
      }
      async arrayBuffer() {
        return this.parts[0]
      }
    },
  }
  if (indexedDB !== undefined) sandbox.indexedDB = indexedDB
  vm.createContext(sandbox)
  vm.runInContext(SOURCE_FAST, sandbox)
  if (moduleFactory === null) throw new Error('client.js did not call __ModuleLoader__.load')

  const exportsObject = moduleFactory(name => {
    if (name === 'react') return react.React
    throw new Error(`unexpected require(${name})`)
  })

  const conversation = {
    createDrafts(id, files) {
      return files.map((file, index) => ({ id: `${id}-draft-${index}`, file }))
    },
    resolveDraftAttachments(ids) {
      return ids.map(id => attachments.get(id)).filter(Boolean)
    },
    releaseDraftAttachments(drafts) {
      released.push(...drafts.map(draft => draft.id))
    },
  }

  const locale = {
    getLocale: () => ({ id: localeId }),
    register: () => () => {},
    bind: () => key => key,
  }

  const ctx = {
    effect: run => { const dispose = run(); return () => { if (typeof dispose === 'function') dispose() } },
    get(name) {
      if (name === 'conversation') return withConversation ? conversation : undefined
      if (name === 'sessions') return { binding: () => undefined }
      if (name === 'locale') return locale
      if (name === 'fileDrag') return { read: () => undefined }
      return undefined
    },
    slots: {
      inject(_key, callback) { callback() },
      register(definition, component) {
        registrations.push({ definition, component })
        return () => {}
      },
    },
  }

  exportsObject.apply(ctx)

  const inputActions = withInputActions
    ? {
        addAttachments(ids) { added.push(...ids); return true },
        removeAttachment() {},
      }
    : undefined

  const props = {
    sessionId,
    inputActions,
    useInput: selector => selector({ attachmentIds: [...attachments.keys()] }),
  }

  return {
    react,
    registrations,
    attachments,
    added,
    released,
    warnings,
    logged,
    props,
    /** Mount one registered component by slot id. */
    mount(id, extra = {}) {
      const entry = registrations.find(item => (item.definition.id ?? item.definition.name) === id)
      if (entry === undefined) throw new Error(`no registration ${id}`)
      return react.mount(entry.component, { ...props, ...extra })
    },
  }
}

const settle = async (times = 6) => {
  for (let index = 0; index < times; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

const text = node => {
  if (node === null || node === undefined || typeof node === 'string') return node ?? ''
  if (Array.isArray(node)) return node.map(text).join('')
  return [text(node.children), node.props?.children === undefined ? '' : text(node.props.children)].join('')
}

/* ------------------------------------------------------------------- checks */

console.log('module loading')
{
  const runtime = await load({ indexedDB: createIndexedDB() })
  check('registers three slots', runtime.registrations.length === 3, `got ${runtime.registrations.length}`)
  check('registers the dock sentinel', runtime.registrations.some(item => item.definition.id === 'draft-keepalive'))
  check('takes over the rail below the shipped occupant',
    runtime.registrations.some(item => item.definition.priority === -100))
  check('registers the viewer overlay', runtime.registrations.some(item => item.definition.id === 'draft-keepalive-viewer'))
  check('no warnings on a healthy runtime', runtime.warnings.length === 0, runtime.warnings.join(' | '))
}

console.log('healthy storage stays silent')
{
  const runtime = await load({ indexedDB: createIndexedDB() })
  const instance = runtime.mount('draft-keepalive')
  await settle()
  check('renders nothing while storage works', instance.output === null, JSON.stringify(instance.output))
  check('logs storage ready once', runtime.logged.filter(line => line.includes('storage ready')).length >= 1)
}

console.log('broken storage is visible')
{
  const runtime = await load({ indexedDB: createIndexedDB({ failOnOpen: new Error('SecurityError: denied') }) })
  const instance = runtime.mount('draft-keepalive')
  await settle()
  runtime.react.flush()
  const rendered = text(instance.output)
  check('renders a notice', rendered.length > 0, JSON.stringify(instance.output))
  check('notice names the feature', rendered.includes('Draft backup is unavailable'), rendered)
  check('notice carries the reason', (instance.output?.props?.title ?? '').includes('SecurityError'), instance.output?.props?.title)
  check('warns with the reason', runtime.warnings.some(line => line.includes('SecurityError')), runtime.warnings.join(' | '))
}

console.log('missing IndexedDB is visible')
{
  const runtime = await load({ indexedDB: undefined })
  const instance = runtime.mount('draft-keepalive')
  await settle()
  runtime.react.flush()
  check('renders a notice without IndexedDB', text(instance.output).includes('Draft backup is unavailable'), text(instance.output))
  check('explains IndexedDB is missing', runtime.warnings.some(line => line.includes('IndexedDB')), runtime.warnings.join(' | '))
}

console.log('missing conversation service is retried, then reported')
{
  const runtime = await load({ indexedDB: createIndexedDB(), withConversation: false })
  const instance = runtime.mount('draft-keepalive')
  await settle()
  runtime.react.flush()
  check('waits for the service instead of failing at once', instance.output === null,
    text(instance.output))
  // Outlast the (shortened) retry window so the final report lands.
  await new Promise(resolve => setTimeout(resolve, 400))
  await settle(10)
  runtime.react.flush()
  check('reports once the service never arrives',
    text(instance.output).includes('Draft backup is unavailable'), text(instance.output))
  check('names the missing service', (instance.output?.props?.title ?? '').includes('conversation'),
    instance.output?.props?.title)
}

console.log('the notice follows the interface language')
{
  const runtime = await load({
    indexedDB: createIndexedDB({ failOnOpen: new Error('SecurityError: denied') }),
    localeId: 'zh-CN',
  })
  const instance = runtime.mount('draft-keepalive')
  await settle()
  runtime.react.flush()
  check('renders Chinese for a zh-CN locale', text(instance.output).includes('草稿备份不可用'),
    text(instance.output))
}

console.log('missing input actions are visible')
{
  const runtime = await load({ indexedDB: createIndexedDB(), withInputActions: false })
  const instance = runtime.mount('draft-keepalive')
  await settle()
  runtime.react.flush()
  check('renders a notice without inputActions',
    text(instance.output).includes('Draft backup is unavailable'), text(instance.output))
}

console.log('persist and restore round-trip')
{
  const indexedDB = createIndexedDB()
  const runtime = await load({ indexedDB })
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer
  runtime.attachments.set('a1', {
    id: 'a1',
    kind: 'image',
    file: new sandboxFile(bytes, 'shot.png', 'image/png'),
  })
  const instance = runtime.mount('draft-keepalive')
  await settle()
  const store = indexedDB.databases.get('dsh-draft-keepalive')
  check('opens the plugin database', store !== undefined)
  // The debounced persist needs the timer to elapse.
  await new Promise(resolve => setTimeout(resolve, 400))
  await settle()
  check('writes one record for the session', store?.get('session-1')?.files?.length === 1,
    JSON.stringify(store?.get('session-1')))
  check('does not report a failure while healthy', instance.output === null, JSON.stringify(instance.output))
}

function sandboxFile(buffer, name, type) {
  return {
    name,
    type,
    async arrayBuffer() { return buffer },
  }
}

console.log('restore feeds the official channel')
{
  const indexedDB = createIndexedDB()
  // Pre-seed a record the way a previous page load would have left it.
  indexedDB.open('dsh-draft-keepalive')
  await settle()
  const store = indexedDB.databases.get('dsh-draft-keepalive')
  store.set('session-1', {
    sessionId: 'session-1',
    savedAt: Date.now(),
    files: [{ name: 'shot.png', type: 'image/png', bytes: new Uint8Array([9, 9, 9]).buffer }],
  })
  indexedDB.open = () => {
    // Reuse the already-created database for the second open.
    const request = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null }
    const records = indexedDB.databases.get('dsh-draft-keepalive')
    const database = {
      objectStoreNames: { contains: () => true },
      createObjectStore() {},
      transaction() {
        const transaction = {
          objectStore: () => ({
            get: key => {
              const inner = { result: records.get(key), onsuccess: null }
              queueMicrotask(() => inner.onsuccess?.())
              return inner
            },
            put: (record) => { records.set(record.sessionId, record); return { onsuccess: null } },
            delete: () => ({ onsuccess: null }),
            getAll: () => {
              const inner = { result: [...records.values()], onsuccess: null }
              queueMicrotask(() => inner.onsuccess?.())
              return inner
            },
          }),
          oncomplete: null,
          onerror: null,
          onabort: null,
        }
        queueMicrotask(() => queueMicrotask(() => transaction.oncomplete?.()))
        return transaction
      },
    }
    request.result = database
    queueMicrotask(() => { request.onsuccess?.() })
    return request
  }
  const runtime = await load({ indexedDB })
  const instance = runtime.mount('draft-keepalive')
  await settle(10)
  check('adds the restored draft to the composer', runtime.added.length === 1, JSON.stringify(runtime.added))
  check('restored silently', instance.output === null, JSON.stringify(instance.output))
}

console.log('refused uploads keep their reason')
{
  const find = (node, predicate) => {
    if (node === null || typeof node !== 'object') return undefined
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = find(child, predicate)
        if (hit !== undefined) return hit
      }
      return undefined
    }
    if (predicate(node)) return node
    return find(node.children, predicate)
  }

  const image = {
    id: 'a1',
    kind: 'image',
    previewUrl: 'blob:x',
    file: { name: 'shot.png', size: 2048 },
  }

  // A refused upload carries a reason: the owner's text must be shown, and the
  // shipped UI offers no retry for it.
  {
    const runtime = await load({ indexedDB: createIndexedDB() })
    const instance = runtime.mount('conversation.input.attachments', {
      attachments: [image],
      uploads: { a1: { status: 'error', reason: 'image-too-large' } },
      uploadFailureText: reason => `refused:${reason}`,
      onAddFiles: () => {},
      onRemoveAttachment: () => {},
      onRetryFile: () => { throw new Error('refused uploads must not retry') },
    })
    const thumb = find(instance.output, node => node.props?.className === 'dsh-dk-thumb')
    check('shows the refusal text', thumb?.props?.title === 'refused:image-too-large', thumb?.props?.title)
    check('labels the button with the reason', thumb?.props?.['aria-label'] === 'refused:image-too-large')
    check('offers no retry for a refused upload', thumb?.props?.onClick === undefined)
  }

  // A failure without a reason is retryable and keeps the generic label.
  {
    const runtime = await load({ indexedDB: createIndexedDB() })
    let retried = 0
    const instance = runtime.mount('conversation.input.attachments', {
      attachments: [image],
      uploads: { a1: { status: 'error' } },
      uploadFailureText: reason => `refused:${reason}`,
      onAddFiles: () => {},
      onRemoveAttachment: () => {},
      onRetryFile: () => { retried += 1 },
    })
    const thumb = find(instance.output, node => node.props?.className === 'dsh-dk-thumb')
    check('falls back to the generic label', thumb?.props?.title === 'Upload failed', thumb?.props?.title)
    check('keeps the retry affordance', typeof thumb?.props?.onClick === 'function')
    thumb?.props?.onClick?.()
    check('retry reaches the owner', retried === 1, String(retried))
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures > 0) process.exitCode = 1
