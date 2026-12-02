# sync-lounge
Real-time 1-on-1 chat, WebRTC voice/video calling, and permission-gated synchronized music lounge PWA built with React, Socket.io, PeerJS, and Supabase.

## Deployment configuration

### Render (`code/server`)

Set these environment variables for the backend service:

- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_ANON_KEY`: Supabase anon/public key.
- `FRONTEND_URL`: comma-separated allowed frontend origins, such as `https://your-app.vercel.app`.
- `SUPABASE_SERVICE_ROLE_KEY` (optional): only when the backend is intentionally configured to use the service-role key instead of the anon key.

Render supplies `PORT` automatically. The server listens on `process.env.PORT` and exposes `GET /health`. It serves both Socket.IO and the PeerJS broker on the same host. Allow WebSocket upgrades on `/socket.io/` and `/peerjs/peerjs`, and deploy the updated backend and frontend together. The call registry and PeerJS broker keep state in memory, so run them on a single backend instance.

### Vercel (`code/client`)

- Set the project root directory to `code/client`.
- Set `VITE_API_URL` to the deployed Render backend base URL, without a trailing slash (for example, `https://your-api.onrender.com`).
- Set `VITE_TURN_URL`, `VITE_TURN_USERNAME`, and `VITE_TURN_CREDENTIAL` together to use your TURN relay. For mobile networks, include all three transports supported by your provider, for example `turn:relay.example.com:3478?transport=udp,turn:relay.example.com:3478?transport=tcp,turns:relay.example.com:443?transport=tcp`.
- Use `npm run build` as the build command and `dist` as the output directory.

Vite exposes these values in the browser bundle. Use browser-scoped TURN credentials and rotate them according to your provider's guidance. When no complete TURN configuration is supplied, the client uses public fallback relays on a best-effort basis.

The Vercel rewrite configuration serves the SPA entry point for client-side routes.
