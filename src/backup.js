// 极简 tar 打包/解包（ustar 格式），不引入第三方依赖。
// 用途：把各站点的登录会话目录打成一个包，再交给上层做 gzip + AES-GCM 加密。
const BLOCK = 512;

function toOctal(num, len) {
  const s = Math.max(0, Math.floor(num)).toString(8);
  return s.padStart(len - 1, '0') + '\0';
}

function splitName(name) {
  const bytes = Buffer.byteLength(name, 'utf8');
  if (bytes <= 100) return { prefix: '', name };
  const idx = name.lastIndexOf('/');
  if (idx <= 0) throw new Error('tar: path too long: ' + name);
  const prefix = name.slice(0, idx);
  const rest = name.slice(idx + 1);
  if (Buffer.byteLength(prefix, 'utf8') > 155 || Buffer.byteLength(rest, 'utf8') > 100) {
    throw new Error('tar: path too long: ' + name);
  }
  return { prefix, name: rest };
}

function header({ name, size, mtime, mode }) {
  const { prefix, name: short } = splitName(name);
  const buf = Buffer.alloc(BLOCK, 0);
  buf.write(short, 0, 100, 'utf8');
  buf.write(toOctal(mode ?? 0o644, 8), 100, 8, 'ascii');
  buf.write(toOctal(0, 8), 108, 8, 'ascii');
  buf.write(toOctal(0, 8), 116, 8, 'ascii');
  buf.write(toOctal(size, 12), 124, 12, 'ascii');
  buf.write(toOctal(mtime ?? Math.floor(Date.now() / 1000), 12), 136, 12, 'ascii');
  buf.write('        ', 148, 8, 'ascii'); // 校验和先填空格
  buf.write('0', 156, 1, 'ascii');
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');
  buf.write(prefix, 345, 155, 'utf8');

  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += buf[i];
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return buf;
}

/** entries: [{ name: 'svc-doubao/Network/Cookies', data: Buffer }] */
function tarPack(entries) {
  const parts = [];
  for (const e of entries) {
    const data = e.data || Buffer.alloc(0);
    parts.push(header({ name: e.name, size: data.length }));
    parts.push(data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(parts);
}

function readString(buf, start, len) {
  let end = start;
  const limit = start + len;
  while (end < limit && buf[end] !== 0) end += 1;
  return buf.toString('utf8', start, end);
}

/** 返回 [{ name, data }]，忽略目录项 */
function tarParse(buf) {
  const out = [];
  let off = 0;
  while (off + BLOCK <= buf.length) {
    const block = buf.subarray(off, off + BLOCK);
    if (block.every((b) => b === 0)) break;
    const short = readString(block, 0, 100);
    const prefix = readString(block, 345, 155);
    const size = parseInt(readString(block, 124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(block[156]) || '0';
    const name = prefix ? `${prefix}/${short}` : short;
    off += BLOCK;
    if (type === '0' || type === '\0') {
      out.push({ name, data: Buffer.from(buf.subarray(off, off + size)) });
    }
    off += Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
}

const crypto = require('crypto');
const zlib = require('zlib');

const MAGIC = 'FAIBK001';

/**
 * 组包并加密。keyBlob 是调用方用 safeStorage 包装过的密钥串（写进头里）。
 * entries: [{ name, data }]
 */
function encodeBackup(entries, key, keyBlob, extra = {}) {
  const gz = zlib.gzipSync(tarPack(entries), { level: 6 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const cipherText = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();

  const headerObj = { v: 1, at: Date.now(), sites: 0, files: entries.length, key: keyBlob, ...extra };
  const headerBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);
  return {
    buffer: Buffer.concat([Buffer.from(MAGIC, 'ascii'), lenBuf, headerBuf, iv, tag, cipherText]),
    header: headerObj,
  };
}

/** 解包，出错抛异常 */
function decodeBackup(buf, key) {
  if (buf.length < 12 + 28 || buf.subarray(0, 8).toString('ascii') !== MAGIC) {
    throw new Error('bad-format');
  }
  const headerLen = buf.readUInt32BE(8);
  const header = JSON.parse(buf.subarray(12, 12 + headerLen).toString('utf8'));
  const iv = buf.subarray(12 + headerLen, 12 + headerLen + 12);
  const tag = buf.subarray(12 + headerLen + 12, 12 + headerLen + 28);
  const cipherText = buf.subarray(12 + headerLen + 28);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(cipherText), decipher.final()]);
  return { header, entries: tarParse(zlib.gunzipSync(plain)) };
}

module.exports = { tarPack, tarParse, encodeBackup, decodeBackup, MAGIC };