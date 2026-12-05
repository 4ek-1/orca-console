---
name: oabc-architecture-and-release
description: Apply OABC architecture and release boundaries when changing the project.
---

# oabc-architecture-and-release

Inspect the current checkout and the project instructions first. Do not assume the stack from memory: read `package.json`, `src/`, `public/` and `src-tauri/` and report what is actually implemented. Compare it with the project plan and the project handbook, and say clearly where the plan describes something the code does not yet do.

Start from these repository documents (paths are relative to this file):

- [AGENTS.md](../../../AGENTS.md) for working rules and security invariants
- [docs/HANDBOOK.md](../../../docs/HANDBOOK.md) for the index of architecture, security, setup/test/build, release, changing-features and known-issues topics
- [docs/handbook/security.md](../../../docs/handbook/security.md) and [docs/handbook/release.md](../../../docs/handbook/release.md) for the trust boundaries and release steps

For desktop work inspect IPC permissions, local versus remote access, resource paths, signed updates and installer compatibility; test the packaged Windows app when available. Keep these skills and any project memory free of secrets, and use synthetic data in fixtures. Before any public action, obtain the security reviewer's audit, the coordinator's verdict and an explicit owner GO for the exact candidate and the exact action; a changed candidate or action needs a new gate. Record provenance, licenses, build and test evidence. Never publish automatically.

## Implementation and release checks

1. Inspect `package.json`, `src/`, `public/` and `src-tauri/`; run `npm run build` and `npm test` (and `cargo test` in `src-tauri/` when the desktop shell is touched) and record the results. Treat the project plan as intent, not proof: do not assert a planned component is implemented without evidence in the checkout.
2. Map trust boundaries: constrain IPC permissions and validate inputs; distinguish local access from remote endpoints. Do not weaken the security invariants listed in `AGENTS.md`. Verify update signatures, installer signing and packaged Windows behaviour when those components exist; record unknowns.
3. Keep private job evidence (audit reports, screenshots with real data, logs) in private storage outside the repository. Never place secrets, private evidence, personal paths or real addresses in tracked files, fixtures or logs.
4. Identify the exact candidate and the proposed action. Obtain the security reviewer's security audit and reference/provenance audit, resolve or explicitly record each finding, obtain the coordinator's verdict, then request the owner's explicit GO for that exact candidate and action. A changed candidate or action requires a fresh gate. Do not publish automatically.
5. Update the matching handbook topic and the handbook index in the same change whenever behaviour, a contract, a route, a data file, a security rule, a command or a known issue changes, as `AGENTS.md` requires.

## Output

Report actual versus planned stack, commands and results, trust-boundary findings, where the evidence is stored (described, not as a private path), candidate and action, audit verdicts, owner decision and remaining unknowns.
