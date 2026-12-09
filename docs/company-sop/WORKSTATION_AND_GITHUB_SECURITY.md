# 7Star Labs — Workstation, Git & Secret Hygiene Standard

## 1. Zero-Local-Data Rule (Hard Invariant)

A developer laptop is treated as an **untrusted, ephemeral code editor** — never a database or secret vault:

1. **Zero Customer or Ledger Data on Disk:** All production customer records, M-Pesa ledgers, WhatsApp threads, and VIP profiles exist exclusively on managed cloud databases (PostgreSQL + Cloudflare Edge).
2. **Zero Production `.env` or `.key` Files in Repos:** Production secrets live exclusively in Cloudflare Worker Secrets, GitHub Actions Encrypted Environment Secrets, and root-only (`0600`) cloud server vaults.
3. **Automated Pre-Commit & CI Gate (`npm run security:scan`):** [security-precommit-scan.mjs](../../scripts/security-precommit-scan.mjs) blocks commits and CI runs automatically if any `.env`, `.key`, `.pem`, `.dump`, `.enc`, `.sqlite`, private key block, or live API token (`EAAG...`, `AIza...`, `sk_live_...`, `ghp_...`) enters the workspace.

## 2. Source Code Continuity (Private GitHub Single Source of Truth)

- Every change in `7star-labs` is committed to Git and pushed over HTTPS to a **Private GitHub Repository** (e.g., `https://github.com/<your-org>/7star-labs.git`).
- Enable **Branch Protection** on `main` requiring the `Typecheck, Test & Bundle Gate` workflow (`.github/workflows/ci.yml`) to pass before merge.
- Once GitHub Actions CI/CD is connected to Cloudflare and GCE, run `npx wrangler logout` locally so daily coding requires **zero production deploy tokens** on your laptop.

## 3. Windows 10 Home Workstation Checklist

1. **Enable Windows Device Encryption:** Open **Settings $\rightarrow$ Update & Security $\rightarrow$ Device encryption** (sign in with a Microsoft Account + TPM 2.0) and confirm **Device encryption is ON** so a stolen physical SSD cannot be mounted externally.
2. **Protect GCE SSH Private Key with a Passphrase + `ssh-agent`:**
   ```powershell
   # Adds AES-256-CTR + bcrypt passphrase encryption in-place without changing your public key on GCE:
   ssh-keygen -p -f "$env:USERPROFILE\.ssh\google_compute_engine"
   ```
   Then start the Windows `OpenSSH Authentication Agent` service (`Set-Service ssh-agent -StartupType Automatic; Start-Service ssh-agent; ssh-add "$env:USERPROFILE\.ssh\google_compute_engine"`) so your key is encrypted at rest on disk while remaining seamless during active sessions.
3. **Optional Zero-Local-Code Mode:** Once `7star-labs` is pushed to Private GitHub, you can open it directly in **GitHub Codespaces** (or a remote GCE dev container) and delete the local `scratch` folder entirely if you want zero source code stored on your laptop.
