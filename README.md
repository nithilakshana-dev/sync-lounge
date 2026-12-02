# sync-lounge
Real-time 1-on-1 chat, WebRTC voice/video calling, and permission-gated synchronized music lounge PWA built with React, Socket.io, PeerJS, and Supabase.

## Deployment configuration

### Render (`code/server`)

Set these environment variables for the backend service:

- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_ANON_KEY`: Supabase anon/public key.
- `FRONTEND_URL`: comma-separated allowed frontend origins, such as `https://your-app.vercel.app`.
- `SUPABASE_SERVICE_ROLE_KEY` (optional): only when the backend is intentionally configured to use the service-role key instead of the anon key.
- `METERED_DOMAIN` and `METERED_API_KEY` (optional): configure the Metered TURN credential provider. Keep both values on Render; the backend fetches short-lived ICE credentials. If unavailable, it tries the OpenRelay endpoint and then falls back to Google STUN.

Render supplies `PORT` automatically. The server listens on `process.env.PORT` and exposes `GET /health`. It serves both Socket.IO and the PeerJS broker on the same host. Allow WebSocket upgrades on `/socket.io/` and `/peerjs/peerjs`, and deploy the updated backend and frontend together. The call registry and PeerJS broker keep state in memory, so run them on a single backend instance.

### Vercel (`code/client`)

- Set the project root directory to `code/client`.
- Set `VITE_API_URL` to the deployed Render backend base URL, without a trailing slash (for example, `https://your-api.onrender.com`).
- Use `npm run build` as the build command and `dist` as the output directory.

The client requests ICE servers from the backend at runtime. Do not put TURN API keys or credentials in Vercel `VITE_*` variables, since Vite embeds those values in the browser bundle.

The Vercel rewrite configuration serves the SPA entry point for client-side routes.

## Verification

From the repository root, run `npm --prefix code/client test` and `npm --prefix code/server test` for the UI and API smoke tests. Run `npm --prefix code/client run build` to verify the production frontend bundle.
