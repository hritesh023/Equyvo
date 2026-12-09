// One-off generator: separate "any" and "maskable" PWA icons from app-icon.png.
// Maskable icons keep the artwork inside the 80% safe zone on a solid backdrop,
// so launchers can crop them to a circle/squircle without clipping the logo.
const sharp = require('./node_modules/sharp');
const path = require('path');

const SRC = path.join(__dirname, 'app-icon.png');
const OUT = path.join(__dirname, 'public', 'icons');
const BG = { r: 0, g: 4, b: 29, alpha: 1 }; // matches the icon's own backdrop

(async () => {
  for (const size of [192, 512]) {
    // purpose: any -> the artwork fills the whole square
    await sharp(SRC).resize(size, size, { fit: 'cover' })
      .png().toFile(path.join(OUT, `manifest-icon-${size}.any.png`));

    // purpose: maskable -> artwork inside the safe zone on a solid backdrop
    const inner = Math.round(size * 0.8);
    const art = await sharp(SRC).resize(inner, inner, { fit: 'cover' }).png().toBuffer();
    await sharp({ create: { width: size, height: size, channels: 4, background: BG } })
      .composite([{ input: art, gravity: 'center' }])
      .png().toFile(path.join(OUT, `manifest-icon-${size}.maskable.png`));
  }
  console.log('generated any + maskable icons for 192 and 512');
})().catch((e) => { console.error(e); process.exit(1); });
