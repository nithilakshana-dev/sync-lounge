export const SEARCH_STATUSES = new Set([
  'idle',
  'searching',
  'results',
  'empty',
  'error',
]);

export const CALL_STATES = new Set([
  'idle',
  'requesting-permission',
  'ringing',
  'incoming',
  'connecting',
  'connected',
  'declined',
  'cancelled',
  'timed-out',
  'failed',
]);

export const HISTORY_STATUSES = new Set(['loading', 'loaded', 'empty', 'error']);

const callTransitions = {
  idle: ['requesting-permission', 'incoming'],
  'requesting-permission': ['ringing', 'connecting', 'declined', 'cancelled', 'failed'],
  ringing: ['connecting', 'connected', 'declined', 'cancelled', 'timed-out', 'failed'],
  incoming: ['requesting-permission', 'declined', 'cancelled', 'timed-out', 'failed'],
  connecting: ['connected', 'declined', 'cancelled', 'timed-out', 'failed'],
  connected: ['cancelled', 'failed'],
  declined: ['idle', 'incoming', 'requesting-permission'],
  cancelled: ['idle', 'incoming', 'requesting-permission'],
  'timed-out': ['idle', 'incoming', 'requesting-permission'],
  failed: ['idle', 'incoming', 'requesting-permission'],
};

export function searchStateReducer(current, action) {
  const next = typeof action === 'function' ? action(current) : action;
  if (!next || !SEARCH_STATUSES.has(next.status)) return current;
  return {
    status: next.status,
    query: typeof next.query === 'string' ? next.query : '',
    error: typeof next.error === 'string' ? next.error : '',
    user: next.user || null,
    canRetry: Boolean(next.canRetry),
    retryOnSuccess: Boolean(next.retryOnSuccess),
  };
}

export function callLifecycleReducer(current, action) {
  const next = typeof action === 'function' ? action(current) : action;
  if (!CALL_STATES.has(next)) return current;
  if (next === current || callTransitions[current]?.includes(next)) return next;
  return current;
}

export function historyStatusReducer(current, action) {
  const next = typeof action === 'function' ? action(current) : action;
  return HISTORY_STATUSES.has(next) ? next : current;
}

export function musicInvitationReducer(current, action) {
  if (action?.type === 'clear') return null;
  if (action?.type === 'dismiss') {
    return current?.invitationId === action.invitationId ? null : current;
  }
  if (action?.type === 'receive') {
    const invitation = action.invitation;
    if (!invitation?.invitationId || !invitation?.roomId || !invitation?.host?.id) {
      return current;
    }
    if (current?.invitationId === invitation.invitationId) return current;
    return invitation;
  }
  return current;
}
