# Security Policy

## Supported Versions
| Version | Supported |
| ------- | --------- |
| main    | Yes       |

## Security Architecture
- **Ephemeral TURN Credentials:** Short-lived ICE/TURN credentials are fetched server-side via environment variables; no static TURN secrets are exposed to clients.
- **Database Access:** Client requests use scoped publishable keys with Row Level Security (RLS) policies; elevated service-role keys remain strictly server-side.
- **Transport:** Real-time signaling and media streams run over TLS/HTTPS and encrypted WebRTC (DTLS-SRTP).

## Reporting a Vulnerability
If you discover a security issue, please open a private security advisory on GitHub rather than filing a public issue.
