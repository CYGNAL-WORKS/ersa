// Pictures a recording attaches or a canned tool returns, made here so no
// real image is ever needed: a PNG of any size, and a small GIF, JPEG and
// WebP.

import { deflateSync } from "node:zlib";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
}

// A `width` by `height` truecolour PNG: one colour, or with `noise`, pixels
// from a fixed pseudo-random sequence, so the file barely compresses and is
// the same on every run.
export function png(width, height, { noise = false } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  let seed = 0x2545f491;
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes; // its first byte, the filter, stays 0
    for (let x = 0; x < width; x++) {
      const at = row + 1 + x * 3;
      if (noise) {
        // xorshift32
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        raw.writeUIntBE(seed >>> 8 & 0xffffff, at, 3);
      } else raw.set([0x2a, 0x7a, 0xe2], at);
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// A 1 by 1 GIF89a, one colour.
export const GIF = Buffer.from("R0lGODlhAQABAIAAACp64v///ywAAAAAAQABAAACAkQBADs=", "base64");

// 8 by 8, one colour each, drawn on a browser's canvas, without its colour
// profile.
export const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJgD4h//2Q==", "base64");
export const WEBP = Buffer.from("UklGRjYAAABXRUJQVlA4ICoAAACwAQCdASoIAAgAAsBMJaACdLoABDAAAP7fgD/yU/ru8ou1z/wG6+LZfAA=", "base64");
