import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import { supabase } from './supabaseClient.js';

dotenv.config();

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || 'http://localhost:5173',
    methods: ['GET', 'POST'],
  },
});

app.use(cors());
app.use(express.json());

function generateTag() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'sync-lounge-server' });
});

app.post('/api/users/session', async (req, res) => {
  try {
    const rawName = (req.body.username || 'Guest')
      .trim()
      .replace(/[^a-zA-Z0-9_]/g, '')
      .slice(0, 20);
    const username = rawName || 'Guest';
    const isGuest = Boolean(req.body.isGuest);

    const tagCode = generateTag();
    const fullHandle = `${username}#${tagCode}`;

    const { data, error } = await supabase
      .from('users')
      .insert([{ username, tag_code: tagCode, full_handle: fullHandle, is_guest: isGuest }])
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    console.error('Session creation error:', err.message);
    res.status(500).json({ error: 'Failed to create user session' });
  }
});

app.get('/api/users/search', async (req, res) => {
  const { handle } = req.query;
  if (!handle) return res.status(400).json({ error: 'Handle query required' });

  const { data, error } = await supabase
    .from('users')
    .select('id, username, full_handle, is_guest')
    .ilike('full_handle', handle.trim())
    .single();

  if (error || !data) {
    return res.status(404).json({ error: 'User not found' });
  }
  res.json(data);
});

const onlineUsers = new Map();

io.on('connection', (socket) => {
  socket.on('user:online', (userId) => {
    onlineUsers.set(userId, socket.id);
    io.emit('presence:update', Array.from(onlineUsers.keys()));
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