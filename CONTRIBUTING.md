# Contributing to enfilade-desktop

1. Never import code from sibling repos via relative paths (`../`).
2. Keep `src/player/engine.ts` independent of React and Tauri APIs.
3. Run `npm test && npm run build` and `cargo check` (in `src-tauri/`) before opening a PR.
4. Use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
