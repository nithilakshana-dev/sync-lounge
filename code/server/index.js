import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { ExpressPeerServer } from 'peer';
import { WebSocketServer } from 'ws';
import cors from 'cors';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const allowedOrigins = [
  'https://sync-lounge.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.FRONTEND_URL || '').split(','),
]
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  methods: ['GET', 'POST', 'PATCH'],
};

const app = express();
app.set('trust proxy', 1);

const server = http.createServer(app);
const io = new Server(server, {
  cors: corsOptions,
});

app.use(cors(corsOptions));
if (process.env.NODE_ENV !== 'test') {
  app.use('/peerjs', ExpressPeerServer(server, {
    proxied: true,
    createWebSocketServer: ({ path }) => {
      const broker = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
      server.on('upgrade', (request, connection, head) => {
        // Socket.IO handles upgrades on its own path.
        if (request.url?.split('?')[0] !== path) return;
        corsOptions.origin(request.headers.origin, (error) => {
          if (error) {
            connection.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
          }
          broker.handleUpgrade(request, connection, head, (client) => {
            broker.emit('connection', client, request);
          });
        });
      });
      return broker;
    },
  }));
}
app.use(express.json({ limit: '100kb' }));

const FALLBACK_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];
const OPENRELAY_CREDENTIALS_URL =
  'https://openrelay.metered.ca/api/v1/turn/credentials?apiKey=openrelayproject';

async function fetchIceServers(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) {
    throw new Error(`TURN provider responded with HTTP ${response.status}`);
  }

  const payload = await response.json();
  const iceServers = Array.isArray(payload) ? payload : payload?.iceServers;
  const validIceServers =
    Array.isArray(iceServers) &&
    iceServers.length > 0 &&
    iceServers.every(
      (server) =>
        server &&
        (typeof server.urls === 'string' ||
          (Array.isArray(server.urls) &&
            server.urls.length > 0 &&
            server.urls.every((url) => typeof url === 'string')))
    );
  if (!validIceServers) {
    throw new Error('TURN provider returned an invalid ICE server list');
  }
  return iceServers;
}

app.get('/api/turn-credentials', async (_req, res) => {
  const meteredDomain = process.env.METERED_DOMAIN?.trim();
  const meteredApiKey = process.env.METERED_API_KEY?.trim();
  const credentialUrls = [];

  if (meteredDomain && meteredApiKey) {
    credentialUrls.push(
      `https://${meteredDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredApiKey)}`
    );
  }
  credentialUrls.push(OPENRELAY_CREDENTIALS_URL);

  for (const url of credentialUrls) {
    try {
      const iceServers = await fetchIceServers(url);
      return res.status(200).json({ iceServers });
    } catch (error) {
      logServerError('turn-credentials-provider', error);
    }
  }

  return res.status(200).json({ iceServers: FALLBACK_ICE_SERVERS });
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again in 15 minutes.' },
});

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { autoRefreshToken: process.env.NODE_ENV !== 'test' },
});

function legacySha256(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

async function hashPassword(password) {
  return bcrypt.hash(password, 10);
}

async function verifyPassword(password, storedHash) {
  if (!storedHash) return false;
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$')) {
    return bcrypt.compare(password, storedHash);
  }
  return legacySha256(password) === storedHash;
}

function generateTagCode() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

function sanitizeErrorMessage(message) {
  return String(message || 'Unknown error')
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '[redacted-id]')
    .replace(/\((?:username|user|email)\)\s*=\s*\([^)]*\)/gi, '([redacted-user-value])')
    .replace(/\b(password|token|secret|credential|api[_-]?key)\s*[:=]\s*[^,\s]+/gi, '$1=[redacted]')
    .replace(/\b(username|user)\s*[:=]\s*[^,\s]+/gi, '$1=[redacted]')
    .slice(0, 200);
}

function logServerError(context, error) {
  const err = { message: sanitizeErrorMessage(error?.message) };
  console.error('[SyncLounge]', context, err.message);
}

