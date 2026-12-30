# enfilade-desktop

Native desktop client for **enfilade** built with **Tauri 2** (Rust shell + TypeScript/React UI).

- **Initial target:** macOS (`arm64` / `x64`)
- **Future targets:** Linux and Windows

## License

Apache-2.0 — see [LICENSE](LICENSE).

## Development

```bash
npm install
npm test            # Unit tests for PlayerEngine
npm run build       # TypeScript check + Vite frontend bundle
npm run tauri dev   # Launch native desktop window (requires Rust toolchain)
```

## Notes
- Connects to any self-hosted `enfilade-server` URL via `/api/v1` (contract defined in `enfilade-spec`).
- Uses short-lived signed `?st=` stream tokens for audio playback.
- Zero telemetry by default.
