# Sync Lounge Architecture

## Core Subsystems
1. **Signaling & Presence (code/server):** Express + Socket.IO server managing user presence rooms (user:<id>), DM delivery/read receipts, and WebRTC offer/answer/ICE relay.
2. **Music Room Sync:** Host-authoritative playback state broadcasting (play, pause, seek) with timestamp drift compensation across connected clients.
3. **WebRTC Voice/Video State Machine (code/client):** Deterministic call lifecycle (idle -> calling -> inging -> connected -> ended) with Metered TURN + STUN fallback.
4. **Resilience:** React Error Boundaries with client telemetry and 42 automated unit/integration tests covering client hooks and server socket events.