function sendInternalError(res, context, error) {
  logServerError(context, error);
  if (!res.headersSent) {
    res.status(500).json({ error: 'The server could not complete the request.' });
  }
}

function isValidId(value) {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[a-zA-Z0-9_-]+$/.test(value);
}

// Track every active socket for each normalized user ID.
const onlineUsers = new Map();
const musicRooms = new Map();
const DEFAULT_MUSIC_TRACK = {
  id: 'default-1',
  videoId: 'jfKfPfyJRdk',
  title: 'lofi hip hop radio - beats to relax/study to',
  addedBy: 'Sync Lounge',
};
const MESSAGE_REACTIONS = new Set(['👍', '❤️', '😂', '🔥']);

function getOnlineUserIds() {
  return Array.from(onlineUsers.keys());
}

function broadcastOnlineUsers() {
  const userIds = getOnlineUserIds();
  io.emit('online-users', userIds);
  io.emit('presence:update', userIds);
}

function getUserSocketId(userId) {
  const socketIds = getUserSocketIds(userId);
  return socketIds?.values().next().value;
}

function getUserSocketIds(userId) {
  return onlineUsers.get(String(userId).toLowerCase());
}

function getMusicRoom(roomId, hostUserId) {
  let room = musicRooms.get(roomId);
  if (!room) {
    room = {
      hostUserId: hostUserId ? String(hostUserId).toLowerCase() : null,
      queue: [{ ...DEFAULT_MUSIC_TRACK }],
      currentIndex: 0,
      isPlaying: false,
      currentTime: 0,
      updatedAt: Date.now(),
    };
    musicRooms.set(roomId, room);
  } else if (!room.hostUserId && hostUserId) {
    room.hostUserId = String(hostUserId).toLowerCase();
  }
  return room;
}

function getMusicRoomSnapshot(room) {
  const currentTime = room.isPlaying
    ? room.currentTime + (Date.now() - room.updatedAt) / 1000
    : room.currentTime;
  return {
    hostUserId: room.hostUserId,
    queue: room.queue.map((track) => ({ ...track })),
    currentIndex: room.currentIndex,
    isPlaying: room.isPlaying,
    currentTime,
  };
}

function broadcastMusicRoomState(roomId, room) {
  io.to(roomId).emit('music:state', getMusicRoomSnapshot(room));
}

function finishCall(call, socket, event) {
  const other = socket === call.caller ? call.callee : call.caller;
  call.caller.data.call = null;
  call.callee.data.call = null;
  other.emit(event, { callId: call.id });
}

function removeSocketPresence(socket) {
  if (!socket.userId) return;

  const userId = socket.userId;
  const socketIds = onlineUsers.get(userId);
  socketIds?.delete(socket.id);
  socket.userId = null;

  if (socketIds?.size === 0) {
    onlineUsers.delete(userId);
    io.emit('user-offline', { userId });
    broadcastOnlineUsers();
  }
}

// Health check for Render
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// --- AUTH & USER ROUTES ---

app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { username, password } = body;
    const cleanName = typeof username === 'string' ? username.trim() : '';

    if (cleanName.length < 3 || cleanName.length > 20) {
      return res.status(400).json({ error: 'Username must be 3–20 characters.' });
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be 6–128 characters.' });
    }

    const { data: existing } = await supabase
      .from('users')
      .select('id')
      .ilike('username', cleanName)
      .maybeSingle();

    if (existing) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const tagCode = generateTagCode();
    const passwordHash = await hashPassword(password);

    const { data: created, error } = await supabase
      .from('users')
      .insert([
        {
          username: cleanName,
          tag_code: tagCode,
          full_handle: `${cleanName}#${tagCode}`,
          password_hash: passwordHash,
          is_guest: false,
          theme: 'dark',
        },
      ])
      .select('id, username, tag_code, full_handle, bio, theme, is_guest, created_at')
      .single();

    if (error) throw error;
    res.status(201).json(created);
  } catch (err) {
    sendInternalError(res, 'auth-register', err);
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { username, password } = body;
    const cleanName = typeof username === 'string' ? username.trim() : '';
    if (!cleanName || cleanName.length > 20 || typeof password !== 'string' ||
        password.length === 0 || password.length > 128) {
      return res.status(400).json({ error: 'Enter a valid username and password.' });
    }

    const { data: user, error } = await supabase
      .from('users')
      .select('*')
      .ilike('username', cleanName)
      .maybeSingle();

    if (error) throw error;
    if (!user || !user.password_hash) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    const isValid = await verifyPassword(password || '', user.password_hash);
    if (!isValid) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    // Seamlessly upgrade legacy SHA-256 hashes to bcrypt on login
    if (!user.password_hash.startsWith('$2')) {
      const upgradedHash = await hashPassword(password);
      await supabase.from('users').update({ password_hash: upgradedHash }).eq('id', user.id);
    }

    const { password_hash, ...safeUser } = user;
    res.json(safeUser);
  } catch (err) {
    sendInternalError(res, 'auth-login', err);
  }
});

