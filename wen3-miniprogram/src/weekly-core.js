const { DOMParser } = require('@xmldom/xmldom');
const { Inflate, strToU8, strFromU8 } = require('fflate');
const createZipArchive = require('../../zip');
const createWorkbook = require('../../workbook');
const schedule = require('../../schedule');

function inflate(data, size) {
  const output = new Uint8Array(size);
  let cursor = 0;
  const inflater = new Inflate((chunk) => {
    if (cursor + chunk.length > size) throw new Error('Excel 文件的解压大小不匹配。');
    output.set(chunk, cursor);
    cursor += chunk.length;
  });
  // Feeding bounded chunks lets us enforce the claimed output size during decompression.
  const chunkSize = 4096;
  try {
    for (let offset = 0; offset < data.length; offset += chunkSize) {
      inflater.push(data.subarray(offset, offset + chunkSize), offset + chunkSize >= data.length);
    }
  } catch {
    throw new Error('Excel 文件的压缩内容已损坏或解压大小不匹配。');
  }
  if (cursor !== size) throw new Error('Excel 文件的解压大小不匹配。');
  return output;
}

function join(parts) {
  const bytes = parts.map(part => part instanceof Uint8Array ? part : new Uint8Array(part));
  const output = new Uint8Array(bytes.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of bytes) {
    output.set(part, offset);
    offset += part.length;
  }
  return output.buffer;
}

function resolvePart(base, target) {
  const path = target?.trim().split(/[?#]/, 1)[0].replace(/\\/g, '/');
  if (!path || path.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(path)) {
    throw new Error('Excel 工作表链接异常。');
  }
  const parts = path.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const piece of path.split('/')) {
    const segment = decodeURIComponent(piece);
    if (segment === '..') parts.pop();
    else if (segment && segment !== '.') parts.push(segment);
  }
  return parts.join('/');
}

const archive = createZipArchive({
  encode: strToU8,
  decode: bytes => strFromU8(bytes).replace(/^\uFEFF/, ''),
  inflate,
  join,
});
const parser = new DOMParser({
  onError(level, message) {
    if (level !== 'warning') throw new Error(message);
  },
});
const workbook = createWorkbook({
  archive,
  parseXml: source => parser.parseFromString(source, 'application/xml'),
  resolvePart,
});

module.exports = { schedule, workbook };
