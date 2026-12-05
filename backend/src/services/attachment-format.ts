import { TextDecoder } from "node:util";
import path from "node:path";
import { detectMp4, detectOfficeCompoundFile, detectOfficeZip, detectWebm } from "./attachment-containers.js";

type FileFormat = { mimeType: string; extension: string };

const mimeAliases: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-ms-bmp": "image/bmp",
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/x-flac": "audio/flac",
  "video/x-m4v": "video/mp4",
  "application/x-pdf": "application/pdf"
};

const extensionAliases: Record<string, string> = {
  ".jpeg": ".jpg", ".jpe": ".jpg", ".m4v": ".mp4", ".oga": ".ogg", ".opus": ".ogg", ".mp4": ".m4a"
};

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function pngChunkCrc(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

export function baseMimeType(value: string) {
  const mimeType = value.split(";")[0].trim().toLowerCase();
  return Object.hasOwn(mimeAliases, mimeType) ? mimeAliases[mimeType] : mimeType;
}

function isPng(bytes: Buffer) {
  if (bytes.length < 45 || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR" ||
    !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20)) return false;
  let hasData = false;
  for (let offset = 8, chunks = 0; offset + 12 <= bytes.length && chunks < 65536; chunks++) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 12 + size;
    if (end > bytes.length || pngChunkCrc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) {
      return false;
    }
    const name = bytes.toString("ascii", offset + 4, offset + 8);
    if (name === "IDAT" && size > 0) hasData = true;
    if (name === "IEND") return hasData && size === 0 && end === bytes.length;
    offset = end;
  }
  return false;
}

function isJpeg(bytes: Buffer) {
  if (bytes.length < 12 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let hasFrame = false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 255) return false;
    while (bytes[offset] === 255) offset++;
    if (offset + 3 > bytes.length) return false;
    const marker = bytes[offset++];
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || size + offset > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) hasFrame = size >= 8;
    if (marker === 0xda) return hasFrame && offset + size < bytes.length - 2;
    offset += size;
  }
  return false;
}

function detectRiff(bytes: Buffer): FileFormat | undefined {
  if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) return;
  const type = bytes.toString("latin1", 8, 12);
  if (type === "WEBP") {
    const codec = bytes.toString("latin1", 12, 16);
    const size = bytes.readUInt32LE(16);
    if (["VP8 ", "VP8L", "VP8X"].includes(codec) && size > 0 && 20 + size <= bytes.length) {
      return { mimeType: "image/webp", extension: ".webp" };
    }
  }
  if (type !== "WAVE") return;
  let hasFormat = false;
  let hasData = false;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const name = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    if (end > bytes.length) return;
    if (name === "fmt " && size >= 16) hasFormat = true;
    if (name === "data" && size > 0) hasData = true;
    offset = end + (size % 2);
  }
  if (hasFormat && hasData) return { mimeType: "audio/wav", extension: ".wav" };
}

function detectOgg(bytes: Buffer): FileFormat | undefined {
  if (bytes.length < 28 || bytes[4] !== 0 || (bytes[5] & 2) === 0 || !bytes[26]) return;
  let segment = 27;
  let size = 0;
  const packetStart = 27 + bytes[26];
  while (segment < Math.min(packetStart, bytes.length)) {
    const part = bytes[segment++];
    size += part;
    if (part < 255) break;
  }
  if (packetStart + size > bytes.length || size < 7) return;
  const firstPacket = bytes.toString("latin1", packetStart, packetStart + Math.min(size, 8));
  if (firstPacket.startsWith("\x80theora")) return { mimeType: "video/ogg", extension: ".ogv" };
  if (["OpusHead", "\x01vorbis", "Speex   "].some((type) => firstPacket.startsWith(type))) {
    return { mimeType: "audio/ogg", extension: ".ogg" };
  }
}

function isMp3(bytes: Buffer) {
  let start = 0;
  if (bytes.length >= 10 && bytes.toString("latin1", 0, 3) === "ID3") {
    const tag = bytes.subarray(6, 10);
    if (tag.some((byte) => byte > 127)) return false;
    start = tag.reduce((size, byte) => size * 128 + byte, 0) + 10 + ((bytes[5] & 16) ? 10 : 0);
  }
  return start + 24 <= bytes.length && bytes[start] === 255 &&
    (bytes[start + 1] & 0xe0) === 0xe0 && (bytes[start + 1] & 0x18) !== 8 &&
    (bytes[start + 1] & 6) === 2 &&
    ![0, 15].includes(bytes[start + 2] >>> 4) && (bytes[start + 2] & 12) !== 12;
}

function detectBinary(bytes: Buffer): FileFormat | undefined {
  const magic = bytes.toString("hex", 0, 8);
  const prefix = bytes.toString("latin1", 0, 8);
  if (magic === "89504e470d0a1a0a" && isPng(bytes)) return { mimeType: "image/png", extension: ".png" };
  if (magic.startsWith("ffd8ff") && isJpeg(bytes)) return { mimeType: "image/jpeg", extension: ".jpg" };
  if (/^GIF8[79]a/.test(prefix) && bytes.length >= 20 && bytes.at(-1) === 0x3b &&
    bytes.readUInt16LE(6) > 0 && bytes.readUInt16LE(8) > 0) return { mimeType: "image/gif", extension: ".gif" };
  if (prefix.startsWith("BM") && bytes.length >= 26 && bytes.readUInt32LE(2) === bytes.length &&
    bytes.readUInt32LE(10) >= 26 && bytes.readUInt32LE(10) < bytes.length) return { mimeType: "image/bmp", extension: ".bmp" };
  if (prefix.startsWith("RIFF")) return detectRiff(bytes);
  if (prefix.startsWith("OggS")) return detectOgg(bytes);
  if (magic.startsWith("1a45dfa3")) return detectWebm(bytes);
  if (bytes.toString("latin1", 4, 8) === "ftyp") return detectMp4(bytes);
  if (prefix.startsWith("fLaC") && bytes.length > 42 && (bytes[4] & 127) === 0 && bytes.readUIntBE(5, 3) === 34) {
    return { mimeType: "audio/flac", extension: ".flac" };
  }
  if (isMp3(bytes)) return { mimeType: "audio/mpeg", extension: ".mp3" };
  if (/^%PDF-[12]\.\d/.test(prefix) && /%%EOF\s*$/.test(bytes.subarray(-1024).toString("latin1"))) {
    return { mimeType: "application/pdf", extension: ".pdf" };
  }
  if (magic.startsWith("504b0304")) return detectOfficeZip(bytes);
  if (magic === "d0cf11e0a1b11ae1") return detectOfficeCompoundFile(bytes);
}

function isText(bytes: Buffer) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // Reject binary controls while allowing tabs and line breaks.
    for (let offset = 0; offset < text.length; offset++) {
      const code = text.charCodeAt(offset);
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getAttachmentFormat(bytes: Buffer, claimedType: string, fileName: string): FileFormat | undefined {
  if (!bytes.length) return;
  const claimed = baseMimeType(claimedType);
  const extension = path.extname(fileName).toLowerCase();
  let detected = detectBinary(bytes);
  if (!detected && (claimed === "text/plain" || (claimed === "application/octet-stream" && extension === ".txt")) &&
    isText(bytes)) detected = { mimeType: "text/plain", extension: ".txt" };
  if (!detected) return;
  if (claimed === detected.mimeType || (claimed === "application/ogg" && detected.mimeType.endsWith("/ogg"))) return detected;
  if (claimed === "application/octet-stream" &&
    (extension === detected.extension || extensionAliases[extension] === detected.extension)) return detected;
}
