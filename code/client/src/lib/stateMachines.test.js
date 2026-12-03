import { describe, expect, it } from 'vitest';
import {
  callLifecycleReducer,
  historyStatusReducer,
  musicInvitationReducer,
  searchStateReducer,
} from './stateMachines';

describe('UI state reducers', () => {
  it('keeps search status exclusive and rejects unknown states', () => {
    const empty = searchStateReducer(
      { status: 'searching', query: 'missing', error: '', user: null },
      { status: 'empty', query: 'missing' }
    );
    expect(empty).toMatchObject({
      status: 'empty',
      query: 'missing',
      error: '',
      user: null,
      canRetry: false,
    });
    expect(searchStateReducer(empty, { status: 'preparing', query: 'missing' })).toBe(empty);

    const failed = searchStateReducer(empty, (current) => ({
      ...current,
      status: 'error',
      error: 'Request timed out.',
      canRetry: true,
    }));
    expect(failed.status).toBe('error');
    expect(failed.canRetry).toBe(true);
  });

  it('allows valid call lifecycle transitions but keeps invalid transitions unchanged', () => {
    let state = callLifecycleReducer('idle', 'requesting-permission');
    state = callLifecycleReducer(state, 'ringing');
    state = callLifecycleReducer(state, 'connecting');
    state = callLifecycleReducer(state, 'connected');
    expect(state).toBe('connected');
    expect(callLifecycleReducer(state, 'incoming')).toBe('connected');
    expect(callLifecycleReducer(state, 'cancelled')).toBe('cancelled');
    expect(callLifecycleReducer('cancelled', 'idle')).toBe('idle');
  });

  it('models history loading, empty, loaded, and retry transitions', () => {
    expect(historyStatusReducer('loading', 'empty')).toBe('empty');
    expect(historyStatusReducer('empty', 'loaded')).toBe('loaded');
    expect(historyStatusReducer('error', 'loading')).toBe('loading');
    expect(historyStatusReducer('loading', 'unknown')).toBe('loading');
  });

  it('deduplicates invitations and only dismisses the matching invitation', () => {
    const invitation = {
      invitationId: 'invite-1',
      roomId: 'room-1',
      host: { id: 'host-1', username: 'Host' },
    };
    const current = musicInvitationReducer(null, { type: 'receive', invitation });
    expect(musicInvitationReducer(current, { type: 'receive', invitation })).toBe(current);
    expect(
      musicInvitationReducer(current, { type: 'dismiss', invitationId: 'other-invite' })
    ).toBe(current);
    expect(
      musicInvitationReducer(current, { type: 'dismiss', invitationId: 'invite-1' })
    ).toBeNull();
  });
});
