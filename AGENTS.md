# AGENTS.md — working rules for Orca Console

This file applies to every person or AI agent (Claude, Codex, OpenCode, Cursor, …) that changes this repository.

## Read first

1. [`docs/HANDBOOK.md`](docs/HANDBOOK.md) — the short index; follow its links to the relevant
   topic under `docs/handbook/` (architecture, security, setup-run-test-build, release,
   changing-features, known-issues).
2. [`.agents/skills/orca-console/SKILL.md`](.agents/skills/orca-console/SKILL.md) — the short AI skill for this repo.
3. The actual files you are going to touch. `docs/design/` is background only; if the code and the design
   disagree, follow the code and list the difference in the handbook.

## Mandatory documentation update rule

**Every code change must update the relevant topic file under `docs/handbook/` and the
`docs/HANDBOOK.md` index whenever they become wrong, in the same commit — and update
`.agents/skills/orca-console/SKILL.md` when its short instructions change.**

- Behaviour, contract, route, data file, security rule, command or known-issue change
  → update the matching `docs/handbook/*.md` (and the index if the topic list changes).
- User-visible behaviour change → update `README.md`.
- Contract/behaviour change → update the relevant design doc:
  `docs/design/01-architecture.md`, `03-implementation-plan.md`, `04-acceptance-criteria.md`.
- A change that leaves the handbook still correct does not need a fake edit, but update the
  “known work / differences” section in `docs/handbook/known-issues.md` whenever a listed item
  is fixed or a new one is found.

A pull request that changes behaviour but not the handbook/skill is incomplete.

## Before you commit

```sh
npm test
cd src-tauri && cargo test
```

If you touched the server or the desktop shell, also run a smoke test with a temporary data dir:
set `DATA_DIR` to a folder outside the repo and `PORT` to a free port, run `npm start`, and check
`GET http://127.0.0.1:<port>/api/health` returns `200`.

Also scan the changed files for secrets and personal data: no tokens, private keys, real e-mails,
real IPs, owner paths, or `%USERPROFILE%` values other than the documented placeholders.

## Security invariants (do not weaken)

- The server always binds `127.0.0.1`; never `0.0.0.0`.
- Keep Gate 0–3 in `src/server-v2.ts`: Host allowlist + proxy trust, Origin / Sec-Fetch-Site, auth + loopback-only
  (`loopback-bypass` only when `isLoopbackDirect && !settingsError && settings.auth.requirePasswordOnPc === false`; never for remote/proxy),
  `application/json` for mutating routes (still enforced even when `requirePasswordOnPc === false`).
- Keep the PC-only list: `setup`, `auth/pc-policy`, `pairing/create`, `pairing/pending`, `devices/revoke-all`,
  `remote-access/mode`, settings fields `auth`/`remoteAccess`/`server`/`desktop` and the three data-source paths,
  backup import with settings, the revoke-devices option in change-password, and bulk device revoke in logout.
- Keep Zero HTTP / Zero WebView IPC password reset: never add an HTTP route or Tauri IPC command to reset the password;
  reset is allowed only through Native System Tray (`MENU_RESET_PASSWORD`) + Native Dialog (stops backend, resets, restarts on existing port) or offline `npm run reset-password` (requires exclusive `server.lock` under `withLockGuard`, exits `6` if backend is running; strictly reads/clears `sessions.json` and fail-closed unlinks `pending-pairing.json` inside the transaction with explicit `ROLLBACK_PARTIAL`/`ROLLBACK_FAILED` reporting, keeps `devices.json`, restores `auth.requirePasswordOnPc = true`, enforces 60s cooldown / 3-in-15m limit via strict fail-safe window-preserving `security-audit.jsonl` where no writer overwrites malformed lines).
- Keep the trusted client-IP rules: rightmost `X-Forwarded-For` for Tailscale modes,
  `CF-Connecting-IP` only in Cloudflare mode; never trust the left side of a proxy header.
- Keep rate limiting and lockout: 5 failures in 10 minutes → 15-minute lockout, shared by login,
  pairing redeem, the current-password check in change-password, and turning OFF `auth/pc-policy` (which also rejects ON→OFF when `!hasPassword` inside `settings.lock`), plus progressive delay and
  the remote global bucket.
- Store only hashes: sessions, device passes, and `pending-pairing.json` store SHA-256 hashes only.
  Never write or log raw tokens/passwords.
- Backup export must never contain `passwordHash`, `passwordSalt`, `sessions.json`, `devices.json`, `pending-pairing.json` or `security-audit.jsonl`;
  import must never overwrite this machine's credentials or `auth.requirePasswordOnPc`.
- External JSON reads go through `validateAllowedReadPath` (allowed roots, `.json` only, no UNC/device
  paths/symlink escape). Never write to Sunday's files.
- No secret, key, token, real e-mail, real IP or personal path in the repository or in logs.

## Data

`data/` and `%USERPROFILE%\.orca\console-data` are runtime data, never committed. See
`docs/handbook/architecture.md` §4 for the precedence of `DATA_DIR` / `ORCA_CONSOLE_DATA_DIR`
and the file list.
