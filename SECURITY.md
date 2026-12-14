# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `main` / `1.x` | Yes |

## Deployment Security Checklist

Before exposing **NextShield SSH** to the public internet, verify:

1. **Always use HTTPS in production**: Configure a domain with Caddy (`NEXTSHIELD_DOMAIN=panel.example.com`) or a reverse proxy so admin logins and session cookies are encrypted over TLS.
2. **Back up `VAULT_SECRET`**: Store `.env` (specifically `VAULT_SECRET`) safely alongside database backups. Rotating or losing `VAULT_SECRET` makes encrypted SSH node credentials and control-plane keys unreadable.
3. **Restrict `TRUST_PROXY`**: Keep `TRUST_PROXY=false` when accessed directly, or set `TRUST_PROXY=loopback` only when behind a local reverse proxy like Caddy/Nginx.
4. **Verify SSH host keys**: Remote nodes use Trust-On-First-Use (TOFU) on initial connection and enforce strict SHA-256 fingerprint pinning thereafter. For maximum security, pre-pin the node's SSH host key fingerprint when adding remote nodes.
5. **Rotate leaked credentials immediately**: Never commit `.env`, `data/`, `*.db`, `*.pem`, or private keys to Git.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.
Instead, use GitHub's **Private Vulnerability Reporting** (Security Advisories) on `armindev3027/nextshield-ssh` or contact the maintainer privately with:

- A clear description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept
- Any suggested remediation

We aim to acknowledge reports within 72 hours and release a fix promptly once verified.
