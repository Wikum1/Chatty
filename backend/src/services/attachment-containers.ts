type FileFormat = { mimeType: string; extension: string };

function* mp4Boxes(bytes: Buffer, start = 0, end = bytes.length) {
  for (let offset = start, count = 0; offset + 8 <= end && count < 4096; count++) {
    let size = bytes.readUInt32BE(offset);
    const name = bytes.toString("latin1", offset + 4, offset + 8);
    const header = size === 1 ? 16 : 8;
    if (offset + header > end) return;
    if (size === 0) size = end - offset;
    else if (size === 1) size = Number(bytes.readBigUInt64BE(offset + 8));
    if (size < header || size > end - offset) return;
    const next = offset + size;
    yield { name, start: offset + header, end: next };
    offset = next;
  }
}

export function detectMp4(bytes: Buffer): FileFormat | undefined {
  const boxes = [...mp4Boxes(bytes)];
  const fileType = boxes.find(({ name }) => name === "ftyp");
  if (!fileType || fileType.end - fileType.start < 8) return;
  const brand = bytes.toString("latin1", fileType.start, fileType.start + 4);
  if (["avif", "avis"].includes(brand) && boxes.some(({ name }) => name === "meta")) {
    return { mimeType: "image/avif", extension: ".avif" };
  }
  const movie = boxes.find(({ name }) => name === "moov");
  if (!movie || !boxes.some(({ name, start, end }) => name === "mdat" && end > start)) return;

  const tracks = new Set<string>();
  for (const track of mp4Boxes(bytes, movie.start, movie.end)) {
    if (track.name !== "trak") continue;
    const media = [...mp4Boxes(bytes, track.start, track.end)].find(({ name }) => name === "mdia");
    if (!media) continue;
    const handler = [...mp4Boxes(bytes, media.start, media.end)].find(({ name }) => name === "hdlr");
    if (handler && handler.start + 12 <= handler.end) {
      tracks.add(bytes.toString("latin1", handler.start + 8, handler.start + 12));
    }
  }

  if (tracks.has("vide")) return brand === "qt  "
    ? { mimeType: "video/quicktime", extension: ".mov" }
    : { mimeType: "video/mp4", extension: ".mp4" };
  if (tracks.has("soun")) return { mimeType: "audio/mp4", extension: ".m4a" };
}

function readVint(bytes: Buffer, start: number, end: number, identifier: boolean) {
  const first = bytes[start];
  if (!first) return;
  const length = Math.clz32(first) - 23;
  if (start + length > end || (identifier && length > 4)) return;
  let value = identifier ? first : first & (255 >>> length);
  let unknown = !identifier && value === (255 >>> length);
  for (let index = 1; index < length; index++) {
    const next = bytes[start + index];
    value = value * 256 + next;
    unknown &&= next === 255;
  }
  return { value, length, unknown };
}

function* ebmlElements(bytes: Buffer, start = 0, end = bytes.length) {
  for (let offset = start, count = 0; offset < end && count < 4096; count++) {
    const id = readVint(bytes, offset, end, true);
    if (!id) return;
    const size = readVint(bytes, offset + id.length, end, false);
    if (!size) return;
    const data = offset + id.length + size.length;
    if (size.unknown && id.value !== 0x18538067 && id.value !== 0x1f43b675) return;
    const next = size.unknown ? end : data + size.value;
    if (next > end) return;
    yield { id: id.value, start: data, end: next };
    offset = next;
  }
}

export function detectWebm(bytes: Buffer): FileFormat | undefined {
  const top = ebmlElements(bytes);
  const header = top.next().value;
  if (!header || header.id !== 0x1a45dfa3) return;
  const docType = [...ebmlElements(bytes, header.start, header.end)].find(({ id }) => id === 0x4282);
  if (!docType || bytes.toString("latin1", docType.start, docType.end) !== "webm") return;
  const segment = [...top].find(({ id }) => id === 0x18538067);
  if (!segment) return;
  const elements = [...ebmlElements(bytes, segment.start, segment.end)];
  const tracks = elements.find(({ id }) => id === 0x1654ae6b);
  if (!tracks || !elements.some(({ id, start, end }) => id === 0x1f43b675 && end > start)) return;
  const types = new Set<number>();
  for (const track of ebmlElements(bytes, tracks.start, tracks.end)) {
    if (track.id !== 0xae) continue;
    const type = [...ebmlElements(bytes, track.start, track.end)].find(({ id }) => id === 0x83);
    if (type && type.end - type.start === 1) types.add(bytes[type.start]);
  }
  if (types.has(1)) return { mimeType: "video/webm", extension: ".webm" };
  if (types.has(2)) return { mimeType: "audio/webm", extension: ".webm" };
}

const officePackages = [
  ["word/document.xml", "wordprocessingml.document", ".docx"],
  ["xl/workbook.xml", "spreadsheetml.sheet", ".xlsx"],
  ["ppt/presentation.xml", "presentationml.presentation", ".pptx"]
] as const;

