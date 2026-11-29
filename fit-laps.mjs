const maxFileSize = 16 * 1024 * 1024;
const fitLapFields = {
  7: ['elapsedDuration', 4, 1000], 8: ['duration', 4, 1000],
  9: ['distance', 4, 100], 13: ['averageSpeed', 2, 1000], 14: ['maxSpeed', 2, 1000],
  15: ['averageHR', 1, 1], 16: ['maxHR', 1, 1],
  17: ['averageCadence', 1, 1], 18: ['maxCadence', 1, 1],
  19: ['averagePower', 2, 1], 20: ['maxPower', 2, 1],
  21: ['elevationGain', 2, 1], 22: ['elevationLoss', 2, 1],
  33: ['normalizedPower', 2, 1],
  110: ['averageSpeed', 4, 1000], 111: ['maxSpeed', 4, 1000],
};

export async function readLimitedBytes(stream) {
  if (!stream) throw new Error('Empty activity file.');
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxFileSize) {
        await reader.cancel();
        throw new Error('Activity file exceeds the supported size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function fitFromZip(bytes) {
  const zip = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = zip.byteLength - 22;
  const earliestEnd = Math.max(0, end - 65535);
  for (; end >= earliestEnd; end--) {
    if (zip.getUint32(end, true) === 0x06054b50 && end + 22 + zip.getUint16(end + 20, true) === zip.byteLength) break;
  }
  if (end < earliestEnd) throw new Error('Invalid activity ZIP.');
  let entry = zip.getUint32(end + 16, true);
  const count = zip.getUint16(end + 10, true);
  for (let i = 0; i < count; i++) {
    if (entry + 46 > end || zip.getUint32(entry, true) !== 0x02014b50) throw new Error('Invalid activity ZIP directory.');
    const nameLength = zip.getUint16(entry + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(entry + 46, entry + 46 + nameLength));
    if (name.toLowerCase().endsWith('.fit')) {
      const method = zip.getUint16(entry + 10, true);
      const compressedSize = zip.getUint32(entry + 20, true);
      const size = zip.getUint32(entry + 24, true);
      const local = zip.getUint32(entry + 42, true);
      if (size > maxFileSize || local + 30 > entry || zip.getUint32(local, true) !== 0x04034b50) {
        throw new Error('Unsupported activity ZIP entry.');
      }
      const start = local + 30 + zip.getUint16(local + 26, true) + zip.getUint16(local + 28, true);
      if (start + compressedSize > entry || ![0, 8].includes(method)) throw new Error('Unsupported activity ZIP entry.');
      const compressed = bytes.subarray(start, start + compressedSize);
      const fit = method === 0 ? compressed : await readLimitedBytes(
        new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw')));
      if (fit.byteLength !== size) throw new Error('Invalid activity FIT length.');
      return fit;
    }
    entry += 46 + nameLength + zip.getUint16(entry + 30, true) + zip.getUint16(entry + 32, true);
  }
  return null;
}

function parseFitLaps(bytes) {
  const fit = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = fit.getUint8(0);
  const end = headerSize + fit.getUint32(4, true);
  if (headerSize < 12 || fit.getUint32(8) !== 0x2e464954 || end > fit.byteLength) throw new Error('Invalid FIT activity.');
  const definitions = [];
  const laps = [];
  let offset = headerSize;
  while (offset < end) {
    const header = fit.getUint8(offset++);
    const compressed = Boolean(header & 0x80);
    const local = compressed ? (header >> 5) & 3 : header & 15;
    if (!compressed && header & 0x40) {
      offset++; // Reserved byte.
      const little = fit.getUint8(offset++) === 0;
      const message = fit.getUint16(offset, little);
      offset += 2;
      const count = fit.getUint8(offset++);
      const fields = [];
      for (let i = 0; i < count; i++, offset += 3) {
        fields.push([fit.getUint8(offset), fit.getUint8(offset + 1)]);
      }
      let developerBytes = 0;
      if (header & 0x20) {
        const count = fit.getUint8(offset++);
        for (let i = 0; i < count; i++, offset += 3) developerBytes += fit.getUint8(offset + 1);
      }
      definitions[local] = { little, message, fields, developerBytes };
      continue;
    }
    const def = definitions[local];
    if (!def) throw new Error('Missing FIT message definition.');
    const lap = {};
    for (const [field, size] of def.fields) {
      if (compressed && field === 253) continue;
      const spec = def.message === 19 && fitLapFields[field];
      if (offset + size > end) throw new Error('Truncated FIT record.');
      if (spec && size === spec[1]) {
        const value = size === 1 ? fit.getUint8(offset)
          : size === 2 ? fit.getUint16(offset, def.little) : fit.getUint32(offset, def.little);
        if (value < 2 ** (8 * size) - 1) lap[spec[0]] = value / spec[2];
      }
      offset += size;
    }
    offset += def.developerBytes;
    if (offset > end) throw new Error('Truncated FIT record.');
    if (def.message === 19) laps.push({ lap: laps.length + 1, ...lap });
  }
  if (offset !== end) throw new Error('Truncated FIT definition.');
  return laps;
}

export async function readFitLaps(bytes) {
  const file = await fitFromZip(bytes);
  return file ? parseFitLaps(file) : null;
}
