# Equyvo MSIX packaging (Visual Studio)

`Package.appxmanifest` + `Assets/` package the Electron app (`Equyvo.exe`) as
an MSIX for the Microsoft Store or direct distribution.

## Build in Visual Studio

1. Open Visual Studio → **Create a new project** → *Windows Application
   Packaging Project* (C#), name it `Equyvo.Package`.
2. Right-click **Applications** → *Add reference…* → select the Equyvo
   Windows app project (or point `Executable` at your built `Equyvo.exe`).
3. Right-click the packaging project → *Add* → *Existing Item…* → add this
   `Package.appxmanifest` (replace the generated one) and the `Assets` folder.
4. Edit the manifest (see below), then **Publish → Create App Packages** with
   architecture **x64**.
5. For the Store: choose *Microsoft Store as MSIX* and sign with your
   Partner Center identity.

## Before building

Set these in `<Identity>` to match Partner Center → Product identity:

| Attribute | Partner Center value |
|---|---|
| `Name` | Package/Identity/Name |
| `Publisher` | Package/Identity/Publisher |
| `Version` | higher than every previous upload (x.y.z.0) |

`Publisher` **must** exactly match the subject of the certificate used to
sign the package.

## Sign for sideloading / manual distribution (SHA256)

```cmd
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 ^
  /f equyvo-codesign.pfx /p PASSWORD Equyvo.Package.msix

signtool verify /pa /fd SHA256 /v Equyvo.Package.msix
```

For Store uploads you can submit unsigned: Partner Center re-signs the
package with Microsoft's certificate.

## Assets

All 80 Windows images (scale and targetsize variants) are in `Assets/`.
The manifest references the base names; Windows resolves the variants
automatically.
