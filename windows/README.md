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

### Code signing (required by Microsoft Store policy 10.2.9)

Microsoft Store requires every PE file to be signed with a certificate that
chains up to a CA in the **Microsoft Trusted Root Program**. A self-signed
certificate (such as `equyvo-test-signing.pfx`) is **not** accepted, even with
SHA256.

Two compliant routes:

1. **Microsoft Store via MSIX (recommended, no certificate to buy).** Upload
   the MSIX to Partner Center; Microsoft re-signs Store packages. Set
   `identityName`, `publisher` and `publisherDisplayName` in the `appx` section
   of `package.json` (and the matching `<Identity>` in
   `msix/Package.appxmanifest`) to the exact values from Partner Center →
   Product identity.
2. **Direct MSI download with your own certificate.** Use an OV/EV
   code-signing certificate or Azure Trusted Signing. electron-builder reads
   `CSC_LINK` (PFX path or base64) and `CSC_KEY_PASSWORD`; SHA256 is configured
   in `package.json` and timestamping defaults to DigiCert RFC 3161:

   ```powershell
   $env:CSC_LINK = "C:\path\to\codesign.pfx"
   $env:CSC_KEY_PASSWORD = "<password>"
   npm run build
   Get-AuthenticodeSignature .\dist\Equyvo-Setup-1.5.10.msi
   ```

   Alternatively sign the built MSI manually (SHA256 + RFC 3161 timestamp):

   ```powershell
   signtool sign /fd SHA256 /td SHA256 /tr http://timestamp.digicert.com `
     /f codesign.pfx /p <password> .\dist\Equyvo-Setup-1.5.10.msi
   signtool verify /pa /fd SHA256 /v .\dist\Equyvo-Setup-1.5.10.msi
   ```

   Windows SmartScreen warnings disappear only with a trusted certificate.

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