app.post('/api/auth/guest', authLimiter, async (req, res) => {
  try {
    const tagCode = generateTagCode();
    const guestName = `Guest_${tagCode}`;

    const { data: created, error } = await supabase
      .from('users')
      .insert([
        {
          username: guestName,
          tag_code: tagCode,
          full_handle: `${guestName}#${tagCode}`,
          is_guest: true,
          theme: 'dark',
        },
      ])
      .select('id, username, tag_code, full_handle, bio, theme, is_guest, created_at')
      .single();

    if (error) throw error;
    res.status(201).json(created);
  } catch (err) {
    sendInternalError(res, 'auth-guest', err);
  }
});

app.get('/api/users/search', async (req, res) => {
  try {
    const handle = typeof req.query.handle === 'string' ? req.query.handle.trim() : '';
    if (handle.length < 3 || handle.length > 64) {
      return res.status(400).json({ error: 'Search must be 3–64 characters.' });
    }

    const baseName = handle.split('#')[0];

    const { data: user, error } = await supabase
      .from('users')
      .select('id, username, tag_code, full_handle, bio, theme, is_guest')
      .ilike('username', baseName)
      .maybeSingle();

    if (error) throw error;
    if (!user) return res.status(404).json({ error: 'User not found' });

    res.json(user);
  } catch (err) {
    sendInternalError(res, 'user-search', err);
  }
});

app.patch('/api/users/:id/profile', async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { username, bio, theme } = body;
    const cleanName = typeof username === 'string' ? username.trim() : '';

    if (!isValidId(id)) {
      return res.status(400).json({ error: 'Invalid user ID.' });
    }
    if (cleanName.length < 3 || cleanName.length > 20) {
      return res.status(400).json({ error: 'Username must be 3–20 characters.' });
    }
    if ((bio !== undefined && typeof bio !== 'string') ||
        (typeof bio === 'string' && bio.length > 160) ||
        (theme !== undefined && !['dark', 'light', 'midnight'].includes(theme))) {
      return res.status(400).json({ error: 'Invalid profile details.' });
    }

    const { data: duplicate } = await supabase
      .from('users')
      .select('id')
      .ilike('username', cleanName)
      .neq('id', id)
      .maybeSingle();

    if (duplicate) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const { data: current } = await supabase
      .from('users')
      .select('tag_code')
      .eq('id', id)
      .single();

    const { data: updated, error } = await supabase
      .from('users')
      .update({
        username: cleanName,
        full_handle: `${cleanName}#${current.tag_code}`,
        bio: (bio || '').trim().slice(0, 140),
        theme: theme || 'dark',
      })
      .eq('id', id)
      .select('id, username, tag_code, full_handle, bio, theme, is_guest, created_at')
      .single();

    if (error) throw error;
    res.json(updated);
  } catch (err) {
    sendInternalError(res, 'profile-update', err);
  }
});

