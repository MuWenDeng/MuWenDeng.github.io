(function (createZipArchive) {
  if (typeof module === 'object' && module.exports) {
    module.exports = createZipArchive;
    return;
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  window.ZipArchive = createZipArchive({
    encode: value => encoder.encode(value),
    decode: bytes => decoder.decode(bytes),
    async inflate(data, size) {
      if (typeof DecompressionStream !== 'function') throw new Error('请使用最新版 Edge 或 Chrome 打开此工具。');
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const output = new Uint8Array(size);
      let cursor = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (cursor + value.length > size) {
          await reader.cancel();
          throw new Error('Excel 文件的解压大小不匹配。');
        }
        output.set(value, cursor);
        cursor += value.length;
      }
      if (cursor !== size) throw new Error('Excel 文件的解压大小不匹配。');
      return output;
    },
    join: parts => new Blob(parts, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
  });
})(function createZipArchive(platform) {
  'use strict';

  const { encode, decode, inflate, join } = platform;
  const maxPartSize = 24 * 1024 * 1024;
  const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
    return crc;
  });

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function open(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    const u16 = offset => view.getUint16(offset, true);
    const u32 = offset => view.getUint32(offset, true);
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557)) {
      if (u32(end) === 0x06054B50 && end + 22 + u16(end + 20) === bytes.length) break;
      end--;
    }
    if (end < Math.max(0, bytes.length - 65557) || u16(end + 4) || u16(end + 6)) {
      throw new Error('无法读取此 .xlsx 文件。请用 Excel 或 WPS 另存为 .xlsx 后重试。');
    }
    const entries = new Map();
    let offset = u32(end + 16);
    for (let entry = 0; entry < u16(end + 10); entry++) {
      if (offset + 46 > end || u32(offset) !== 0x02014B50) throw new Error('Excel 文件结构不完整。');
      const nameSize = u16(offset + 28);
      const name = decode(bytes.subarray(offset + 46, offset + 46 + nameSize));
      entries.set(name, {
        flags: u16(offset + 8), method: u16(offset + 10), crc: u32(offset + 16),
        packed: u32(offset + 20), size: u32(offset + 24), local: u32(offset + 42),
      });
      offset += 46 + nameSize + u16(offset + 30) + u16(offset + 32);
    }

    return async name => {
      const info = entries.get(name);
      if (!info) return null;
      const { flags, method, crc, packed, size, local } = info;
      if ((flags & 1) || size > maxPartSize || local + 30 > bytes.length || u32(local) !== 0x04034B50) {
        throw new Error('Excel 文件已加密、过大或已损坏。');
      }
      const start = local + 30 + u16(local + 26) + u16(local + 28);
      if (start + packed > bytes.length || ![0, 8].includes(method)) throw new Error('Excel 文件的压缩格式无法读取。');
      let data = bytes.subarray(start, start + packed);
      if (method === 8) data = await inflate(data, size);
      if (data.length !== size || crc32(data) !== crc) throw new Error('Excel 文件校验失败。');
      return decode(data);
    };
  }

  function write(files) {
    const parts = [];
    const directory = [];
    let offset = 0;
    let directorySize = 0;
    for (const [name, content] of Object.entries(files)) {
      const path = encode(name);
      const data = encode(content);
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      const record = new DataView(new ArrayBuffer(46));
      local.setUint32(0, 0x04034B50, true);
      local.setUint16(4, 20, true);
      local.setUint16(12, 33, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, path.length, true);
      record.setUint32(0, 0x02014B50, true);
      record.setUint16(4, 20, true);
      new Uint8Array(record.buffer).set(new Uint8Array(local.buffer).subarray(4, 30), 6);
      record.setUint32(42, offset, true);
      parts.push(local.buffer, path, data);
      directory.push(record.buffer, path);
      offset += 30 + path.length + data.length;
      directorySize += 46 + path.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8, directory.length / 2, true);
    end.setUint16(10, directory.length / 2, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return join([...parts, ...directory, end.buffer]);
  }

  return { open, write };
});
