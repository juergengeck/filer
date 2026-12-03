import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

/**
 * Encode one or more RGBA bitmaps as a standard Win32 32-bit BGRA ICO file.
 * Using uncompressed 32-bit DIB entries ensures compatibility with csc.exe /win32icon,
 * Inno Setup SetupIconFile, Explorer, and .NET Framework System.Drawing.Icon.
 */
function encodeIco(images) {
  const count = images.length;
  const headerSize = 6 + count * 16;
  const entries = [];
  let offset = headerSize;

  for (const {width, height, pixels} of images) {
    const xorSize = width * height * 4;
    const andRowStride = Math.ceil(width / 32) * 4;
    const andSize = andRowStride * height;
    const dib = Buffer.alloc(40 + xorSize + andSize);

    // BITMAPINFOHEADER (40 bytes)
    dib.writeUInt32LE(40, 0);           // biSize
    dib.writeInt32LE(width, 4);         // biWidth
    dib.writeInt32LE(height * 2, 8);    // biHeight (XOR + AND masks)
    dib.writeUInt16LE(1, 12);           // biPlanes
    dib.writeUInt16LE(32, 14);          // biBitCount
    dib.writeUInt32LE(0, 16);           // biCompression (BI_RGB)
    dib.writeUInt32LE(xorSize + andSize, 20);

    // Bottom-up BGRA pixels
    let dst = 40;
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++) {
        const src = (y * width + x) * 4;
        dib[dst++] = pixels[src + 2]; // B
        dib[dst++] = pixels[src + 1]; // G
        dib[dst++] = pixels[src + 0]; // R
        dib[dst++] = pixels[src + 3]; // A
      }
    }

    // 1bpp AND mask (bit = 1 where fully transparent)
    const andBase = 40 + xorSize;
    for (let y = height - 1; y >= 0; y--) {
      const rowOffset = andBase + (height - 1 - y) * andRowStride;
      for (let x = 0; x < width; x++) {
        const alpha = pixels[(y * width + x) * 4 + 3];
        if (alpha === 0) {
          dib[rowOffset + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
    }

    const dirEntry = Buffer.alloc(16);
    dirEntry[0] = width >= 256 ? 0 : width;
    dirEntry[1] = height >= 256 ? 0 : height;
    dirEntry[2] = 0;
    dirEntry[3] = 0;
    dirEntry.writeUInt16LE(1, 4);
    dirEntry.writeUInt16LE(32, 6);
    dirEntry.writeUInt32LE(dib.length, 8);
    dirEntry.writeUInt32LE(offset, 12);
    offset += dib.length;
    entries.push({dirEntry, dib});
  }

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(count, 4);
  return Buffer.concat([header, ...entries.map(e => e.dirEntry), ...entries.map(e => e.dib)]);
}

function buildAppBadgeSvg(olivePath) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect x="24" y="24" width="464" height="464" rx="108" fill="#181B22"/>
  <g transform="translate(96, 96) scale(0.64)">
    <path d="${olivePath}" fill="#F6F7FB" fill-rule="evenodd"/>
  </g>
</svg>`;
}

function buildTraySvg(olivePath, fillColor) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <g transform="translate(36, 36) scale(0.88)">
    <path d="${olivePath}" fill="${fillColor}" fill-rule="evenodd"/>
  </g>
</svg>`;
}

/** Generate app.ico, tray-dark.ico, and tray-light.ico from the canonical olive silhouette. */
export async function generateWindowsIcons({repository, outputDir}) {
  const svgPath = path.join(repository, 'one.provider/Resources/Assets.xcassets/MenuBarIcon.imageset/olive.svg');
  const svg = await readFile(svgPath, 'utf8');
  const match = svg.match(/<path\s+d="([^"]+)"/);
  if (!match) throw new Error('Could not extract olive path from ' + svgPath);
  const olivePath = match[1];

  const apiRequire = createRequire(path.resolve(repository, '../one/packages/refinio.api/package.json'));
  const {Resvg} = apiRequire('@resvg/resvg-js');

  function renderSizes(svgMarkup, sizes) {
    return sizes.map(size => {
      const resvg = new Resvg(svgMarkup, {fitTo: {mode: 'width', value: size}});
      const rendered = resvg.render();
      return {width: rendered.width, height: rendered.height, pixels: rendered.pixels};
    });
  }

  const appIcon = path.join(outputDir, 'app.ico');
  const trayDarkIcon = path.join(outputDir, 'tray-dark.ico');
  const trayLightIcon = path.join(outputDir, 'tray-light.ico');

  await writeFile(appIcon, encodeIco(renderSizes(buildAppBadgeSvg(olivePath), [16, 24, 32, 48, 64, 128])));
  await writeFile(trayDarkIcon, encodeIco(renderSizes(buildTraySvg(olivePath, '#FFFFFF'), [16, 20, 24, 32, 48])));
  await writeFile(trayLightIcon, encodeIco(renderSizes(buildTraySvg(olivePath, '#181B22'), [16, 20, 24, 32, 48])));

  return {appIcon, trayDarkIcon, trayLightIcon};
}
