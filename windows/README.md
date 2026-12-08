# Equyvo for Windows

Lightweight Electron wrapper that opens the live Equyvo web app
(`https://equyvo.acronous.com`) in a dedicated desktop window with the Equyvo
icon, no browser chrome, and external links handled by the system browser.

## Build

```bash
npm install
npm run build
```

Output: `dist/Equyvo-Portable.exe` (copied to `../equyvo-windows.exe`).
The build is **unsigned** — no code-signing certificate was provided. Windows
may show a "Windows protected your PC" SmartScreen warning on first run; choose
"More info → Run anyway" if you trust the build.

To remove that warning, sign the executable with an OV/EV Authenticode
certificate and re-run `npm run build` with the certificate configured.
