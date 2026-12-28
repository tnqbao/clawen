# Clawen 0.0.1 — Desktop Linux UI preview

## Technology
- Wails v2.17.1, Go 1.26 toolchain: native desktop window, embedded assets. No AI engine or external server.
- TypeScript 5.9.3 + HTML/CSS: flat three-panel workspace; local UI state only.
- GTK3 + WebKit2GTK 4.1: OS rendering, Linux amd64. This avoids bundling Chromium/Electron.
- Canvas 2D + existing V10.7 local office runtime (derived assets only, no original rigs or source assets). Retained previous animation demo as visual preview.
- Next phase may add agent runtime adapters, ACP/MCP, task events, SQLite, secure key storage; deliberately not implemented here.

## Run/build
ROG: `./build/bin/clawen` or open "Clawen (v0.0.1)" from desktop app menu.
Build: `./build.sh` (Go + local TypeScript dependency, GTK3 and WebKit2GTK 4.1 dev).
Deb package: `sudo apt install ./build/clawen_0.0.1_amd64.deb` (optional; no need if running local executable).

UI: selection/search, per-agent draft, panel resize/order/show/hide/reset, office zoom and existing demo. Static fixture conversations; Send is a preview notification without model execution. Provider settings are placeholders. No accounts, key writes, external calls, actual chat/task orchestration or production rollout. The office is a simulation and does not imply working agents.

## QA
`python3 qa/ui_test.py`: browser interaction tests, 1440x850 and 1000x650.
Native Wails startup on ROG verified workspace and office ready and a real 1440x850 window.
Public V10.7 web demo unaffected. Native assets remain local.

## Desktop HiDPI patch 0.0.1+hidpi1
- Office backing canvas renders at twice CSS size, bounded to 4.5 million pixels. Original derivatives drawn directly without intermediate texture downsample.
- Native 2x sprite pages requested at high raster density; 18 supported clips. Other clips and original low-resolution screen videos retain their original detail.
- Native WebKit tested: 635×548 CSS renders at 1270×1096 (DPR 1, 2× backing). Browser QA passed at 1440×850 and 1920×1016 and 4× zoom; no JS/HTTP errors. Public web renderer unchanged.
- Updated executable and package. Old binary saved as `build/bin/clawen-pre-hidpi`. Running previous window remains open; close and relaunch to use the new binary.

## App branding (0.0.1 + branding1)
The approved paw/terminal logo is used in the sidebar, page favicon, and native app icon. `frontend/icon.png` is a transparent 256px runtime derivative of the supplied logo, not a redraw; its original artwork stays outside the repository.
- Linux: `./build.sh`; `./packaging/build-deb.sh` packages the built app with hicolor icons and the existing desktop entry (requires Pillow).
- Windows x64: `./packaging/build-windows.sh` on Linux with Go/TypeScript and NSIS (`MAKENSIS` may specify the compiler). This embeds a multi-resolution icon into the GUI executable and creates a non-admin installer; WebView2 Runtime is required. The Windows build remains UI-only.
- No avatar, office, layout, or public web changes.
