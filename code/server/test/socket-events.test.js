import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as createSocket } from 'socket.io-client';

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';

const { io, server } = await import('../index.js');
const clients = new Set();

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});

after(async () => {
  for (const client of clients) client.disconnect();
  await new Promise((resolve) => io.close(resolve));
});

function waitForEvent(socket, event, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, (...args) => {
      clearTimeout(timer);
      resolve(args[0]);
    });
  });
}

async function connectUser(id, username) {
  const client = createSocket(`http://127.0.0.1:${server.address().port}`, {
    forceNew: true,
    reconnection: false,
    transports: ['websocket'],
  });
  clients.add(client);
  await waitForEvent(client, 'connect');
  const presence = waitForEvent(client, 'online-users');
  client.emit('user:online', { id, peerId: `peer-${id}` });
  client.emit('get-online-users');
  const onlineIds = await presence;
  assert.ok(onlineIds.includes(id));
  return { client, id, username };
}

async function joinRoom(user, roomId) {
  const statePromise = waitForEvent(user.client, 'music:state');
  const ackPromise = new Promise((resolve, reject) => {
    user.client.timeout(1500).emit(
      'music:join',
      { roomId, user: { id: user.id, username: user.username } },
      (error, response) => {
        if (error) reject(error);
        else resolve(response);
      }
    );
  });
  const [state, ack] = await Promise.all([statePromise, ackPromise]);
  assert.deepEqual(ack, { ok: true });
  return state;
}

function acknowledge(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.timeout(1500).emit(event, payload, (error, response) => {
      if (error) reject(error);
      else resolve(response);
    });
  });
}

test('typing indicators relay only to the intended online user', async () => {
  const sender = await connectUser('qa-sender', 'Sender');
  const recipient = await connectUser('qa-recipient', 'Recipient');
  const typing = waitForEvent(recipient.client, 'dm:typing');
  const reaction = waitForEvent(recipient.client, 'dm:reaction');

  sender.client.emit('dm:typing', {
    senderId: sender.id,
    receiverId: recipient.id,
    isTyping: true,
  });

  assert.deepEqual(await typing, { senderId: sender.id, isTyping: true });
  sender.client.emit('dm:reaction', {
    senderId: sender.id,
    receiverId: recipient.id,
    messageId: 'message-1',
    emoji: '🔥',
    active: true,
  });
  assert.deepEqual(await reaction, {
    messageId: 'message-1',
    emoji: '🔥',
    active: true,
    userId: sender.id,
    senderId: sender.id,
    receiverId: recipient.id,
  });
});

test('read receipts relay to the message sender from the authenticated reader socket', async () => {
  const sender = await connectUser('qa-read-sender', 'Sender');
  const reader = await connectUser('qa-read-reader', 'Reader');
  const seen = waitForEvent(sender.client, 'dm:seen');
  reader.client.emit('dm:read', {
    readerId: reader.id,
    senderId: sender.id,
  });
  assert.deepEqual(await seen, {
    readerId: reader.id,
    senderId: sender.id,
  });
});