app.patch('/api/users/:id/password', async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { currentPassword, newPassword } = body;

    if (!isValidId(id)) {
      return res.status(400).json({ error: 'Invalid user ID.' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 128 ||
        (currentPassword !== undefined && typeof currentPassword !== 'string')) {
      return res.status(400).json({ error: 'New password must be 6–128 characters.' });
    }

    const { data: user, error: fetchErr } = await supabase
      .from('users')
      .select('password_hash, is_guest')
      .eq('id', id)
      .single();

    if (fetchErr) throw fetchErr;

    if (!user.is_guest && user.password_hash) {
      const validCurrent = await verifyPassword(currentPassword || '', user.password_hash);
      if (!validCurrent) {
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }
    }

    const newHash = await hashPassword(newPassword);
    const { error } = await supabase
      .from('users')
      .update({
        password_hash: newHash,
        is_guest: false,
      })
      .eq('id', id);

    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    sendInternalError(res, 'password-update', err);
  }
});

// --- MESSAGES & CONVERSATIONS ROUTES ---

app.get('/api/messages/:userId/:peerId', async (req, res) => {
  try {
    const { userId, peerId } = req.params;
    if (!isValidId(userId) || !isValidId(peerId)) {
      return res.status(400).json({ error: 'Invalid user ID.' });
    }
    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .or(
        `and(sender_id.eq.${userId},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${userId})`
      )
      .order('created_at', { ascending: true });

    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    sendInternalError(res, 'message-history', err);
  }
});

app.get('/api/conversations/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidId(userId)) {
      return res.status(400).json({ error: 'Invalid user ID.' });
    }
    const { data: msgs, error } = await supabase
      .from('messages')
      .select('sender_id, receiver_id, content, created_at')
      .or(`sender_id.eq.${userId},receiver_id.eq.${userId}`)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const latestByPeer = new Map();
    for (const m of msgs || []) {
      const peerId = m.sender_id === userId ? m.receiver_id : m.sender_id;
      if (!latestByPeer.has(peerId)) {
        latestByPeer.set(peerId, m.content);
      }
    }

    const peerIds = Array.from(latestByPeer.keys());
    if (peerIds.length === 0) return res.json([]);

    const { data: peers, error: peerErr } = await supabase
      .from('users')
      .select('id, username, tag_code, full_handle, bio')
      .in('id', peerIds);

    if (peerErr) throw peerErr;

    const ordered = peerIds
      .map((pid) => {
        const p = peers.find((u) => u.id === pid);
        return p ? { ...p, lastMessage: latestByPeer.get(pid) } : null;
      })
      .filter(Boolean);

    res.json(ordered);
  } catch (err) {
    sendInternalError(res, 'conversation-list', err);
  }
});

// --- SOCKET.IO REAL-TIME EVENTS ---

