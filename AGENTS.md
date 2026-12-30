# AGENTS.md — enfilade-desktop

Tauri 2 desktop client for **enfilade** (`Rust` shell + `TypeScript` / `React` / `Vite` UI).

## Rules
- Never import code from sibling repos via `../`. Consume the `enfilade-spec` `/api/v1` contract.
- Keep `src/player/engine.ts` free of React, DOM, and Tauri imports.
- Never log passwords, access tokens, or signed `?st=` stream tokens.
- Keep Tauri capabilities minimal (`src-tauri/capabilities/default.json`).

## Commands
```bash
npm test
npm run build
cd src-tauri && cargo check
```

## Commits
Use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