export function detectOfficeZip(bytes: Buffer): FileFormat | undefined {
  const footer = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (footer < 0 || footer + 22 > bytes.length || footer + 22 + bytes.readUInt16LE(footer + 20) !== bytes.length) return;
  const count = bytes.readUInt16LE(footer + 10);
  if (!count || bytes.readUInt32LE(footer + 4) !== 0 || count !== bytes.readUInt16LE(footer + 8)) return;
  let offset = bytes.readUInt32LE(footer + 16);
  if (offset + bytes.readUInt32LE(footer + 12) !== footer) return;

  const names = new Set<string>();
  for (let entry = 0; entry < count; entry++) {
    if (offset + 46 > footer || bytes.readUInt32LE(offset) !== 0x02014b50) return;
    const nameLength = bytes.readUInt16LE(offset + 28);
    const next = offset + 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    if (next > footer || localOffset + 30 > offset || bytes.readUInt32LE(localOffset) !== 0x04034b50) return;
    const payloadStart = localOffset + 30 + bytes.readUInt16LE(localOffset + 26) + bytes.readUInt16LE(localOffset + 28);
    if (payloadStart + compressedSize > offset || (bytes.readUInt16LE(offset + 8) & 1) !== 0) return;
    const name = bytes.toString("utf8", offset + 46, offset + 46 + nameLength);
    const localName = bytes.toString("utf8", localOffset + 30, localOffset + 30 + bytes.readUInt16LE(localOffset + 26));
    if (name !== localName || names.has(name)) return;
    if (compressedSize > 0) names.add(name);
    offset = next;
  }
  if (offset !== footer || !names.has("[Content_Types].xml") || !names.has("_rels/.rels")) return;
  const matches = officePackages.filter(([entry]) => names.has(entry));
  if (matches.length !== 1) return;
  const [, kind, extension] = matches[0];
  return { mimeType: `application/vnd.openxmlformats-officedocument.${kind}`, extension };
}

const officeStreams = [
  ["WordDocument", "application/msword", ".doc"],
  ["Workbook", "application/vnd.ms-excel", ".xls"],
  ["Book", "application/vnd.ms-excel", ".xls"],
  ["PowerPoint Document", "application/vnd.ms-powerpoint", ".ppt"]
] as const;

export function detectOfficeCompoundFile(bytes: Buffer): FileFormat | undefined {
  if (bytes.length < 1024 || bytes.toString("hex", 0, 8) !== "d0cf11e0a1b11ae1") return;
  const sectorShift = bytes.readUInt16LE(30);
  if ((sectorShift !== 9 && sectorShift !== 12) || bytes.readUInt16LE(28) !== 0xfffe) return;
  const sectorSize = 2 ** sectorShift;
  if (bytes.length % sectorSize !== 0) return;
  const sectorOffset = (index: number) => (index + 1) * sectorSize;
  const fatSectors: number[] = [];
  for (let offset = 76; offset < 512; offset += 4) fatSectors.push(bytes.readUInt32LE(offset));
  let difat = bytes.readUInt32LE(68);
  for (let count = 0; count < Math.min(bytes.readUInt32LE(72), 32); count++) {
    const start = sectorOffset(difat);
    if (start + sectorSize > bytes.length) return;
    for (let offset = start; offset < start + sectorSize - 4; offset += 4) fatSectors.push(bytes.readUInt32LE(offset));
    difat = bytes.readUInt32LE(start + sectorSize - 4);
  }

  const streams = new Set<string>();
  let directory = bytes.readUInt32LE(48);
  for (let count = 0; directory !== 0xfffffffe && count < 128; count++) {
    const start = sectorOffset(directory);
    if (start + sectorSize > bytes.length) return;
    if (count === 0 && bytes[start + 66] !== 5) return;
    for (let offset = start; offset < start + sectorSize; offset += 128) {
      const nameLength = bytes.readUInt16LE(offset + 64);
      if (bytes[offset + 66] === 2 && nameLength >= 2 && nameLength <= 64 && nameLength % 2 === 0 &&
        bytes.readUInt32LE(offset + 120) > 0) {
        streams.add(bytes.toString("utf16le", offset, offset + nameLength - 2));
      }
    }
    const entriesPerFat = sectorSize / 4;
    const fat = fatSectors[Math.floor(directory / entriesPerFat)];
    if (fat === undefined || sectorOffset(fat) + sectorSize > bytes.length) return;
    directory = bytes.readUInt32LE(sectorOffset(fat) + (directory % entriesPerFat) * 4);
  }

  if (directory !== 0xfffffffe) return;
  const formats = officeStreams.filter(([stream]) => streams.has(stream));
  const match = formats[0];
  if (match && formats.every(([, mimeType]) => mimeType === match[1])) {
    return { mimeType: match[1], extension: match[2] };
  }
}