io.on('connection', (socket) => {
  socket.on('user:online', (user) => {
    const rawUserId = user && typeof user === 'object' ? user.id : user;
    if (rawUserId === undefined || rawUserId === null || String(rawUserId).trim() === '') {
      return;
    }

    const userId = String(rawUserId).toLowerCase();
    if (socket.userId && socket.userId !== userId) {
      if (socket.data.call) finishCall(socket.data.call, socket, 'call:ended');
      removeSocketPresence(socket);
    }

    let socketIds = onlineUsers.get(userId);
    const wasOnline = Boolean(socketIds?.size);
    if (!socketIds) {
      socketIds = new Set();
      onlineUsers.set(userId, socketIds);
    }
    socketIds.add(socket.id);
    socket.userId = userId;
    socket.data.peerId = typeof user?.peerId === 'string' && user.peerId ? user.peerId : null;

    if (!wasOnline) {
      io.emit('user-online', { userId });
      broadcastOnlineUsers();
    }
  });

  socket.on('get-online-users', () => {
    socket.emit('online-users', getOnlineUserIds());
  });

  // 1-on-1 Direct Messages
  socket.on('dm:send', async (payload = {}, acknowledge) => {
    const acknowledgeRequest = typeof acknowledge === 'function' ? acknowledge : () => {};
    const { senderId, receiverId, content, replyTo } = payload || {};
    const validReply =
      replyTo === undefined || replyTo === null
        ? null
        : replyTo &&
            isValidId(replyTo.id) &&
            (String(replyTo.sender_id) === String(senderId) ||
              String(replyTo.sender_id) === String(receiverId)) &&
            typeof replyTo.content === 'string' &&
            replyTo.content.length <= 1000
          ? {
              id: replyTo.id,
              sender_id: replyTo.sender_id,
              content: replyTo.content,
            }
          : false;
    if (!socket.userId || String(senderId).toLowerCase() !== socket.userId ||
        !isValidId(receiverId) || String(receiverId).toLowerCase() === socket.userId ||
        typeof content !== 'string' || !content.trim() || content.length > 1000 ||
        validReply === false) {
      acknowledgeRequest({ error: 'Invalid message request.' });
      return;
    }

    try {
      const cleanContent = content.trim();

      const { data: savedMsg, error } = await supabase
        .from('messages')
        .insert([{ sender_id: senderId, receiver_id: receiverId, content: cleanContent }])
        .select('*')
        .single();

      if (error) throw error;

      const message = { ...savedMsg, replyTo: validReply || null };
      const senderSocketIds = [...(getUserSocketIds(senderId) || [])];
      const receiverSocketIds = [...(getUserSocketIds(receiverId) || [])];
      io.to(senderSocketIds).emit('dm:receive', message);
      io.to(receiverSocketIds).emit('dm:receive', message);
      acknowledgeRequest({ ok: true });

      const { data: profiles, error: profileError } = await supabase
        .from('users')
        .select('id, username, tag_code, full_handle, bio')
        .in('id', [senderId, receiverId]);
      if (profileError) logServerError('message-contact-profiles', profileError);

      const senderProfile = profiles?.find((profile) => String(profile.id) === String(senderId));
      const receiverProfile = profiles?.find((profile) => String(profile.id) === String(receiverId));
      if (senderProfile && receiverProfile) {
        io.to(senderSocketIds).emit('dm:incoming_contact', {
          sender: receiverProfile,
          lastMessage: cleanContent,
        });
        io.to(receiverSocketIds).emit('dm:incoming_contact', {
          sender: senderProfile,
          lastMessage: cleanContent,
        });
      }
    } catch (error) {
      logServerError('message-send', error);
      acknowledgeRequest({ error: 'Message could not be sent.' });
    }
  });

  socket.on('dm:typing', ({ senderId, receiverId, isTyping } = {}) => {
    if (!socket.userId || String(senderId).toLowerCase() !== socket.userId ||
        !isValidId(receiverId) || typeof isTyping !== 'boolean') return;
    io.to([...(getUserSocketIds(receiverId) || [])]).emit('dm:typing', {
      senderId,
      isTyping,
    });
  });

  socket.on('dm:reaction', ({ senderId, receiverId, messageId, emoji, active } = {}) => {
    if (!socket.userId || String(senderId).toLowerCase() !== socket.userId ||
        !isValidId(receiverId) || String(receiverId).toLowerCase() === socket.userId ||
        !isValidId(messageId) || !MESSAGE_REACTIONS.has(emoji) ||
        typeof active !== 'boolean') return;

    const recipientSocketIds = new Set([
      ...(getUserSocketIds(senderId) || []),
      ...(getUserSocketIds(receiverId) || []),
    ]);
    io.to([...recipientSocketIds]).emit('dm:reaction', {
      messageId,
      emoji,
      active,
      userId: senderId,
      senderId,
      receiverId,
    });
  });

  // Bind each call to the two sockets that actually own its media peers.
  socket.on('call:initiate', ({ callId, caller, receiverId, isVideo } = {}) => {
    const unavailable = (reason) => socket.emit('call:unavailable', { callId, reason });
    if (typeof callId !== 'string' || callId.length > 128 ||
        !isValidId(receiverId) || typeof isVideo !== 'boolean' ||
        typeof caller?.username !== 'string' || caller.username.length > 32 ||
        !socket.userId || !socket.data.peerId ||
        String(caller?.id).toLowerCase() !== socket.userId) {
      return unavailable('Call service is still connecting.');
    }

    const targetId = String(receiverId).toLowerCase();
    const candidates = [...(onlineUsers.get(targetId) || [])]
      .map((id) => io.sockets.sockets.get(id))
      .filter(Boolean);
    if (candidates.length === 0) return unavailable('User is offline');

    const available = candidates.filter((candidate) => !candidate.data.call);
    const callee = available.find((candidate) => candidate.data.peerId) || available[0];
    if (!callee || targetId === socket.userId || socket.data.call) {
      return unavailable('User is busy');
    }

    const call = { id: callId, caller: socket, callee, callerPeerId: socket.data.peerId, accepted: false };
    socket.data.call = callee.data.call = call;
    callee.emit('call:incoming', { callId, caller, peerId: call.callerPeerId, isVideo });
  });

  socket.on('call:accepted', ({ callId, to, peerId } = {}) => {
    const call = socket.data.call;
    if (typeof callId !== 'string' || !isValidId(to) ||
        typeof peerId !== 'string' || peerId.length > 128 ||
        !call || call.id !== callId || call.callee !== socket || call.accepted ||
        call.caller.userId !== String(to).toLowerCase()) return;

    if (!peerId || socket.data.peerId !== peerId || call.caller.data.peerId !== call.callerPeerId) {
      finishCall(call, socket, 'call:ended');
      socket.emit('call:unavailable', { callId, reason: 'Call service disconnected. Please try again.' });
      return;
    }

    call.accepted = true;
    socket.emit('call:accepted', { callId, peerId: call.callerPeerId });
    call.caller.emit('call:accepted', { callId, peerId });
  });

  socket.on('call:reject', ({ callId } = {}) => {
    if (typeof callId !== 'string' || callId.length > 128) return;
    const call = socket.data.call;
    if (call?.id === callId && call.callee === socket && !call.accepted) {
      finishCall(call, socket, 'call:rejected');
    }
  });

  socket.on('call:end', ({ callId } = {}) => {
    if (typeof callId !== 'string' || callId.length > 128) return;
    const call = socket.data.call;
    if (call?.id === callId) finishCall(call, socket, 'call:ended');
  });

  // Synchronized Music Room Signaling & Playback Sync
  socket.on('music:invite', ({ host, receiverId, roomId } = {}) => {
    if (!socket.userId || String(host?.id).toLowerCase() !== socket.userId ||
        typeof host?.username !== 'string' || host.username.length > 32 ||
        !isValidId(receiverId) || typeof roomId !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(roomId)) {
      socket.emit('music:unavailable', { reason: 'Invalid music room request.' });
      return;
    }
    const receiverSocketId = getUserSocketId(receiverId);
    if (!receiverSocketId) {
      socket.emit('music:unavailable', { reason: 'User is offline' });
      return;
    }
    getMusicRoom(roomId, host.id);
    io.to([...(getUserSocketIds(receiverId) || [])]).emit('music:invited', { host, roomId });
  });

  socket.on('music:join', ({ roomId, user } = {}, acknowledge) => {
    const acknowledgeRequest = typeof acknowledge === 'function' ? acknowledge : () => {};
    if (!socket.userId || String(user?.id).toLowerCase() !== socket.userId ||
        typeof user?.username !== 'string' || user.username.length > 32 ||
        typeof roomId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(roomId)) {
      acknowledgeRequest({ error: 'Invalid music room request.' });
      return;
    }
    try {
      const room = getMusicRoom(roomId, user.id);
      socket.join(roomId);
      socket.to(roomId).emit('music:peer_joined', { user: { id: user.id, username: user.username } });
      socket.emit('music:state', getMusicRoomSnapshot(room));
      acknowledgeRequest({ ok: true });
    } catch (error) {
      logServerError('music-join', error);
      acknowledgeRequest({ error: 'Music room could not be joined.' });
    }
  });

  socket.on('music:queue_add', ({ roomId, track } = {}, acknowledge) => {
    const acknowledgeRequest = typeof acknowledge === 'function' ? acknowledge : () => {};
    if (!socket.rooms.has(roomId) || !track || typeof track.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(track.id) ||
        typeof track.videoId !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(track.videoId) ||
        typeof track.title !== 'string' || !track.title.trim() || track.title.length > 160 ||
        typeof track.addedBy !== 'string' || track.addedBy.length > 32) {
      acknowledgeRequest({ error: 'Invalid track request.' });
      return;
    }
    const room = musicRooms.get(roomId);
    if (!room) {
      acknowledgeRequest({ error: 'Music room is no longer available.' });
      return;
    }
    if (room.queue.length >= 100 || room.queue.some((item) => item.id === track.id)) {
      acknowledgeRequest({ error: 'The shared queue is full or already contains this track.' });
      return;
    }
    room.queue.push({
      id: track.id,
      videoId: track.videoId,
      title: track.title.trim(),
      addedBy: track.addedBy,
    });
    io.to(roomId).emit('music:queue_added', { track });
    broadcastMusicRoomState(roomId, room);
    acknowledgeRequest({ ok: true });
  });

  socket.on('music:queue_remove', ({ roomId, trackId } = {}) => {
    if (!socket.rooms.has(roomId) || typeof trackId !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(trackId)) return;
    const room = musicRooms.get(roomId);
    if (!room || room.hostUserId !== socket.userId || trackId === DEFAULT_MUSIC_TRACK.id) return;
    const removedIndex = room.queue.findIndex((track) => track.id === trackId);
    if (removedIndex < 0) return;

    room.queue.splice(removedIndex, 1);
    if (room.queue.length === 0) {
      room.currentIndex = 0;
      room.currentTime = 0;
      room.isPlaying = false;
    } else if (removedIndex < room.currentIndex) {
      room.currentIndex -= 1;
    } else if (removedIndex === room.currentIndex) {
      room.currentIndex = Math.min(room.currentIndex, room.queue.length - 1);
      room.currentTime = 0;
    }
    room.updatedAt = Date.now();
    broadcastMusicRoomState(roomId, room);
  });

  socket.on('music:control', ({ roomId, action, currentTime, trackIndex } = {}) => {
    if (!socket.rooms.has(roomId) ||
        !['play', 'pause', 'change_track'].includes(action) ||
        (currentTime !== undefined && (!Number.isFinite(currentTime) || currentTime < 0)) ||
        (trackIndex !== undefined && (!Number.isInteger(trackIndex) || trackIndex < 0))) return;
    const room = musicRooms.get(roomId);
    if (!room) return;
    if (action === 'change_track') {
      if (room.hostUserId !== socket.userId || trackIndex >= room.queue.length) return;
      room.currentIndex = trackIndex;
      room.currentTime = 0;
      room.isPlaying = true;
    } else {
      room.currentTime = currentTime ?? room.currentTime;
      room.isPlaying = action === 'play';
    }
    room.updatedAt = Date.now();
    socket.to(roomId).emit('music:control_sync', {
      action,
      currentTime: room.currentTime,
      trackIndex: room.currentIndex,
    });
    broadcastMusicRoomState(roomId, room);
  });

  socket.on('music:leave', ({ roomId } = {}) => {
    if (typeof roomId !== 'string' || !socket.rooms.has(roomId)) return;
    socket.leave(roomId);
    socket.to(roomId).emit('music:peer_left');
  });

  socket.on('disconnect', () => {
    if (socket.data.call) finishCall(socket.data.call, socket, 'call:ended');
    removeSocketPresence(socket);
  });
});

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

app.use((error, _req, res, _next) => {
  if (res.headersSent) return;
  const isInvalidJson = error?.type === 'entity.parse.failed';
  const isTooLarge = error?.type === 'entity.too.large';
  if (!isInvalidJson && !isTooLarge) {
    logServerError('http-request', error);
  }
  res.status(isInvalidJson ? 400 : isTooLarge ? 413 : 500).json({
    error: isInvalidJson
      ? 'Request body must contain valid JSON.'
      : isTooLarge
      ? 'Request body is too large.'
      : 'The server could not complete the request.',
  });
});

const PORT = process.env.PORT || 5000;
if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, () => {
    console.log(`Sync Lounge server running on port ${PORT}`);
  });
}

export { app, io, server };