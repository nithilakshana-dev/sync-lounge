import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',')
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
app.use(express.json({ limit: '100kb' }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again in 15 minutes.' },
});

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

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

// Track every active socket for each normalized user ID.
const onlineUsers = new Map();

function getOnlineUserIds() {
  return Array.from(onlineUsers.keys());
}

function broadcastOnlineUsers() {
  const userIds = getOnlineUserIds();
  io.emit('online-users', userIds);
  io.emit('presence:update', userIds);
}

function getUserSocketId(userId) {
  const socketIds = onlineUsers.get(String(userId).toLowerCase());
  return socketIds?.values().next().value;
}

function emitToUser(userId, event, payload) {
  const socketIds = onlineUsers.get(String(userId).toLowerCase());
  if (!socketIds) return;
  for (const socketId of socketIds) {
    io.to(socketId).emit(event, payload);
  }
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
    const { username, password } = req.body;
    const cleanName = (username || '').trim();

    if (cleanName.length < 3 || cleanName.length > 20) {
      return res.status(400).json({ error: 'Username must be 3–20 characters.' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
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
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;
    const cleanName = (username || '').trim();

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
    res.status(500).json({ error: err.message });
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
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/users/search', async (req, res) => {
  try {
    const handle = (req.query.handle || '').trim();
    if (!handle) return res.status(400).json({ error: 'Search query required' });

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
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/users/:id/profile', async (req, res) => {
  try {
    const { id } = req.params;
    const { username, bio, theme } = req.body;
    const cleanName = (username || '').trim();

    if (cleanName.length < 3 || cleanName.length > 20) {
      return res.status(400).json({ error: 'Username must be 3–20 characters.' });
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
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/users/:id/password', async (req, res) => {
  try {
    const { id } = req.params;
    const { currentPassword, newPassword } = req.body;

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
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
    res.status(500).json({ error: err.message });
  }
});

// --- MESSAGES & CONVERSATIONS ROUTES ---

app.get('/api/messages/:userId/:peerId', async (req, res) => {
  try {
    const { userId, peerId } = req.params;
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
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/conversations/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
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
    res.status(500).json({ error: err.message });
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

    if (!wasOnline) {
      io.emit('user-online', { userId });
    }
    broadcastOnlineUsers();
  });

  socket.on('get-online-users', () => {
    socket.emit('online-users', getOnlineUserIds());
  });

  // 1-on-1 Direct Messages
  socket.on('dm:send', async ({ senderId, receiverId, content }) => {
    try {
      const cleanContent = (content || '').trim();
      if (!cleanContent || cleanContent.length > 1000) return;

      const { data: savedMsg, error } = await supabase
        .from('messages')
        .insert([{ sender_id: senderId, receiver_id: receiverId, content: cleanContent }])
        .select('*')
        .single();

      if (error) throw error;

      socket.emit('dm:receive', savedMsg);

      const receiverSocketId = getUserSocketId(receiverId);
      if (receiverSocketId) {
        io.to(receiverSocketId).emit('dm:receive', savedMsg);

        const { data: senderProfile } = await supabase
          .from('users')
          .select('id, username, tag_code, full_handle, bio')
          .eq('id', senderId)
          .single();

        if (senderProfile) {
          io.to(receiverSocketId).emit('dm:incoming_contact', {
            sender: senderProfile,
            lastMessage: cleanContent,
          });
        }
      }
    } catch (err) {
      console.error('dm:send error:', err.message);
    }
  });

  socket.on('dm:typing', ({ senderId, receiverId, isTyping }) => {
    const receiverSocketId = getUserSocketId(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('dm:typing', { senderId, isTyping });
    }
  });

  // WebRTC Voice & Video Call Signaling
  socket.on('call:initiate', ({ caller, receiverId, peerId, isVideo }) => {
    const receiverSocketId = getUserSocketId(receiverId);
    if (!receiverSocketId) {
      socket.emit('call:unavailable', { reason: 'User is offline' });
      return;
    }
    io.to(receiverSocketId).emit('call:incoming', { caller, peerId, isVideo });
  });

  socket.on('call:accept', ({ callerId, receiverPeerId }) => {
    emitToUser(callerId, 'call:accepted', { receiverPeerId });
  });

  socket.on('call:reject', ({ callerId }) => {
    const callerSocketId = getUserSocketId(callerId);
    if (callerSocketId) {
      io.to(callerSocketId).emit('call:rejected');
    }
  });

  socket.on('call:end', ({ targetUserId }) => {
    const targetSocketId = getUserSocketId(targetUserId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('call:ended');
    }
  });

  // Synchronized Music Room Signaling & Playback Sync
  socket.on('music:invite', ({ host, receiverId, roomId }) => {
    const receiverSocketId = getUserSocketId(receiverId);
    if (!receiverSocketId) {
      socket.emit('music:unavailable', { reason: 'User is offline' });
      return;
    }
    io.to(receiverSocketId).emit('music:invited', { host, roomId });
  });

  socket.on('music:join', ({ roomId, user }) => {
    socket.join(roomId);
    socket.to(roomId).emit('music:peer_joined', { user });
  });

  socket.on('music:queue_add', ({ roomId, track }) => {
    io.to(roomId).emit('music:queue_added', { track });
  });

  socket.on('music:control', ({ roomId, action, currentTime, trackIndex }) => {
    socket.to(roomId).emit('music:control_sync', {
      action,
      currentTime,
      trackIndex,
    });
  });

  socket.on('music:leave', ({ roomId }) => {
    socket.leave(roomId);
    socket.to(roomId).emit('music:peer_left');
  });

  socket.on('disconnect', () => {
    removeSocketPresence(socket);
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Sync Lounge server running on port ${PORT}`);
});