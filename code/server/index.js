import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { supabase } from './supabaseClient.js';

dotenv.config();

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || 'http://localhost:5173',
    methods: ['GET', 'POST', 'PATCH'],
  },
});

app.use(cors());
app.use(express.json());

function generateTag() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

function sanitizeUsername(raw) {
  return (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '')
    .slice(0, 20);
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'sync-lounge-server' });
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const username = sanitizeUsername(req.body.username);
    const password = req.body.password || '';

    if (username.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters (letters, numbers, _).' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const { data: existing } = await supabase
      .from('users')
      .select('id')
      .ilike('username', username)
      .maybeSingle();

    if (existing) {
      return res.status(409).json({ error: `Username "${username}" is already taken.` });
    }

    const tagCode = generateTag();
    const fullHandle = `${username}#${tagCode}`;

    const { data, error } = await supabase
      .from('users')
      .insert([
        {
          username,
          tag_code: tagCode,
          full_handle: fullHandle,
          password_hash: hashPassword(password),
          is_guest: false,
          theme: 'dark',
          bio: '',
        },
      ])
      .select('id, username, tag_code, full_handle, is_guest, theme, bio, created_at')
      .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ error: `Username "${username}" is already taken.` });
      }
      throw error;
    }

    res.status(201).json(data);
  } catch (err) {
    console.error('Register error:', err.message);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const rawInput = (req.body.username || '').trim();
    const password = req.body.password || '';

    if (!rawInput || !password) {
      return res.status(400).json({ error: 'Enter both username and password.' });
    }

    const cleanName = rawInput.split('#')[0].trim();

    const { data: user, error } = await supabase
      .from('users')
      .select('id, username, tag_code, full_handle, password_hash, is_guest, theme, bio, created_at')
      .ilike('username', cleanName)
      .maybeSingle();

    if (error || !user) {
      return res.status(404).json({ error: 'No account found with that username.' });
    }

    if (!user.password_hash) {
      return res.status(403).json({ error: 'This is a guest session with no password set.' });
    }

    if (hashPassword(password) !== user.password_hash) {
      return res.status(401).json({ error: 'Incorrect password.' });
    }

    const { password_hash, ...safeUser } = user;
    res.json(safeUser);
  } catch (err) {
    console.error('Login error:', err.message);
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/auth/guest', async (req, res) => {
  try {
    const tagCode = generateTag();
    const username = `Guest_${tagCode}`;
    const fullHandle = `${username}#${tagCode}`;

    const { data, error } = await supabase
      .from('users')
      .insert([
        {
          username,
          tag_code: tagCode,
          full_handle: fullHandle,
          is_guest: true,
          theme: 'dark',
          bio: '',
        },
      ])
      .select('id, username, tag_code, full_handle, is_guest, theme, bio, created_at')
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    console.error('Guest session error:', err.message);
    res.status(500).json({ error: 'Failed to start guest session' });
  }
});

app.get('/api/users/search', async (req, res) => {
  const { handle } = req.query;
  if (!handle || !handle.trim()) {
    return res.status(400).json({ error: 'Search query required' });
  }

  const query = handle.trim();
  const isFullTag = query.includes('#');

  const { data, error } = await supabase
    .from('users')
    .select('id, username, full_handle, is_guest, bio')
    .ilike(isFullTag ? 'full_handle' : 'username', query)
    .maybeSingle();

  if (error || !data) {
    return res.status(404).json({ error: 'User not found' });
  }
  res.json(data);
});

// Load all users that currentUser has messaged or received messages from
app.get('/api/conversations/:userId', async (req, res) => {
  const { userId } = req.params;
  try {
    const { data: msgs, error } = await supabase
      .from('messages')
      .select('sender_id, receiver_id, content, created_at')
      .or(`sender_id.eq.${userId},receiver_id.eq.${userId}`)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const peerMap = new Map();
    for (const m of msgs || []) {
      const peerId = m.sender_id === userId ? m.receiver_id : m.sender_id;
      if (!peerMap.has(peerId)) {
        peerMap.set(peerId, { lastMessage: m.content, lastAt: m.created_at });
      }
    }

    const peerIds = Array.from(peerMap.keys());
    if (peerIds.length === 0) return res.json([]);

    const { data: users, error: userErr } = await supabase
      .from('users')
      .select('id, username, full_handle, is_guest, bio')
      .in('id', peerIds);

    if (userErr) throw userErr;

    // Preserve most-recent conversation order
    const userById = new Map((users || []).map((u) => [u.id, u]));
    const conversations = peerIds
      .map((id) => {
        const u = userById.get(id);
        if (!u) return null;
        return { ...u, ...peerMap.get(id) };
      })
      .filter(Boolean);

    res.json(conversations);
  } catch (err) {
    console.error('Fetch conversations error:', err.message);
    res.status(500).json({ error: 'Failed to load conversations' });
  }
});

