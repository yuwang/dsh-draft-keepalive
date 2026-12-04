window.__ModuleLoader__.load({
  id: 'dsh-draft-keepalive',
  factory(require) {
    const React = require('react')

    /** IndexedDB database and object store holding one record per Session. */
    const DB_NAME = 'dsh-draft-keepalive'
    const STORE = 'drafts'
    /** Quiet period before the current draft bytes are written. */
    const DEBOUNCE_MS = 300
    /** One Session's stored bytes are skipped entirely above this size. */
    const MAX_SESSION_BYTES = 25 * 1024 * 1024
    /** Stored records beyond this many are dropped, keeping the store bounded. */
    const MAX_SESSIONS = 40
    /** Records older than this are dropped on the next write. */
    const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

    /** Assigned by `apply`; the component reads them through this closure. */
    let conversation
    let sessions

    let opening = null

    /**
     * Open the plugin database lazily.
     * @returns the database, or null when IndexedDB is unavailable.
     */
    function openDb() {
      if (opening !== null) return opening
      opening = new Promise((resolve) => {
        try {
          if (typeof indexedDB === 'undefined') {
            resolve(null)
            return
          }
          const request = indexedDB.open(DB_NAME, 1)
          request.onupgradeneeded = () => {
            const database = request.result
            if (!database.objectStoreNames.contains(STORE)) {
              database.createObjectStore(STORE, { keyPath: 'sessionId' })
            }
          }
          request.onsuccess = () => { resolve(request.result) }
          request.onerror = () => { resolve(null) }
          request.onblocked = () => { resolve(null) }
        } catch (_error) {
          resolve(null)
        }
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
          transaction.onerror = () => { resolve(undefined) }
          transaction.onabort = () => { resolve(undefined) }
        } catch (_error) {
          resolve(undefined)
        }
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
      const attachments = conversation.resolveDraftAttachments(ids)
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
        if (ids.length === 0) {
          await deleteRecord(sessionId)
          return
        }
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
        const ordinary = sessions?.binding(sessionId)?.session?.getSnapshot?.().subagent === null
        const drafts = conversation.createDrafts(sessionId, files, ordinary === true)
        if (!Array.isArray(drafts) || drafts.length === 0) return
        if (!actions.addAttachments(drafts.map(draft => draft.id))) {
          conversation.releaseDraftAttachments(drafts)
        }
      } catch (error) {
        console.warn('[dsh-draft-keepalive] restore skipped:', error)
      }
    }

    /**
     * Invisible Session dock entry: mirrors unsent draft attachments into IndexedDB
     * and rebuilds them on return through the official draft channel.
     * @param props - Session props, the `useInput` hook, and the input action face.
     * @returns null, so the entry adds no layout.
     */
    function DraftKeepAlive(props) {
      const sessionId = props.sessionId
      const actions = props.inputActions
      const input = props.useInput(snapshot => snapshot)
      const ids = Array.isArray(input.attachmentIds) ? input.attachmentIds : []
      const key = ids.join(',')
      const usable = actions !== undefined && typeof actions.addAttachments === 'function'
      /** Mount-time restore owns the stored record until it settles. */
      const settled = React.useRef(!usable)
      /** Latest ids, so an unmount can flush what the user still had. */
      const latest = React.useRef({ sessionId, ids })
      latest.current = { sessionId, ids }

      // Restore once per mounted Session, before any persist can clear the record.
      React.useEffect(() => {
        if (!usable || sessionId === undefined) return undefined
        let cancelled = false
        void restoreDraft(sessionId, actions, () => latest.current.ids.length === 0)
          .finally(() => { if (!cancelled) settled.current = true })
        return () => { cancelled = true }
      }, [usable, sessionId])

      // Mirror the draft shortly after it changes. An empty draft only clears the
      // stored record once the mount-time restore has read it; a populated one can
      // be written immediately.
      React.useEffect(() => {
        if (!usable) return undefined
        if (ids.length === 0 && !settled.current) return undefined
        const timer = setTimeout(() => { void persistDraft(sessionId, ids) }, DEBOUNCE_MS)
        return () => { clearTimeout(timer) }
      }, [usable, sessionId, key])

      // Flush the last known draft when this Session's composer goes away.
      React.useEffect(() => () => {
        if (!usable) return
        const { sessionId: id, ids: last } = latest.current
        if (id === undefined || last.length === 0) return
        void persistDraft(id, last)
      }, [usable])

      return null
    }

    return {
      inject: ['slots', 'sessions'],
      apply(ctx) {
        conversation = ctx.get('conversation')
        if (conversation === undefined || typeof conversation.createDrafts !== 'function') {
          console.warn('[dsh-draft-keepalive] conversation service unavailable; plugin inactive')
          return
        }
        sessions = ctx.get('sessions')
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'draft-keepalive',
          order: 90,
        }, DraftKeepAlive))
      },
    }
  },
})
