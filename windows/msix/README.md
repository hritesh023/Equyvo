# Equyvo MSIX packaging

`Package.appxmanifest` + `Assets/` package the Electron app (`Equyvo.exe`) as
an MSIX for Microsoft Store submission (or direct sideload with a CA cert).

## Recommended: build from the unpacked Electron app

```powershell
cd windows
npm run build                 # produces dist\win-unpacked
cd msix

# Partner Center -> your product -> Product identity:
$env:EQUYVO_STORE_IDENTITY = '<Package/Identity/Name>'
$env:EQUYVO_STORE_PUBLISHER = '<Package/Identity/Publisher>'
$env:EQUYVO_STORE_PUBLISHER_DISPLAY_NAME = '<PublisherDisplayName>'

.\build-msix.ps1 -AppDir ..\dist\win-unpacked
```

This produces `windows\dist\Equyvo-<version>-x64.msix`. For Store submission
the package is intentionally left unsigned: Partner Center re-signs MSIX/AppX
packages with a Microsoft certificate after certification, so no PFX, token,
HSM or purchased certificate is needed.

Alternatively pass `-MsiPath ..\..\equyvo-windows.msi` to package from the MSI,
or set `$env:EQUYVO_SDK_BIN` to the folder containing `makeappx.exe` when the
Windows SDK is not on PATH.

## Partner Center identity

Replace the placeholder values from Partner Center -> your product -> Product
identity before uploading:

| Attribute | Partner Center value |
|---|---|
| `Name` | Package/Identity/Name |
| `Publisher` | Package/Identity/Publisher |
| `DisplayName` | Store display name |

`Publisher` must exactly match the subject of the certificate used to sign the
package for sideloading. For Store uploads, Microsoft re-signs it.

## Sideload / manual distribution only

```powershell
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 `
  /f equyvo-codesign.pfx /p PASSWORD Equyvo-1.6.0-x64.msix
signtool verify /pa /fd SHA256 /v Equyvo-1.6.0-x64.msix
```

Do not distribute a self-signed package to public users; Smart App Control /
SmartScreen will treat it as untrusted. Use the Store MSIX route instead.

## Assets

All Windows tile, store and splash images live in `Assets/`. The manifest
references the base names; Windows resolves the scale/targetsize variants.
