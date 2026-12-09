/* 零依赖 ZIP 读取：只支持 stored / deflate，够读 DeepSeek 导出包 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DeepZip = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const SIG_EOCD = 0x06054b50;
  const SIG_CENTRAL = 0x02014b50;
  const SIG_LOCAL = 0x04034b50;

  const utf8 = new TextDecoder('utf-8', { fatal: false });

  function u16(dv, off) { return dv.getUint16(off, true); }
  function u32(dv, off) { return dv.getUint32(off, true); }

  function findEOCD(dv) {
    const max = Math.min(dv.byteLength, 0xffff + 22);
    for (let i = 22; i <= max; i++) {
      const off = dv.byteLength - i;
      if (u32(dv, off) === SIG_EOCD) return off;
    }
    return -1;
  }

  async function inflateRaw(bytes) {
    if (typeof root.DecompressionStream === 'function') {
      const ds = new root.DecompressionStream('deflate-raw');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (typeof require === 'function') {
      const zlib = require('zlib');
      return new Uint8Array(zlib.inflateRawSync(Buffer.from(bytes)));
    }
    throw new Error('当前浏览器不支持解压（缺少 DecompressionStream）');
  }

  /**
   * 解析 zip。
   * @param {ArrayBuffer|Uint8Array} input
   * @returns {Promise<{entries: Array<{name:string,size:number,bytes:Uint8Array}>, get:(name:string)=>object|undefined}>}
   */
  async function read(input) {
    const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

    if (buf.byteLength < 22) throw new Error('文件太小，不是有效的 ZIP');
    const eocd = findEOCD(dv);
    if (eocd < 0) throw new Error('没找到 ZIP 目录结构，可能文件损坏或不是 ZIP');

    let count = u16(dv, eocd + 10);
    let cdOffset = u32(dv, eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff) {
      throw new Error('这是 ZIP64 格式，暂不支持；请解压后直接导入 conversations.json');
    }

    const entries = [];
    let p = cdOffset;
    for (let i = 0; i < count; i++) {
      if (p + 46 > buf.byteLength || u32(dv, p) !== SIG_CENTRAL) break;
      const flags = u16(dv, p + 8);
      const method = u16(dv, p + 10);
      const compSize = u32(dv, p + 20);
      const nameLen = u16(dv, p + 28);
      const extraLen = u16(dv, p + 30);
      const commentLen = u16(dv, p + 32);
      const localOff = u32(dv, p + 42);
      const name = utf8.decode(buf.subarray(p + 46, p + 46 + nameLen));

      const isDir = name.endsWith('/');
      if (!isDir) {
        if (u32(dv, localOff) !== SIG_LOCAL) throw new Error('ZIP 局部文件头损坏：' + name);
        const lNameLen = u16(dv, localOff + 26);
        const lExtraLen = u16(dv, localOff + 28);
        const dataStart = localOff + 30 + lNameLen + lExtraLen;
        if (compSize === 0xffffffff) throw new Error('ZIP64 条目暂不支持：' + name);
        const raw = buf.subarray(dataStart, dataStart + compSize);
        let bytes;
        if (method === 0) bytes = raw;
        else if (method === 8) bytes = await inflateRaw(raw);
        else throw new Error('不支持的压缩方式（' + method + '）：' + name);
        entries.push({ name, size: bytes.byteLength, bytes, encrypted: !!(flags & 1) });
      }
      p += 46 + nameLen + extraLen + commentLen;
    }

    function get(name) {
      const lower = name.toLowerCase();
      return entries.find(e => e.name.toLowerCase() === lower) ||
        entries.find(e => e.name.toLowerCase().endsWith('/' + lower));
    }

    return { entries, get };
  }

  /** 从 zip 里找出最可能的会话 JSON 条目 */
  function pickConversationEntries(zip) {
    const wanted = ['conversations.json', 'conversation.json', 'chats.json', 'chat.json', 'data.json'];
    const out = [];
    for (const w of wanted) {
      const hit = zip.get(w);
      if (hit) out.push(hit);
    }
    if (!out.length) {
      for (const e of zip.entries) {
        if (/\.json$/i.test(e.name) && !/user|account|profile|setting|index|meta/i.test(e.name)) out.push(e);
      }
    }
    return out;
  }

  return { read, pickConversationEntries };
});
