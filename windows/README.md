# Equyvo for Windows

Lightweight Electron wrapper that opens the live Equyvo web app
(`https://equyvo.acronous.com`) in a dedicated desktop window with the Equyvo
icon, no browser chrome, and external links handled by the system browser.

## Build

```bash
npm install
npm run build        # MSI installer (primary Windows app type)
npm run build:appx   # optional Microsoft Store package (.appx)
```

Outputs:
- `dist/Equyvo-Setup-<version>.msi` (copied to `../equyvo-windows.msi`)
- `dist/Equyvo <version>.appx` (Store package, when `build:appx` is used)

### MSI notes

- `msi.additionalLightArgs: ["-sval"]` skips WiX ICE validation, which cannot
  run under restricted system policy on this machine. The MSI itself is valid.
- The installer is **unsigned** — no code-signing certificate was provided.
  Windows may show a SmartScreen warning on first run; choose
  "More info → Run anyway" if you trust the build. Signing the MSI with an
  OV/EV Authenticode certificate removes that warning.

### Microsoft Store submission (optional appx)

The `.appx` is intentionally unsigned: Partner Center signs Store packages.
Before uploading, set `identityName`, `publisher` and `publisherDisplayName`
in the `appx` section of `package.json` to the exact values shown in
Partner Center → your product → Product identity, or the upload is rejected
with an identity mismatch.

Tile/store/splash images live in `build/appx/` (PWABuilder asset set:
`Square44x44Logo`, `Square150x150Logo`, `Wide310x150Logo`, `LargeTile`,
`SmallTile`, `StoreLogo`, `SplashScreen`, including scale and targetsize
variants).

Installers (`.msi`, `.appx`) are not committed to git because they exceed
GitHub's file-size limits.
