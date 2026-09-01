import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

const CRC_TABLE = new Int32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, pixelAt) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    raw[offset++] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelAt(x, y);
      raw[offset++] = r; raw[offset++] = g; raw[offset++] = b; raw[offset++] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const EMERALD = [19, 121, 91];
const WHITE = [255, 255, 255];

function makeIcon(size, glyphScale = 1) {
  const center = size / 2;
  const glyphWidth = size * 0.62 * glyphScale;
  const glyphHeight = size * 0.58 * glyphScale;
  const barWidth = glyphWidth * 0.26;
  const gap = (glyphWidth - barWidth * 3) / 2;
  const baseline = center + glyphHeight / 2;
  const barHeights = [glyphHeight, glyphHeight * 0.6, glyphHeight * 0.8];
  const bars = barHeights.map((height, index) => ({
    left: center - glyphWidth / 2 + index * (barWidth + gap),
    right: center - glyphWidth / 2 + index * (barWidth + gap) + barWidth,
    top: baseline - height,
  }));
  return encodePng(size, size, (x, y) => {
    for (const bar of bars) {
      if (x >= bar.left && x <= bar.right && y >= bar.top && y <= baseline) return [...WHITE, 255];
    }
    return [...EMERALD, 255];
  });
}

mkdirSync("public/icons", { recursive: true });
writeFileSync("public/icons/icon-192.png", makeIcon(192));
writeFileSync("public/icons/icon-512.png", makeIcon(512));
writeFileSync("public/icons/maskable-512.png", makeIcon(512, 0.7));
writeFileSync("public/icons/apple-touch-icon.png", makeIcon(180));
console.log("Generated public/icons/*.png");
