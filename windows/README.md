# Equyvo for Windows

Lightweight Electron desktop app that opens the live Equyvo web app
(`https://equyvo.acronous.com`) in a dedicated Windows window, with native
menus, keyboard shortcuts, clipboard/context-menu support, window-state
persistence, external-link handling, and Microsoft Store-ready MSIX packaging.

Current version: **1.6.0**.

## Desktop features (backend + web bridge)

- **Native menu accelerators** handled by `main.js` and forwarded to the React app:
  - `Ctrl+1..6` Home, Discover, Create, Moments, Thoughts, Profile
  - `Ctrl+N` New post
  - `Ctrl+K` Focus search
  - `Ctrl+B` Toggle sidebar (remembered across launches)
  - `Ctrl+,` Settings
  - `Ctrl+Shift+P` Plans & Pricing
  - `Ctrl+Shift+U` Subscription features
  - `Alt+Left` / `Alt+Right` Back / Forward (mouse back/forward buttons work too)
  - `F1` Desktop shortcuts sheet
  - `F11` Full screen, `Ctrl+R` Reload, `Ctrl+Shift+R` Force reload
  - `Ctrl++` / `Ctrl+-` / `Ctrl+0` Zoom
- **Desktop-native context menu**: spellcheck suggestions, cut/copy/paste,
  select all, open link in browser, copy link address.
- **Normal text selection and clipboard** inside the desktop app.
- **Full-height desktop shell** with visible scrollbars and a persistent sidebar.
- **Window state**: size, position and maximized state are restored on launch;
  minimum window size is 1024x640 so the desktop layout is always used.
- **Single instance**: launching Equyvo again focuses the existing window.
- **External links** open in the default browser; Equyvo stays in the app.
- **Camera/microphone and screen share** work through an explicit permission
  handler (screen share captures the primary display).
- **Offline fallback** page with a retry button if the web app is unreachable.

## Build

```powershell
cd windows
npm install
npm run build        # MSI installer + dist\win-unpacked
```

Outputs:
- `windows\dist\win-unpacked\` (the unpacked app used for MSIX packaging)
- `windows\dist\Equyvo-Setup-<version>.msi` (direct-download installer only)

### Build the Microsoft Store MSIX

The Store package is built from `windows\dist\win-unpacked` (preferred) or
from the MSI. The Store re-signs MSIX/AppX packages with a Microsoft
certificate after certification, so **no code-signing certificate is required
for Store distribution**.

```powershell
cd windows\msix
# Optional: point at makeappx.exe/signtool.exe if the Windows SDK is not on PATH
# $env:EQUYVO_SDK_BIN = 'C:\path\to\sdk\bin\10.0.xxxxx.0\x64'

# Set the exact values from Partner Center -> your product -> Product identity
$env:EQUYVO_STORE_IDENTITY = '<Package/Identity/Name>'
$env:EQUYVO_STORE_PUBLISHER = '<Package/Identity/Publisher>'
$env:EQUYVO_STORE_PUBLISHER_DISPLAY_NAME = '<PublisherDisplayName>'

.\build-msix.ps1 -AppDir ..\dist\win-unpacked
```

Output: `windows\dist\Equyvo-<version>-x64.msix` (for example
`Equyvo-1.6.0-x64.msix`). Upload it to **Partner Center -> your app ->
Packages**. Do not upload a package that still carries the placeholder
identity (`Acronous.Equyvo` / `CN=Acronous`); the script warns when it does.

You can also package from an MSI instead of `-AppDir`:

```powershell
.\build-msix.ps1 -MsiPath ..\..\equyvo-windows.msi
```

### Direct MSI download (outside the Store)

The Store does **not** re-sign MSI/EXE uploads, and Smart App Control will
block an unsigned installer or unsigned bundled DLLs. Equyvo is officially
distributed through the Microsoft Store; do not promote the unsigned MSI to
end users.

If a direct MSI is ever needed, sign every shipped PE file (EXE, DLL, `.node`
helpers, installer, uninstaller) with a CA-trusted certificate. electron-builder
reads `CSC_LINK` (PFX path or base64) and `CSC_KEY_PASSWORD`; SHA256 is
configured in `package.json` and timestamping defaults to DigiCert RFC 3161.

```powershell
$env:CSC_LINK = "C:\path\to\codesign.pfx"
$env:CSC_KEY_PASSWORD = "<password>"
npm run build
Get-AuthenticodeSignature .\dist\Equyvo-Setup-1.6.0.msi
```

A new OV certificate can still show a SmartScreen prompt until publisher
reputation accumulates; EV no longer bypasses SmartScreen. Self-signed
certificates (`equyvo-test-signing.pfx`) are for local testing only and will
not work for public users.

### Store assets and manifest

- Tile/store/splash images live in `msix/Assets/` (scale and targetsize variants).
- `msix/Package.appxmanifest` holds the identity and capabilities.
- Version must be `x.y.z.0` and higher than every previously uploaded build.

Installers (`.msi`, `.appx`, `.msix`) are not committed to git because they
exceed GitHub's file-size limits.
