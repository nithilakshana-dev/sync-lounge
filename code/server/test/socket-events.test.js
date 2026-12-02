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
  assert.deepEqual(await invite, {
    host: { id: host.id, username: host.username },
    roomId,
  });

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

  guest.client.disconnect();
  clients.delete(guest.client);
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
});
