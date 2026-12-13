window.__ModuleLoader__.load({
  id: 'dsh-draft-keepalive',
  factory(require) {
    const React = require('react')

    /** Locale namespace for this plugin's own copy. */
    const NS = 'dsh-draft-keepalive'

    /** UI copy for the rail and the enlarged viewer. */
    const DICTS = {
      en: {
        'rail.group': 'Unsent attachments',
        'rail.scrollLeft': 'Scroll attachments left',
        'rail.scrollRight': 'Scroll attachments right',
        'image.pending': 'Pending image',
        'image.remove': 'Remove {name}',
        'image.openOriginal': 'View larger',
        'file.label': 'File',
        'file.retry': 'Retry uploading {name}',
        'file.uploadFailed': 'Upload failed',
        'drop.title': 'Drop files or images here',
        'viewer.label': 'Image viewer',
        'viewer.prev': 'Previous image',
        'viewer.next': 'Next image',
        'viewer.close': 'Close',
        'viewer.counter': '{index} / {total}',
        'status.unavailable': 'Draft backup is unavailable, so pasted attachments will not survive switching conversations. Hover for the reason.',
      },
      zh: {
        'rail.group': '未发送的附件',
        'rail.scrollLeft': '向左滚动附件',
        'rail.scrollRight': '向右滚动附件',
        'image.pending': '待发送图片',
        'image.remove': '移除 {name}',
        'image.openOriginal': '查看大图',
        'file.label': '文件',
        'file.retry': '重新上传 {name}',
        'file.uploadFailed': '上传失败',
        'drop.title': '拖入文件或图片即可添加',
        'viewer.label': '图片查看',
        'viewer.prev': '上一张',
        'viewer.next': '下一张',
        'viewer.close': '关闭',
        'viewer.counter': '{index} / {total}',
        'status.unavailable': '草稿备份不可用，切走会话后粘贴的附件会丢失。悬停可看原因。',
      },
    }

    /** IndexedDB database and object store holding one record per Session. */
    const DB_NAME = 'dsh-draft-keepalive'
    const STORE = 'drafts'
    /** Quiet period before the current draft bytes are written. */
    const DEBOUNCE_MS = 300
    /** One Session's stored bytes are skipped entirely above this size. */
    const MAX_SESSION_BYTES = 25 * 1024 * 1024
    /** Stored records beyond this many are dropped, keeping the store bounded. */
    const MAX_SESSIONS = 40
    /** How long to wait for the Conversation service to register after mount. */
    const SERVICE_RETRIES = 20
    const SERVICE_RETRY_MS = 500
    /** Records older than this are dropped on the next write. */
    const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

    /** Assigned by `apply`. */
    let conversation
    let sessions
    /** The plugin context, kept so services can be resolved when they are used. */
    let appCtx = null
    /** Translator bound to the locale service, when it is reachable. */
    let bound = null
    /** Active locale id, used by the built-in fallback dictionary. */
    let language = 'en'

    /**
     * Resolve one service at the moment it is needed.
     *
     * Resolving once in `apply` is what broke this plugin on DSH 0.3.0-rc.1: the
     * client half loads with `immediately: true`, so a service that registers a
     * moment later read as absent and stayed absent for the life of the page.
     * @param name - service key.
     * @returns the service, or undefined while it is not there yet.
     */
    function service(name) {
      try {
        return appCtx === null || typeof appCtx.get !== 'function' ? undefined : appCtx.get(name)
      } catch (_error) {
        return undefined
      }
    }

    /**
     * The Conversation service, when it is usable.
     * @returns the service, or undefined when it is missing or incomplete.
     */
    function conversationService() {
      if (conversation === undefined) conversation = service('conversation')
      return conversation !== undefined && typeof conversation.createDrafts === 'function'
        ? conversation
        : undefined
    }

    /**
     * Translate one string, falling back to this plugin's own dictionary when
     * the locale service is absent or has no entry for the key.
     * @param key - dictionary key.
     * @param params - interpolation values.
     * @returns the localized text, never a bare key when a dictionary has it.
     */
    function t(key, params = {}) {
      // Both are read on use: the locale service can register after this plugin
      // does, and a value sampled once at apply time froze the UI in English.
      if (bound === null) bindLocale()
      if (bound !== null) {
        try {
          const text = bound(key, params)
          if (typeof text === 'string' && text !== '' && text !== key) return text
        } catch (_error) {
          // Fall through to the built-in dictionary.
        }
      }
      const short = String(readLanguage()).toLowerCase()
      const dictionary = DICTS[short] ?? DICTS[short.split('-')[0]] ?? DICTS.en
      return interpolate(dictionary[key] ?? key, params)
    }

    /**
     * Read the active locale id, refreshing the cached value when it appears.
     * @returns the locale id used for the built-in dictionaries.
     */
    function readLanguage() {
      const locale = service('locale')
      if (locale !== undefined && typeof locale.getLocale === 'function') {
        try {
          const snapshot = locale.getLocale()
          const id = snapshot?.id ?? snapshot?.locale ?? snapshot?.language
          if (typeof id === 'string' && id !== '') language = id
        } catch (_error) {
          // Keep the last known id.
        }
      }
      return language
    }

    /** Bind the translator once the locale service exposes one. */
    function bindLocale() {
      const locale = service('locale')
      if (locale === undefined || typeof locale.bind !== 'function') return
      try {
        bound = locale.bind(NS)
      } catch (_error) {
        bound = null
      }
    }

    /**
     * Replace {name} placeholders.
     * @param template - text with placeholders.
     * @param params - values by placeholder name.
     * @returns the filled text.
     */
    function interpolate(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (match, name) => (
        params[name] === undefined ? match : String(params[name])
      ))
    }

    /** Enlarged viewer state shared by the rail (opener) and the overlay (renderer). */
    const viewer = {
      state: null,
      listeners: new Set(),
      open(items, index) { this.state = { items, index }; this.emit() },
      move(delta) {
        if (this.state === null) return
        const total = this.state.items.length
        this.state = { ...this.state, index: (this.state.index + delta + total) % total }
        this.emit()
      },
      close() { this.state = null; this.emit() },
      emit() { for (const listener of [...this.listeners]) listener() },
      subscribe(listener) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
    }

    /**
     * Storage health, mirrored into the composer dock.
     *
     * Draft persistence used to fail silently: every IndexedDB failure became
     * `resolve(null)` and the feature degraded to a no-op with nothing in the
     * UI to show it. Drafts then vanished on the next switch, which reads as
     * "the plugin stopped working" weeks later. Anything that stops storage now
     * also reports here, and the dock renders the reason.
     */
    const storageStatus = {
      state: { failed: false, reason: '' },
      listeners: new Set(),
      set(next) {
        if (this.state.failed === next.failed && this.state.reason === next.reason) return
        this.state = next
        for (const listener of [...this.listeners]) listener()
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      },
    }

    /**
     * Record why storage is unusable, once per distinct reason.
     * @param error - whatever the storage layer threw or reported.
     */
    function reportStorageFailure(error) {
      // `instanceof Error` is realm-bound: an error raised inside another
      // context (or a plain rejection reason) is not an instance of this
      // realm's Error, and reading `.message` off it is what actually works.
      const reason = typeof error?.message === 'string' && error.message !== ''
        ? error.message
        : typeof error === 'string' && error !== '' ? error : 'unknown storage error'
      if (storageStatus.state.failed && storageStatus.state.reason === reason) return
      console.warn('[dsh-draft-keepalive] storage unavailable:', reason, error)
      storageStatus.set({ failed: true, reason })
    }

    /** Drop a reported failure once storage works again. */
    function clearStorageFailure() {
      if (!storageStatus.state.failed) return
      storageStatus.set({ failed: false, reason: '' })
    }

    let opening = null

    /**
     * Open the plugin database lazily.
     * @returns the database, or null when IndexedDB is unavailable.
     */
    function openDb() {
      if (opening !== null) return opening
      opening = new Promise((resolve) => {
        try {
          if (typeof indexedDB === 'undefined') { reportStorageFailure('IndexedDB is not available here'); resolve(null); return }
          const request = indexedDB.open(DB_NAME, 1)
          request.onupgradeneeded = () => {
            const database = request.result
            if (!database.objectStoreNames.contains(STORE)) {
              database.createObjectStore(STORE, { keyPath: 'sessionId' })
            }
          }
          request.onsuccess = () => {
            console.info('[dsh-draft-keepalive] storage ready')
            clearStorageFailure()
            resolve(request.result)
          }
          request.onerror = () => { reportStorageFailure(request.error); resolve(null) }
          request.onblocked = () => { reportStorageFailure('blocked by another window'); resolve(null) }
        } catch (error) { reportStorageFailure(error); resolve(null) }
      })
      return opening
    }

    /**
     * Run one request inside a transaction and wait for it to settle.
     * @param mode - transaction mode.
     * @param run - receives the store and returns its request.
     * @returns the request result, or undefined on any failure.
     */
    async function withStore(mode, run) {
      const database = await openDb()
      if (database === null) return undefined
      return await new Promise((resolve) => {
        try {
          const transaction = database.transaction(STORE, mode)
          let result
          const request = run(transaction.objectStore(STORE))
          if (request !== undefined && request !== null) {
            request.onsuccess = () => { result = request.result }
          }
          transaction.oncomplete = () => { resolve(result) }
          transaction.onerror = () => { reportStorageFailure(transaction.error); resolve(undefined) }
          transaction.onabort = () => { reportStorageFailure(transaction.error ?? 'transaction aborted'); resolve(undefined) }
        } catch (error) { reportStorageFailure(error); resolve(undefined) }
      })
    }

    const readRecord = sessionId => withStore('readonly', store => store.get(sessionId))
    const deleteRecord = sessionId => withStore('readwrite', store => store.delete(sessionId))
    const writeRecord = record => withStore('readwrite', store => store.put(record))

    /**
     * Drop records past the age limit or over the session cap.
     * @param keepSessionId - the Session just written, never dropped here.
     */
    async function pruneRecords(keepSessionId) {
      const records = await withStore('readonly', store => store.getAll())
      if (!Array.isArray(records)) return
      const now = Date.now()
      const ordered = records.slice().sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
      for (const [index, record] of ordered.entries()) {
        if (record.sessionId === keepSessionId) continue
        if (index < MAX_SESSIONS && now - (record.savedAt ?? 0) <= MAX_AGE_MS) continue
        await deleteRecord(record.sessionId)
      }
    }

    /**
     * Read the live bytes of one Session's current draft attachments.
     * @param ids - ordered draft attachment ids.
     * @returns serialized files, an empty array for none, or null over the size budget.
     */
    async function serializeAttachments(ids) {
      const service_ = conversationService()
      if (service_ === undefined) return null
      const attachments = service_.resolveDraftAttachments(ids)
      if (!Array.isArray(attachments) || attachments.length === 0) return []
      const files = []
      let total = 0
      for (const attachment of attachments) {
        const file = attachment.file
        if (file === undefined || typeof file.arrayBuffer !== 'function') return null
        const bytes = await file.arrayBuffer()
        total += bytes.byteLength
        if (total > MAX_SESSION_BYTES) return null
        files.push({ name: file.name === '' ? 'attachment' : file.name, type: file.type, bytes })
      }
      return files
    }

    /**
     * Write or clear one Session's stored draft.
     * @param sessionId - Session identity.
     * @param ids - the Session's current draft attachment ids.
     */
    async function persistDraft(sessionId, ids) {
      if (sessionId === undefined) return
      try {
        if (ids.length === 0) { await deleteRecord(sessionId); return }
        const files = await serializeAttachments(ids)
        if (files === null || files.length === 0) return
        await writeRecord({ sessionId, savedAt: Date.now(), files })
        await pruneRecords(sessionId)
      } catch (error) {
        console.warn('[dsh-draft-keepalive] persist skipped:', error)
      }
    }

    /**
     * Rebuild stored attachments through the official draft channel.
     * @param sessionId - Session identity.
     * @param actions - the Session's input action face.
     * @param stillEmpty - returns whether the composer is still attachment-free.
     */
    async function restoreDraft(sessionId, actions, stillEmpty) {
      try {
        const record = await readRecord(sessionId)
        if (record === undefined || record === null) return
        if (!Array.isArray(record.files) || record.files.length === 0) return
        if (!stillEmpty()) return
        const files = record.files.map(file => new File([file.bytes], file.name, { type: file.type }))
        const live = conversationService()
        if (live === undefined) return
        if (sessions === undefined) sessions = service('sessions')
        const ordinary = sessions?.binding(sessionId)?.session?.getSnapshot?.().subagent === null
        const drafts = live.createDrafts(sessionId, files, ordinary === true)
        if (!Array.isArray(drafts) || drafts.length === 0) return
        if (!actions.addAttachments(drafts.map(draft => draft.id))) {
          live.releaseDraftAttachments(drafts)
        }
      } catch (error) {
        console.warn('[dsh-draft-keepalive] restore skipped:', error)
      }
    }

    /** Inline styles; rendered as an element so unmounting removes them. */
    const STYLE = `
.dsh-dk-rail{min-width:0;padding:2px 10px 0;margin-bottom:-6px}
.dsh-dk-root{position:relative;min-width:0}
.dsh-dk-track{display:flex;align-items:stretch;gap:10px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
.dsh-dk-track::-webkit-scrollbar{display:none}
.dsh-dk-item{flex:none;height:64px;position:relative;width:64px}
.dsh-dk-thumb{width:64px;height:64px;padding:0;overflow:hidden;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);cursor:zoom-in}
.dsh-dk-thumb img{display:block;width:100%;height:100%;object-fit:cover}
.dsh-dk-thumb[data-failed]{border-color:var(--dsw-alias-state-error-primary);cursor:pointer}
.dsh-dk-thumb[data-failed] img{opacity:.4}
.dsh-dk-remove{position:absolute;top:4px;right:4px;z-index:1;display:grid;place-items:center;width:18px;height:18px;padding:0;border:none;border-radius:50%;background:var(--dsw-alias-button-contrast-fill,#000c);color:var(--dsw-alias-label-primary-inverted,#fff);cursor:pointer}
.dsh-dk-track-progress{position:absolute;right:8px;bottom:6px;left:8px;overflow:hidden;height:2px;border-radius:1px;background:var(--dsw-alias-bg-overlay);pointer-events:none}
.dsh-dk-track-progress span{display:block;height:100%;border-radius:inherit;background:var(--dsw-alias-brand-primary)}
.dsh-dk-file{width:240px;height:64px;display:flex;flex-direction:column;justify-content:center;gap:2px;padding:8px 24px 8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;text-align:left}
.dsh-dk-file-name{font-size:13px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-dk-file-meta{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-dk-arrow{position:absolute;top:50%;transform:translateY(-50%);z-index:2;display:grid;place-items:center;width:20px;height:20px;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-secondary);cursor:pointer;box-shadow:0 1px 3px #0002}
.dsh-dk-arrow[data-side=left]{left:-6px}
.dsh-dk-arrow[data-side=right]{right:-6px}
.dsh-dk-drop{position:fixed;inset:0;z-index:60;display:grid;place-items:center;background:color-mix(in srgb,var(--dsw-alias-bg-base) 72%,transparent);backdrop-filter:blur(2px)}
.dsh-dk-drop-card{padding:18px 26px;border:1px dashed var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);font-size:13px}
.dsh-dk-viewer{position:fixed;inset:0;z-index:70;display:grid;place-items:center;background:#000c}
.dsh-dk-viewer-img{max-width:min(92vw,1600px);max-height:86vh;object-fit:contain;border-radius:8px;box-shadow:0 12px 40px #0008}
.dsh-dk-viewer-btn{position:absolute;top:50%;transform:translateY(-50%);width:44px;height:44px;display:grid;place-items:center;padding:0;border:0;border-radius:50%;background:#ffffff1f;color:#fff;font-size:22px;line-height:1;cursor:pointer}
.dsh-dk-viewer-btn:hover{background:#ffffff33}
.dsh-dk-viewer-btn[data-side=left]{left:24px}
.dsh-dk-viewer-btn[data-side=right]{right:24px}
.dsh-dk-viewer-bar{position:absolute;bottom:24px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:14px;padding:8px 14px;border-radius:999px;background:#000000b3;color:#fff;font-size:13px;font-variant-numeric:tabular-nums}
.dsh-dk-viewer-close{border:0;background:transparent;color:#fff;font-size:13px;cursor:pointer;padding:0}
`

    /**
     * Dock sentinel: mirrors unsent attachments into IndexedDB and restores them.
     * Renders nothing.
     * @param props - Session props and the input action face.
     * @returns null.
     */
    function DraftKeepAlive(props) {
      const sessionId = props.sessionId
      const actions = props.inputActions
      const input = props.useInput(snapshot => snapshot)
      const ids = Array.isArray(input.attachmentIds) ? input.attachmentIds : []
      const key = ids.join(',')
      const usable = actions !== undefined && typeof actions.addAttachments === 'function'
      if (!usable) reportStorageFailure('inputActions.addAttachments is unavailable in this slot')
      const settled = React.useRef(!usable)
      const latest = React.useRef({ sessionId, ids })
      latest.current = { sessionId, ids }

      React.useEffect(() => {
        if (!usable || sessionId === undefined) return undefined
        let cancelled = false
        // The Conversation service can register after this plugin mounts, so a
        // missing one is retried instead of reported: on DSH 0.3.0-rc.1 the
        // single early sample turned a load-order race into a permanent failure.
        const attempt = remaining => {
          if (cancelled) return
          if (conversationService() === undefined) {
            if (remaining > 0) {
              setTimeout(() => { attempt(remaining - 1) }, SERVICE_RETRY_MS)
            } else {
              reportStorageFailure('conversation service never arrived')
            }
            return
          }
          void restoreDraft(sessionId, actions, () => latest.current.ids.length === 0)
            .finally(() => { if (!cancelled) settled.current = true })
        }
        attempt(SERVICE_RETRIES)
        return () => { cancelled = true }
      }, [usable, sessionId])

      React.useEffect(() => {
        if (!usable) return undefined
        if (ids.length === 0 && !settled.current) return undefined
        const timer = setTimeout(() => { void persistDraft(sessionId, ids) }, DEBOUNCE_MS)
        return () => { clearTimeout(timer) }
      }, [usable, sessionId, key])

      React.useEffect(() => () => {
        if (!usable) return
        const { sessionId: id, ids: last } = latest.current
        if (id === undefined || last.length === 0) return
        void persistDraft(id, last)
      }, [usable])

      const [storage, setStorage] = React.useState(storageStatus.state)
      React.useEffect(() => {
        // Read the current state back before subscribing: the restore effect
        // above runs first and can report a failure synchronously, which would
        // otherwise be delivered while nothing was listening.
        setStorage(storageStatus.state)
        return storageStatus.subscribe(() => { setStorage(storageStatus.state) })
      }, [])

      if (!storage.failed) return null
      return React.createElement('div', {
        className: 'dsh-dk-notice',
        role: 'status',
        title: storage.reason,
        style: {
          margin: '0 10px 6px',
          padding: '6px 10px',
          border: '.5px solid var(--dsw-alias-state-error-primary, #d33)',
          borderRadius: '8px',
          background: 'var(--dsw-alias-bg-layer-2)',
          color: 'var(--dsw-alias-label-secondary)',
          fontSize: '12px',
          lineHeight: '1.4',
        },
      }, t('status.unavailable'))
    }

    /**
     * Replacement composer rail: the shipped thumbnails and file cards, with a
     * zoom-in that opens this plugin's own viewer instead of the single-image one.
     * @param props - owner attachment props plus the injected file-drag reader.
     * @returns the rail, the drop hint, and nothing when the draft is empty.
     */
    function ComposerRail(props) {
      const attachments = Array.isArray(props.attachments) ? props.attachments : []
      const uploads = props.uploads ?? {}
      const canAcceptDrop = props.canAcceptDrop === true
      const [dragActive, setDragActive] = React.useState(false)
      const depth = React.useRef(0)
      const trackRef = React.useRef(null)
      const [edges, setEdges] = React.useState({ left: false, right: false })

      const images = React.useMemo(
        () => attachments
          .filter(attachment => attachment.kind === 'image' && typeof attachment.previewUrl === 'string')
          .map(attachment => ({
            id: attachment.id,
            src: attachment.previewUrl,
            name: attachment.file?.name ?? '',
          })),
        [attachments.map(attachment => attachment.id).join(',')],
      )

      const updateEdges = React.useCallback(() => {
        const element = trackRef.current
        if (element === null) return
        const left = element.scrollLeft > 1
        const right = element.scrollLeft < element.scrollWidth - element.clientWidth - 1
        setEdges(previous => (previous.left === left && previous.right === right ? previous : { left, right }))
      }, [])

      React.useEffect(() => {
        if (attachments.length === 0) return undefined
        updateEdges()
        const element = trackRef.current
        if (element === null) return undefined
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateEdges)
        observer?.observe(element)
        return () => { observer?.disconnect() }
      }, [attachments.length, updateEdges])

      // Whole-page drop intake, matching the shipped overlay's contract.
      React.useEffect(() => {
        const onDragEnter = (event) => {
          if (!canAcceptDrop || !hasFiles(event)) return
          event.preventDefault()
          depth.current += 1
          setDragActive(true)
        }
        const onDragOver = (event) => {
          if (!canAcceptDrop || !hasFiles(event)) return
          event.preventDefault()
        }
        const onDragLeave = (event) => {
          if (!canAcceptDrop || !hasFiles(event)) return
          depth.current = Math.max(0, depth.current - 1)
          if (depth.current === 0) setDragActive(false)
        }
        const onDrop = (event) => {
          depth.current = 0
          setDragActive(false)
          if (!canAcceptDrop || !hasFiles(event)) return
          event.preventDefault()
          const files = collectFiles(event, props.readFileDrag)
          if (files.length > 0) props.onAddFiles(files, new Set())
        }
        document.addEventListener('dragenter', onDragEnter)
        document.addEventListener('dragover', onDragOver)
        document.addEventListener('dragleave', onDragLeave)
        document.addEventListener('drop', onDrop)
        return () => {
          document.removeEventListener('dragenter', onDragEnter)
          document.removeEventListener('dragover', onDragOver)
          document.removeEventListener('dragleave', onDragLeave)
          document.removeEventListener('drop', onDrop)
        }
      }, [canAcceptDrop, props.onAddFiles, props.readFileDrag])

      if (attachments.length === 0 && !dragActive) return null

      const page = (direction) => {
        const element = trackRef.current
        if (element === null) return
        element.scrollBy({ left: direction * Math.max(element.clientWidth - 64, 200), behavior: 'smooth' })
      }

      return React.createElement(React.Fragment, null,
        React.createElement('style', { key: 'style' }, STYLE),
        dragActive
          ? React.createElement('div', { key: 'drop', className: 'dsh-dk-drop' },
            React.createElement('div', { className: 'dsh-dk-drop-card' }, t('drop.title')))
          : null,
        attachments.length === 0
          ? null
          : React.createElement('div', { key: 'rail', className: 'dsh-dk-rail' },
            React.createElement('div', { className: 'dsh-dk-root' },
              edges.left
                ? React.createElement('button', {
                  type: 'button', className: 'dsh-dk-arrow', 'data-side': 'left',
                  'aria-label': t('rail.scrollLeft'), onClick: () => { page(-1) },
                }, '\u2039')
                : null,
              React.createElement('div', {
                className: 'dsh-dk-track',
                role: 'group',
                'aria-label': t('rail.group'),
                ref: trackRef,
                onScroll: updateEdges,
              }, attachments.map((attachment, position) => renderAttachment({
                attachment,
                upload: uploads[attachment.id],
                t,
                failureText: props.uploadFailureText,
                onRemove: () => { props.onRemoveAttachment(attachment.id) },
                onRetry: () => { props.onRetryFile(attachment.id) },
                onOpen: attachment.kind === 'image'
                  ? () => {
                    const index = images.findIndex(image => image.id === attachment.id)
                    if (index >= 0) viewer.open(images, index)
                  }
                  : undefined,
                position,
              }))),
              edges.right
                ? React.createElement('button', {
                  type: 'button', className: 'dsh-dk-arrow', 'data-side': 'right',
                  'aria-label': t('rail.scrollRight'), onClick: () => { page(1) },
                }, '\u203a')
                : null)))
    }

    /**
     * Render one rail attachment.
     * @param input - attachment, upload state and callbacks.
     * @returns the thumbnail or file card element.
     */
    function renderAttachment(input) {
      const { attachment, upload, onRemove, onRetry, onOpen, failureText } = input
      const uploading = upload?.status === 'uploading'
      const failed = upload?.status === 'error'
      // A refused upload carries a `reason` and cannot be retried; the slot owner
      // hands us the localized text naming the limit. Dropping it showed a flat
      // "upload failed" for every refusal, which the takeover used to do.
      const refused = failed && upload.reason !== undefined
      const reason = refused && typeof failureText === 'function' ? failureText(upload.reason) : undefined
      const failureLabel = reason ?? t('file.uploadFailed')
      const progress = React.createElement('span', { className: 'dsh-dk-track-progress', key: 'progress' },
        React.createElement('span', {
          style: uploading && upload.total !== undefined && upload.total > 0
            ? { width: `${String(Math.min(1, upload.loaded / upload.total) * 100)}%` }
            : { width: '35%' },
        }))

      if (attachment.kind === 'file') {
        return React.createElement('div', { className: 'dsh-dk-item', key: attachment.id },
          React.createElement('button', {
            type: 'button',
            className: 'dsh-dk-file',
            title: failed ? failureLabel : attachment.file.name,
            'aria-label': failed ? failureLabel : undefined,
            onClick: refused ? undefined : failed ? onRetry : undefined,
          },
          React.createElement('span', { className: 'dsh-dk-file-name' }, attachment.file.name || t('file.label')),
          React.createElement('span', { className: 'dsh-dk-file-meta' },
            failed ? failureLabel : uploading ? '' : `${String(Math.max(1, Math.round(attachment.file.size / 1024)))} KB`),
          uploading ? progress : null),
          React.createElement('button', {
            type: 'button',
            className: 'dsh-dk-remove',
            'aria-label': t('image.remove', { name: attachment.file.name || t('file.label') }),
            onClick: onRemove,
          }, '\u00d7'))
      }

      const name = attachment.file.name || t('image.pending')
      return React.createElement('div', { className: 'dsh-dk-item', key: attachment.id },
        React.createElement('button', {
          type: 'button',
          className: 'dsh-dk-thumb',
          title: failed ? failureLabel : t('image.openOriginal'),
          'aria-label': failed ? failureLabel : undefined,
          'data-failed': failed ? 'true' : undefined,
          onClick: refused ? undefined : failed ? onRetry : onOpen,
        }, React.createElement('img', { src: attachment.previewUrl, alt: name })),
        uploading ? progress : null,
        React.createElement('button', {
          type: 'button',
          className: 'dsh-dk-remove',
          'aria-label': t('image.remove', { name }),
          onClick: onRemove,
        }, '\u00d7'))
    }

    /**
     * Root overlay hosting the enlarged viewer above every column.
     * @returns the viewer markup, or null while closed.
     */
    function DraftViewer() {
      // Re-render on every viewer change: opening, stepping, and closing all
      // publish through this subscription, so the index must drive a render too.
      const [, bump] = React.useState(0)

      React.useEffect(() => {
        return viewer.subscribe(() => { bump(previous => previous + 1) })
      }, [])

      const state = viewer.state

      React.useEffect(() => {
        if (state === null) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') { viewer.close(); return }
          if (event.key === 'ArrowLeft') { event.preventDefault(); viewer.move(-1); return }
          if (event.key === 'ArrowRight') { event.preventDefault(); viewer.move(1) }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => { window.removeEventListener('keydown', onKeyDown) }
      }, [state === null])

      if (state === null || state.items.length === 0) return null
      const total = state.items.length
      const current = state.items[Math.min(state.index, total - 1)]

      return React.createElement(React.Fragment, null,
        React.createElement('style', { key: 'style' }, STYLE),
        React.createElement('div', {
          key: 'viewer',
          className: 'dsh-dk-viewer',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('viewer.label'),
          onClick: (event) => { if (event.target === event.currentTarget) viewer.close() },
        },
        React.createElement('img', { className: 'dsh-dk-viewer-img', src: current.src, alt: current.name }),
        total > 1
          ? React.createElement('button', {
            type: 'button', className: 'dsh-dk-viewer-btn', 'data-side': 'left',
            'aria-label': t('viewer.prev'), onClick: (event) => { event.stopPropagation(); viewer.move(-1) },
          }, '\u2039')
          : null,
        total > 1
          ? React.createElement('button', {
            type: 'button', className: 'dsh-dk-viewer-btn', 'data-side': 'right',
            'aria-label': t('viewer.next'), onClick: (event) => { event.stopPropagation(); viewer.move(1) },
          }, '\u203a')
          : null,
        React.createElement('div', { className: 'dsh-dk-viewer-bar', onClick: event => { event.stopPropagation() } },
          t('viewer.counter', { index: Math.min(state.index, total - 1) + 1, total }),
          React.createElement('button', {
            type: 'button', className: 'dsh-dk-viewer-close', onClick: () => { viewer.close() },
          }, t('viewer.close')))))
    }

    /**
     * Whether a drag event can carry files.
     * @param event - drag event.
     * @returns true when files are involved.
     */
    function hasFiles(event) {
      const types = event.dataTransfer?.types
      if (types === undefined || types === null) return false
      return Array.from(types).includes('Files')
    }

    /**
     * Collect dropped files, honoring an internal drag token when available.
     * @param event - drop event.
     * @param readFileDrag - optional internal-drag reader.
     * @returns the files to intake.
     */
    function collectFiles(event, readFileDrag) {
      const files = []
      try {
        if (typeof readFileDrag === 'function') {
          const internal = readFileDrag(event.dataTransfer)
          if (internal !== undefined && internal !== null) files.push(internal)
        }
      } catch (_error) { /* token absent: fall through to plain files */ }
      const dropped = event.dataTransfer?.files
      if (dropped !== undefined && dropped !== null) {
        for (const file of Array.from(dropped)) {
          if (!files.includes(file)) files.push(file)
        }
      }
      return files
    }

    return {
      inject: ['slots', 'sessions'],
      apply(ctx) {
        /**
         * Run one registration without letting it take the others down.
         * @param label - name used in the warning.
         * @param run - the registration to attempt.
         */
        const guard = (label, run) => {
          try {
            run()
          } catch (error) {
            console.warn(`[dsh-draft-keepalive] ${label} unavailable:`, error)
          }
        }

        appCtx = ctx
        // Not sampled once any more: services register after an `immediately`
        // plugin loads, so a missing service now only means "not yet".
        conversation = service('conversation')
        sessions = service('sessions')
        const locale = ctx.get('locale')
        if (locale !== undefined) {
          try {
            const snapshot = typeof locale.getLocale === 'function' ? locale.getLocale() : undefined
            const id = snapshot?.id ?? snapshot?.locale ?? snapshot?.language
            if (typeof id === 'string' && id !== '') language = id
          } catch (_error) {
            // Keep the default language id.
          }
          // Register directly rather than inside an effect: a rejected effect
          // would leave the dictionary missing and every string would render
          // as its bare key.
          if (typeof locale.register === 'function') {
            for (const [code, dictionary] of Object.entries(DICTS)) {
              try {
                const dispose = locale.register(NS, code, dictionary)
                if (typeof dispose === 'function') guard(`${code} dictionary cleanup`, () => { ctx.effect(() => dispose) })
              } catch (error) {
                console.warn(`[dsh-draft-keepalive] ${code} dictionary rejected:`, error)
              }
            }
          }
          if (typeof locale.bind === 'function') {
            try {
              bound = locale.bind(NS)
            } catch (error) {
              console.warn('[dsh-draft-keepalive] locale binding failed; using built-in copy:', error)
            }
          }
        }

        // Draft persistence: an invisible dock entry, independent of everything else.
        guard('dock sentinel', () => {
          ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
            name: 'conversation.input.dock',
            id: 'draft-keepalive',
            order: 90,
          }, DraftKeepAlive))
        })

        // The enlarged viewer lives on the frame-wide overlay, outside the composer card.
        guard('viewer overlay', () => {
          ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: 'draft-keepalive-viewer',
            order: 200,
          }, DraftViewer))
        })

        // Replace the shipped composer rail. Lower priority wins in this slot
        // system (ascending order, first active occupant renders), so going
        // negative is what actually displaces the shipped rail.
        guard('composer rail', () => {
          const fileDrag = ctx.get('fileDrag')
          ctx.slots.inject('conversation.input.attachments', () => ctx.slots.register({
            name: 'conversation.input.attachments',
            priority: -100,
            ...(fileDrag === undefined || typeof fileDrag.read !== 'function'
              ? {}
              : { inject: () => ({ readFileDrag: fileDrag.read }) }),
          }, ComposerRail))
        })
      },
    }
  },
})
