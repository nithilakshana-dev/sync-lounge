# sync-lounge
Real-time 1-on-1 chat, WebRTC voice/video calling, and permission-gated synchronized music lounge PWA built with React, Socket.io, PeerJS, and Supabase.

## Deployment configuration

### Render (`code/server`)

Set these environment variables for the backend service:

- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_ANON_KEY`: Supabase anon/public key.
- `FRONTEND_URL`: comma-separated allowed frontend origins, such as `https://your-app.vercel.app`.
- `SUPABASE_SERVICE_ROLE_KEY` (optional): only when the backend is intentionally configured to use the service-role key instead of the anon key.

Render supplies `PORT` automatically. The server listens on `process.env.PORT` and exposes `GET /health`.

### Vercel (`code/client`)

- Set the project root directory to `code/client`.
- Set `VITE_API_URL` to the deployed Render backend base URL, without a trailing slash (for example, `https://your-api.onrender.com`).
- Use `npm run build` as the build command and `dist` as the output directory.

The Vercel rewrite configuration serves the SPA entry point for client-side routes.