test('message sends persist and relay replies with client IDs to both sessions', async () => {
  const sender = await connectUser('qa-message-sender', 'Sender');
  const recipient = await connectUser('qa-message-recipient', 'Recipient');
  const originalFetch = globalThis.fetch;
  const persisted = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/messages') && options.method === 'POST') {
      const [message] = JSON.parse(options.body);
      persisted.push(message);
      return new Response(JSON.stringify({
        id: 'qa-message-saved',
        ...message,
        created_at: new Date().toISOString(),
      }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.pathname.endsWith('/users')) {
      return new Response(JSON.stringify([
        { id: sender.id, username: sender.username, tag_code: '1001', full_handle: 'Sender#1001' },
        { id: recipient.id, username: recipient.username, tag_code: '1002', full_handle: 'Recipient#1002' },
      ]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return originalFetch(input, options);
  };

  try {
    const sentToSender = waitForEvent(sender.client, 'dm:receive');
    const sentToRecipient = waitForEvent(recipient.client, 'dm:receive');
    const contactForSender = waitForEvent(sender.client, 'dm:incoming_contact');
    const contactForRecipient = waitForEvent(recipient.client, 'dm:incoming_contact');
    const response = await acknowledge(sender.client, 'dm:send', {
      senderId: sender.id,
      receiverId: recipient.id,
      content: 'A reply from integration',
      clientTempId: 'client-temp-qa-1',
      replyTo: {
        id: 'qa-source-message',
        sender_id: recipient.id,
        content: 'Quoted message content',
      },
    });

    assert.deepEqual(response, { ok: true });
    const senderCopy = await sentToSender;
    const recipientCopy = await sentToRecipient;
    assert.deepEqual(senderCopy, recipientCopy);
    assert.equal(senderCopy.id, 'qa-message-saved');
    assert.equal(senderCopy.clientTempId, 'client-temp-qa-1');
    assert.deepEqual(senderCopy.replyTo, {
      id: 'qa-source-message',
      sender_id: recipient.id,
      content: 'Quoted message content',
    });
    assert.equal(persisted[0].content, 'A reply from integration');
    assert.equal((await contactForSender).lastMessage, 'A reply from integration');
    assert.equal((await contactForRecipient).lastMessage, 'A reply from integration');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('one of multiple active sockets disconnecting does not mark the user offline', async () => {
  const observer = await connectUser('qa-observer', 'Observer');
  const firstTab = await connectUser('qa-multi-tab', 'MultiTab');
  const secondTab = await connectUser('qa-multi-tab', 'MultiTab');

  firstTab.client.disconnect();
  clients.delete(firstTab.client);
  const snapshot = waitForEvent(secondTab.client, 'online-users');
  secondTab.client.emit('get-online-users');
  assert.ok((await snapshot).includes(firstTab.id));

  const offlineStatus = waitForEvent(observer.client, 'user-offline');
  secondTab.client.disconnect();
  clients.delete(secondTab.client);
  assert.deepEqual(await offlineStatus, { userId: firstTab.id });
});

test('music queue and playback state are restored after a user reconnects', async () => {
  const host = await connectUser('qa-host', 'Host');
  const guest = await connectUser('qa-guest', 'Guest');
  const roomId = `qa-room-${Date.now()}`;
  const invite = waitForEvent(guest.client, 'music:invited');

  host.client.emit('music:invite', {
    host: { id: host.id, username: host.username },
    receiverId: guest.id,
    roomId,
  });
  const invitePayload = await invite;
  assert.deepEqual(invitePayload, {
    invitationId: invitePayload.invitationId,
    host: { id: host.id, username: host.username },
    roomId,
  });
  assert.deepEqual(
    await acknowledge(guest.client, 'music:join', {
      roomId: `wrong-${roomId}`,
      user: { id: guest.id, username: guest.username },
    }),
    { error: 'You do not have an active invitation to this music room.' }
  );
  assert.deepEqual(
    await acknowledge(guest.client, 'music:accept', {
      invitationId: invitePayload.invitationId,
      roomId,
    }),
    { ok: true, hostUserId: host.id, roomId }
  );

  await joinRoom(host, roomId);
  await joinRoom(guest, roomId);

  const track = {
    id: 'qa-track-1',
    videoId: 'dQw4w9WgXcQ',
    title: 'Queue test track',
    addedBy: host.username,
  };
  const queueUpdate = waitForEvent(guest.client, 'music:state');
  host.client.emit('music:queue_add', { roomId, track });
  const queuedState = await queueUpdate;
  assert.equal(queuedState.queue.length, 2);
  assert.equal(queuedState.queue[1].id, track.id);

  const playbackUpdate = waitForEvent(guest.client, 'music:state');
  host.client.emit('music:control', {
    roomId,
    action: 'change_track',
    trackIndex: 1,
  });
  const playingState = await playbackUpdate;
  assert.equal(playingState.currentIndex, 1);
  assert.equal(playingState.isPlaying, true);

  const timeUpdate = waitForEvent(guest.client, 'music:state');
  host.client.emit('music:control', {
    roomId,
    action: 'play',
    currentTime: 45,
  });
  await timeUpdate;

  const seekUpdate = waitForEvent(guest.client, 'music:state');
  host.client.emit('music:control', {
    roomId,
    action: 'seek',
    currentTime: 72,
  });
  assert.ok((await seekUpdate).currentTime >= 72);

  const peerLeft = waitForEvent(host.client, 'music:peer_left');
  guest.client.disconnect();
  clients.delete(guest.client);
  assert.deepEqual(await peerLeft, { userId: guest.id });
  const reconnectedGuest = await connectUser(guest.id, guest.username);
  const restoredState = await joinRoom(reconnectedGuest, roomId);
  assert.equal(restoredState.queue[1].id, track.id);
  assert.equal(restoredState.currentIndex, 1);
  assert.equal(restoredState.isPlaying, true);
  assert.ok(restoredState.currentTime >= 45);

  const removeUpdate = waitForEvent(reconnectedGuest.client, 'music:state');
  host.client.emit('music:queue_remove', { roomId, trackId: track.id });
  const removedState = await removeUpdate;
  assert.equal(removedState.queue.length, 1);
  assert.equal(removedState.currentIndex, 0);

  const peerLeftOnLeave = waitForEvent(host.client, 'music:peer_left');
  reconnectedGuest.client.emit('music:leave', { roomId });
  assert.deepEqual(await peerLeftOnLeave, { userId: guest.id });
});

test('music invitations deduplicate, decline, and allow a fresh invitation', async () => {
  const host = await connectUser('qa-invite-host', 'Host');
  const guest = await connectUser('qa-invite-guest', 'Guest');
  const roomId = `qa-invite-room-${Date.now()}`;
  const invitePayloadPromise = waitForEvent(guest.client, 'music:invited');
  const inviteDetails = {
    host: { id: host.id, username: host.username },
    receiverId: guest.id,
    roomId,
  };
  host.client.emit('music:invite', inviteDetails);
  const firstInvite = await invitePayloadPromise;

  const duplicates = [];
  const collectDuplicate = (invite) => duplicates.push(invite);
  guest.client.on('music:invited', collectDuplicate);
  host.client.emit('music:invite', inviteDetails);
  await new Promise((resolve) => setTimeout(resolve, 40));
  guest.client.off('music:invited', collectDuplicate);
  assert.equal(duplicates.length, 0);

  assert.deepEqual(
    await acknowledge(guest.client, 'music:decline', {
      invitationId: firstInvite.invitationId,
      roomId,
    }),
    { ok: true }
  );
  const nextInvitePromise = waitForEvent(guest.client, 'music:invited');
  host.client.emit('music:invite', inviteDetails);
  const nextInvite = await nextInvitePromise;
  assert.notEqual(nextInvite.invitationId, firstInvite.invitationId);
  await acknowledge(guest.client, 'music:decline', {
    invitationId: nextInvite.invitationId,
    roomId,
  });
});

test('music invitations expire and permit a fresh invite for the same room', async (t) => {
  const host = await connectUser('qa-invite-expire-host', 'Host');
  const guest = await connectUser('qa-invite-expire-guest', 'Guest');
  const roomId = `qa-invite-expire-room-${Date.now()}`;
  const invitation = {
    host: { id: host.id, username: host.username },
    receiverId: guest.id,
    roomId,
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });

  try {
    const firstInvitePromise = waitForEvent(guest.client, 'music:invited');
    host.client.emit('music:invite', invitation);
    const firstInvite = await firstInvitePromise;
    const expired = waitForEvent(guest.client, 'music:invite_expired', 70_000);
    t.mock.timers.tick(60_000);
    assert.equal((await expired).invitationId, firstInvite.invitationId);

    const nextInvitePromise = waitForEvent(guest.client, 'music:invited');
    host.client.emit('music:invite', invitation);
    const nextInvite = await nextInvitePromise;
    assert.notEqual(nextInvite.invitationId, firstInvite.invitationId);
    await acknowledge(guest.client, 'music:decline', {
      invitationId: nextInvite.invitationId,
      roomId,
    });
  } finally {
    t.mock.timers.reset();
  }
});

test('call cancellation is delivered to both connected peers', async () => {
  const caller = await connectUser('qa-call-sender', 'Caller');
  const recipient = await connectUser('qa-call-recipient', 'Recipient');
  const callId = 'qa-call-cancel';
  const incoming = waitForEvent(recipient.client, 'call:incoming');
  caller.client.emit('call:initiate', {
    callId,
    caller: { id: caller.id, username: caller.username },
    receiverId: recipient.id,
    isVideo: false,
  });
  assert.equal((await incoming).callId, callId);

  const callerCancelled = waitForEvent(caller.client, 'call:cancelled');
  const recipientCancelled = waitForEvent(recipient.client, 'call:cancelled');
  caller.client.emit('call:end', { callId });
  assert.equal((await callerCancelled).callId, callId);
  assert.equal((await recipientCancelled).callId, callId);
});

test('accepted calls signal media readiness and clean up both peers on hangup', async () => {
  const caller = await connectUser('qa-call-lifecycle-caller', 'Caller');
  const recipient = await connectUser('qa-call-lifecycle-recipient', 'Recipient');
  const callId = 'qa-call-lifecycle';
  const originalInfo = console.info;
  const telemetry = [];
  console.info = (...args) => telemetry.push(args);

  try {
    const incoming = waitForEvent(recipient.client, 'call:incoming');
    caller.client.emit('call:initiate', {
      callId,
      caller: { id: caller.id, username: caller.username },
      receiverId: recipient.id,
      isVideo: false,
    });
    assert.equal((await incoming).callId, callId);

    const acceptedByCaller = waitForEvent(caller.client, 'call:accepted');
    const acceptedByRecipient = waitForEvent(recipient.client, 'call:accepted');
    recipient.client.emit('call:accepted', {
      callId,
      to: caller.id,
      peerId: `peer-${recipient.id}`,
    });
    assert.equal((await acceptedByCaller).peerId, `peer-${recipient.id}`);
    assert.equal((await acceptedByRecipient).peerId, `peer-${caller.id}`);

    caller.client.emit('call:connected', { callId });
    const callerEnded = waitForEvent(caller.client, 'call:ended');
    const recipientEnded = waitForEvent(recipient.client, 'call:ended');
    caller.client.emit('call:end', { callId });
    assert.equal((await callerEnded).callId, callId);
    assert.equal((await recipientEnded).callId, callId);

    const records = telemetry
      .filter(([prefix]) => prefix === '[SyncLounge:telemetry]')
      .map(([, value]) => JSON.parse(value));
    assert.ok(records.some((record) => record.event === 'call.setup'));
    assert.ok(records.some((record) => record.event === 'call.duration'));
  } finally {
    console.info = originalInfo;
  }
});

test('declining an incoming call notifies both connected peers', async () => {
  const caller = await connectUser('qa-call-decline-caller', 'Caller');
  const recipient = await connectUser('qa-call-decline-recipient', 'Recipient');
  const callId = 'qa-call-decline';
  const incoming = waitForEvent(recipient.client, 'call:incoming');
  caller.client.emit('call:initiate', {
    callId,
    caller: { id: caller.id, username: caller.username },
    receiverId: recipient.id,
    isVideo: true,
  });
  assert.equal((await incoming).callId, callId);

  const callerDeclined = waitForEvent(caller.client, 'call:rejected');
  const recipientDeclined = waitForEvent(recipient.client, 'call:rejected');
  recipient.client.emit('call:reject', { callId });
  assert.equal((await callerDeclined).callId, callId);
  assert.equal((await recipientDeclined).callId, callId);
});

test('unanswered calls time out for both peers and release their call state', async (t) => {
  const caller = await connectUser('qa-call-timeout-caller', 'Caller');
  const recipient = await connectUser('qa-call-timeout-recipient', 'Recipient');
  const callId = 'qa-call-timeout';
  t.mock.timers.enable({ apis: ['setTimeout'] });

  try {
    const incoming = waitForEvent(recipient.client, 'call:incoming');
    caller.client.emit('call:initiate', {
      callId,
      caller: { id: caller.id, username: caller.username },
      receiverId: recipient.id,
      isVideo: false,
    });
    assert.equal((await incoming).callId, callId);

    const callerTimedOut = waitForEvent(caller.client, 'call:timed-out', 40_000);
    const recipientTimedOut = waitForEvent(recipient.client, 'call:timed-out', 40_000);
    t.mock.timers.tick(35_000);
    assert.deepEqual(await callerTimedOut, { callId, reason: 'timeout' });
    assert.deepEqual(await recipientTimedOut, { callId, reason: 'timeout' });

    const secondIncoming = waitForEvent(recipient.client, 'call:incoming');
    caller.client.emit('call:initiate', {
      callId: 'qa-call-timeout-retry',
      caller: { id: caller.id, username: caller.username },
      receiverId: recipient.id,
      isVideo: false,
    });
    assert.equal((await secondIncoming).callId, 'qa-call-timeout-retry');
    recipient.client.emit('call:reject', { callId: 'qa-call-timeout-retry' });
  } finally {
    t.mock.timers.reset();
  }
});