app.patch('/api/users/:id/profile', async (req, res) => {
  const { id } = req.params;
  const { username, bio, theme } = req.body;

  try {
    const { data: existing, error: fetchErr } = await supabase
      .from('users')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchErr || !existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const cleanName = username ? sanitizeUsername(username) : existing.username;
    if (cleanName.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters.' });
    }

    if (cleanName.toLowerCase() !== existing.username.toLowerCase()) {
      const { data: taken } = await supabase
        .from('users')
        .select('id')
        .ilike('username', cleanName)
        .neq('id', id)
        .maybeSingle();

      if (taken) {
        return res.status(409).json({ error: `Username "${cleanName}" is already taken.` });
      }
    }

    const fullHandle = `${cleanName}#${existing.tag_code}`;

    const { data, error } = await supabase
      .from('users')
      .update({
        username: cleanName,
        full_handle: fullHandle,
        bio: bio !== undefined ? bio.slice(0, 160) : existing.bio,
        theme: theme || existing.theme,
      })
      .eq('id', id)
      .select('id, username, tag_code, full_handle, is_guest, theme, bio, created_at')
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('Profile update error:', err.message);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

app.patch('/api/users/:id/password', async (req, res) => {
  const { id } = req.params;
  const { currentPassword, newPassword } = req.body;

  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  try {
    const { data: user, error: fetchErr } = await supabase
      .from('users')
      .select('id, password_hash, is_guest')
      .eq('id', id)
      .single();

    if (fetchErr || !user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (user.password_hash) {
      if (!currentPassword || hashPassword(currentPassword) !== user.password_hash) {
        return res.status(401).json({ error: 'Current password is incorrect' });
      }
    }

    const { error } = await supabase
      .from('users')
      .update({
        password_hash: hashPassword(newPassword),
        is_guest: false,
      })
      .eq('id', id);

    if (error) throw error;
    res.json({ message: 'Password updated successfully', is_guest: false });
  } catch (err) {
    console.error('Password reset error:', err.message);
    res.status(500).json({ error: 'Failed to update password' });
  }
});

app.get('/api/messages/:userId/:peerId', async (req, res) => {
  const { userId, peerId } = req.params;
  try {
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
    console.error('Fetch messages error:', err.message);
    res.status(500).json({ error: 'Failed to load messages' });
  }
});

const onlineUsers = new Map();

io.on('connection', (socket) => {
  socket.on('user:online', (userId) => {
    onlineUsers.set(userId, socket.id);
    io.emit('presence:update', Array.from(onlineUsers.keys()));
  });

  // Real-time DMs + auto-add sender to receiver's inbox
  socket.on('dm:send', async ({ senderId, receiverId, content }) => {
    if (!content?.trim()) return;

    try {
      const { data: savedMsg, error } = await supabase
        .from('messages')
        .insert([
          {
            sender_id: senderId,
            receiver_id: receiverId,
            content: content.trim(),
            message_type: 'text',
          },
        ])
        .select()
        .single();

      if (error) throw error;

      // Confirm back to sender
      socket.emit('dm:receive', savedMsg);

      // Deliver to receiver + include sender profile so receiver's sidebar adds them automatically
      const receiverSocketId = onlineUsers.get(receiverId);
      if (receiverSocketId) {
        const { data: senderProfile } = await supabase
          .from('users')
          .select('id, username, full_handle, is_guest, bio')
          .eq('id', senderId)
          .single();

        io.to(receiverSocketId).emit('dm:receive', savedMsg);
        if (senderProfile) {
          io.to(receiverSocketId).emit('dm:incoming_contact', {
            sender: senderProfile,
            lastMessage: savedMsg.content,
          });
        }
      }
    } catch (err) {
      console.error('DM send error:', err.message);
    }
  });

  socket.on('dm:typing', ({ senderId, receiverId, isTyping }) => {
    const receiverSocketId = onlineUsers.get(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('dm:typing', { senderId, isTyping });
    }
  });

  // WebRTC Voice & Video Call Signaling
  socket.on('call:initiate', ({ caller, receiverId, peerId, isVideo }) => {
    const receiverSocketId = onlineUsers.get(receiverId);
    if (!receiverSocketId) {
      socket.emit('call:unavailable', { reason: 'User is offline' });
      return;
    }
    io.to(receiverSocketId).emit('call:incoming', {
      caller,
      callerPeerId: peerId,
      isVideo,
    });
  });

  socket.on('call:accept', ({ callerId, receiverPeerId }) => {
    const callerSocketId = onlineUsers.get(callerId);
    if (callerSocketId) {
      io.to(callerSocketId).emit('call:accepted', { receiverPeerId });
    }
  });

  socket.on('call:reject', ({ callerId }) => {
    const callerSocketId = onlineUsers.get(callerId);
    if (callerSocketId) {
      io.to(callerSocketId).emit('call:rejected');
    }
  });

  socket.on('call:end', ({ targetUserId }) => {
    const targetSocketId = onlineUsers.get(targetUserId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('call:ended');
    }
  });

  socket.on('disconnect', () => {
    for (const [userId, sId] of onlineUsers.entries()) {
      if (sId === socket.id) {
        onlineUsers.delete(userId);
        break;
      }
    }
    io.emit('presence:update', Array.from(onlineUsers.keys()));
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});