# Desktop icons
`icon.png` (512x512, copied from apps/web/public/icon-512.png) is the source
icon. Tauri needs platform icons (.ico for Windows, .icns for macOS) at
bundle time — generate them on a PC with Rust installed by running
`pnpm tauri icon src-tauri/icons/icon.png` inside apps/desktop.
