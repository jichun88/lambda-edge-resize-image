#!/usr/bin/env node
/**
 * Windows 환경에서 Unix 경로 구분자(/)로 zip을 생성합니다.
 * Compress-Archive는 백슬래시(\)를 사용해 Lambda에서 경로가 깨지는 문제가 있습니다.
 *
 * 사용법: node zip.mjs <소스폴더> <출력zip경로>
 */

import fs   from "fs";
import path from "path";
import { createWriteStream } from "fs";
import { pipeline } from "stream/promises";

// 경량 zip 구현 (외부 의존성 없음, Node.js 내장만 사용)
// zlib deflate + ZIP 포맷 직접 생성

const [,, srcDir, outZip] = process.argv;

if (!srcDir || !outZip) {
  console.error("사용법: node zip.mjs <소스폴더> <출력zip경로>");
  process.exit(1);
}

import zlib from "zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeUInt16LE(buf, val, off) { buf[off] = val & 0xff; buf[off+1] = (val >> 8) & 0xff; }
function writeUInt32LE(buf, val, off) {
  buf[off]   =  val        & 0xff;
  buf[off+1] = (val >>  8) & 0xff;
  buf[off+2] = (val >> 16) & 0xff;
  buf[off+3] = (val >> 24) & 0xff;
}

function collectFiles(dir, base = "") {
  const entries = [];
  for (const name of fs.readdirSync(dir)) {
    const full  = path.join(dir, name);
    // Unix 경로 구분자 강제 사용
    const entry = base ? `${base}/${name}` : name;
    const stat  = fs.statSync(full);
    if (stat.isDirectory()) {
      entries.push(...collectFiles(full, entry));
    } else {
      entries.push({ full, entry, stat });
    }
  }
  return entries;
}

async function buildZip(srcDir, outZip) {
  const files   = collectFiles(path.resolve(srcDir));
  const chunks  = [];
  const central = [];
  let   offset  = 0;

  for (const { full, entry, stat } of files) {
    const data       = fs.readFileSync(full);
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const crc        = crc32(data);
    const nameBuf    = Buffer.from(entry, "utf8");

    // Local file header
    const lhSize = 30 + nameBuf.length;
    const lh     = Buffer.alloc(lhSize, 0);
    writeUInt32LE(lh, 0x04034b50, 0);  // signature
    writeUInt16LE(lh, 20,         4);  // version needed
    writeUInt16LE(lh, 0,          6);  // flags
    writeUInt16LE(lh, 8,          8);  // compression: deflate
    writeUInt16LE(lh, 0,         10);  // mod time
    writeUInt16LE(lh, 0,         12);  // mod date
    writeUInt32LE(lh, crc,       14);  // crc32
    writeUInt32LE(lh, compressed.length, 18); // compressed size
    writeUInt32LE(lh, data.length,       22); // uncompressed size
    writeUInt16LE(lh, nameBuf.length,    26); // name length
    writeUInt16LE(lh, 0,                 28); // extra length
    nameBuf.copy(lh, 30);

    chunks.push(lh, compressed);

    // Central directory entry
    const cdSize = 46 + nameBuf.length;
    const cd     = Buffer.alloc(cdSize, 0);
    writeUInt32LE(cd, 0x02014b50,        0);  // signature
    writeUInt16LE(cd, 20,                4);  // version made by
    writeUInt16LE(cd, 20,                6);  // version needed
    writeUInt16LE(cd, 0,                 8);  // flags
    writeUInt16LE(cd, 8,                10);  // compression
    writeUInt16LE(cd, 0,                12);  // mod time
    writeUInt16LE(cd, 0,                14);  // mod date
    writeUInt32LE(cd, crc,              16);  // crc32
    writeUInt32LE(cd, compressed.length,20);  // compressed size
    writeUInt32LE(cd, data.length,      24);  // uncompressed size
    writeUInt16LE(cd, nameBuf.length,   28);  // name length
    writeUInt16LE(cd, 0,                30);  // extra length
    writeUInt16LE(cd, 0,                32);  // comment length
    writeUInt16LE(cd, 0,                34);  // disk start
    writeUInt16LE(cd, 0,                36);  // int attributes
    writeUInt32LE(cd, 0,                38);  // ext attributes
    writeUInt32LE(cd, offset,           42);  // local header offset
    nameBuf.copy(cd, 46);

    central.push(cd);
    offset += lh.length + compressed.length;
  }

  const cdBuf    = Buffer.concat(central);
  const eocd     = Buffer.alloc(22, 0);
  writeUInt32LE(eocd, 0x06054b50,    0);  // signature
  writeUInt16LE(eocd, 0,             4);  // disk number
  writeUInt16LE(eocd, 0,             6);  // disk with cd
  writeUInt16LE(eocd, files.length,  8);  // entries on disk
  writeUInt16LE(eocd, files.length, 10);  // total entries
  writeUInt32LE(eocd, cdBuf.length, 12);  // cd size
  writeUInt32LE(eocd, offset,       16);  // cd offset
  writeUInt16LE(eocd, 0,            20);  // comment length

  const finalBuf = Buffer.concat([...chunks, cdBuf, eocd]);
  fs.writeFileSync(outZip, finalBuf);

  const sizeMB = (finalBuf.length / 1024 / 1024).toFixed(2);
  console.log(`  ZIP 생성 완료: ${outZip} (${sizeMB} MB, ${files.length}개 파일)`);
}

await buildZip(srcDir, outZip);
