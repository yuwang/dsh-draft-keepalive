window.__ModuleLoader__.load({
  id: 'dsh-draft-keepalive',
  factory(require) {
    const React = require('react');

    /**
     * How long one Session keeps its unsent attachments after you leave it.
     * The attachments live in browser memory only, so this bounds that memory.
     */
    const RETAIN_TTL_MS = 2 * 60 * 60 * 1000;
    /** How many Sessions may hold unsent attachments at the same time. */
    const MAX_RETAINED_SESSIONS = 8;

    /** Sessions whose Client scope this plugin keeps alive, oldest first. */
    const held = new Map();
    /** The Client sessions service, assigned by `apply`. */
    let sessions;

    function armExpiry(sessionId) {
      return setTimeout(() => { release(sessionId) }, RETAIN_TTL_MS);
    }

    /**
     * Drop the reference that keeps one Session's composer alive.
     * @param sessionId - the Session to stop holding.
     */
    function release(sessionId) {
      const entry = held.get(sessionId);
      if (entry === undefined) return;
      held.delete(sessionId);
      clearTimeout(entry.timer);
      try {
        entry.reference.release();
      } catch (_error) {
        // The generation already went away, so nothing is left to release.
      }
    }

    /**
     * Hold one Session's Client scope so its input shell and draft attachments survive.
     * @param sessionId - the Session whose composer must stay alive.
     */
    function acquire(sessionId) {
      const existing = held.get(sessionId);
      if (existing !== undefined) {
        clearTimeout(existing.timer);
        existing.timer = armExpiry(sessionId);
        return;
      }
      if (held.size >= MAX_RETAINED_SESSIONS) {
        const oldest = held.keys().next();
        if (oldest.done !== true) release(oldest.value);
      }
      try {
        const reference = sessions.retain(sessionId, { source: 'draftAttachments' })
        held.set(sessionId, { reference, timer: armExpiry(sessionId) });
      } catch (_error) {
        // A Session that is already gone cannot keep a draft.
      }
    }

    /**
     * Invisible dock entry: it renders nothing and only watches the draft attachment count.
     * @param props - Session props and the `useInput` selector hook.
     * @returns null, so the entry adds no layout.
     */
    function DraftAttachmentKeepAlive(props) {
      const sessionId = props.sessionId;
      const input = props.useInput(snapshot => snapshot);
      const unsent = input.attachmentIds.length;
      React.useEffect(() => {
        if (sessionId === undefined) return;
        if (unsent > 0) acquire(sessionId);
        else release(sessionId);
      }, [sessionId, unsent]);
      return null;
    }

    return {
      inject: ['slots', 'sessions'],
      apply(ctx) {
        sessions = ctx.sessions;
        ctx.effect(() => () => {
          for (const sessionId of [...held.keys()]) release(sessionId);
        });
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'draft-keepalive',
          order: 90,
        }, DraftAttachmentKeepAlive));
      },
    };
  },
});
