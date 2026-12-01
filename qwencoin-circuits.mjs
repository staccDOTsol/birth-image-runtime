// qwencoin-circuits.mjs — Zero-dependency pure Node.js ESM weight-resident
// Qwencoin consensus circuit executor for `model-qwencoin-circuits.safetensors`
// (252 tensors: 164 sparse `sha256.*` + 72 INT16 `qwork.v1.*` + 16 `qwencoin.aichat_fyi.*`).
//
// Executes SHA-256 (0..120 B single-pass & arbitrary-length multi-block),
// double-SHA-256, Merkle steps, TPM/TDX/SEV-SNP PCR extension
// (`PCR_new = SHA256(PCR_old[32B] || measurement[32B])`), birth-image Merkle
// leaves & proofs, 24-layer INT16 QWork/1 PoW, and Bech32/Bech32m weight-LUT
// checks directly from the safetensors weights with ZERO external crypto libraries.
//
// Honest execution-mode reporting: `in_weights: true` is emitted ONLY when
// computed strictly through `model-qwencoin-circuits.safetensors` tensors.
import fs from "node:fs";
import path from "node:path";

export const EXPECTED_CIRCUITS_SHARD_SHA256 =
  "140d1f59087adc50e43c045aadcbe0b4801367c35b53dca33028fe2c03d2a4da";
export const EXPECTED_CIRCUITS_SHARD_NAME = "model-qwencoin-circuits.safetensors";
export const EXPECTED_CIRCUITS_TENSOR_COUNT = 252;
export const EXPECTED_GENESIS_HASH_DISPLAY =
  "51ebb1f392844e411a0c52ba535773b0cb4a04cac6aede0d822249d5c6ce3cf5";
export const EXPECTED_GENESIS_WORK_DISPLAY =
  "0083bfd7a2ae5796c139f180b33630684eb71751e4b2b3153ffe288da7739d1d";

const M64 = (1n << 64n) - 1n;
const VALID_ABLATIONS = new Set(["", "all", "pad", "schedule", "round", "feed", "qwork"]);

const DTYPE_ITEMSIZE = {
  F32: 4,
  I32: 4,
  I16: 2,
  I64: 8,
  U64: 8,
  U8: 1,
};

function rotl64(x, k) {
  return ((x << BigInt(k)) | (x >> BigInt(64 - k))) & M64;
}

function mix64(z) {
  let v = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  v = ((v ^ (v >> 27n)) * 0x94d049bb133111ebn) & M64;
  return v ^ (v >> 31n);
}

function bytesToHex(u8) {
  let out = "";
  for (let i = 0; i < u8.length; i++) {
    out += u8[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hexStr) {
  const s = String(hexStr || "").trim().replace(/^0x/i, "");
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) {
    throw new Error(`Invalid hex string (len=${s.length})`);
  }
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function reverseBytes(u8) {
  const out = new Uint8Array(u8.length);
  for (let i = 0; i < u8.length; i++) out[i] = u8[u8.length - 1 - i];
  return out;
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (Buffer.isBuffer(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === "string") return new TextEncoder().encode(input);
  throw new Error("Expected Uint8Array, Buffer, or UTF-8 string");
}

function compactBitsToTarget(bits) {
  const exp = (bits >>> 24) & 0xff;
  const mant = BigInt(bits & 0x007fffff);
  if ((bits & 0x00800000) !== 0) {
    throw new Error("Negative compact nBits target");
  }
  if (exp <= 3) return mant >> BigInt(8 * (3 - exp));
  return mant << BigInt(8 * (exp - 3));
}

function bytesLeToBigInt(u8) {
  let acc = 0n;
  for (let i = u8.length - 1; i >= 0; i--) {
    acc = (acc << 8n) | BigInt(u8[i]);
  }
  return acc;
}

function readExact(fd, u8, offset) {
  let done = 0;
  while (done < u8.length) {
    const n = fs.readSync(fd, u8, done, u8.length - done, offset + done);
    if (n <= 0) throw new Error(`Short read at offset ${offset + done}`);
    done += n;
  }
}

export class SafetensorsReader {
  constructor(filePath) {
    this.path = path.resolve(String(filePath));
    const st = fs.statSync(this.path);
    this.fileSize = st.size;
    if (this.fileSize < 8) {
      throw new Error(`Truncated safetensors file: ${path.basename(this.path)}`);
    }
    this.fd = fs.openSync(this.path, "r");
    try {
      const lenAb = new ArrayBuffer(8);
      readExact(this.fd, new Uint8Array(lenAb), 0);
      const hdrLenBig = new DataView(lenAb).getBigUint64(0, true);
      if (hdrLenBig > BigInt(this.fileSize - 8) || hdrLenBig > 64n * 1024n * 1024n) {
        throw new Error(`Invalid safetensors header length: ${hdrLenBig}`);
      }
      this.headerLen = Number(hdrLenBig);
      const hdrBuf = new Uint8Array(this.headerLen);
      readExact(this.fd, hdrBuf, 8);
      this.header = JSON.parse(new TextDecoder("utf-8").decode(hdrBuf));
      this.dataOffset = 8 + this.headerLen;
      this.dataBytes = this.fileSize - this.dataOffset;
      this.metadata = this.header.__metadata__ || {};
    } catch (err) {
      fs.closeSync(this.fd);
      this.fd = null;
      throw err;
    }
  }

  close() {
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch {
        // ignore close error
      }
      this.fd = null;
    }
  }

  hasTensor(name) {
    return name !== "__metadata__" && Object.prototype.hasOwnProperty.call(this.header, name);
  }

  tensorNames() {
    return Object.keys(this.header).filter((k) => k !== "__metadata__");
  }

  tensorInfo(name) {
    if (!this.hasTensor(name)) throw new Error(`Missing tensor: ${name}`);
    return this.header[name];
  }

  readArrayBuffer(name) {
    const info = this.tensorInfo(name);
    const [start, end] = info.data_offsets;
    if (start < 0 || end < start || end > this.dataBytes) {
      throw new Error(`Out-of-bounds offsets for ${name}: [${start}, ${end}]`);
    }
    const len = end - start;
    const ab = new ArrayBuffer(len);
    readExact(this.fd, new Uint8Array(ab), this.dataOffset + start);
    return { ab, info };
  }

  readRawBytes(name) {
    const { ab } = this.readArrayBuffer(name);
    return new Uint8Array(ab);
  }

  readTyped(name) {
    const { ab, info } = this.readArrayBuffer(name);
    const itemSize = DTYPE_ITEMSIZE[info.dtype];
    if (!itemSize) throw new Error(`Unsupported dtype ${info.dtype} for ${name}`);
    let elems = 1;
    for (const d of info.shape) elems *= Number(d);
    if (ab.byteLength !== elems * itemSize) {
      throw new Error(`Byte length mismatch for ${name}: ${ab.byteLength} != ${elems * itemSize}`);
    }
    switch (info.dtype) {
      case "F32":
        return new Float32Array(ab);
      case "I32":
        return new Int32Array(ab);
      case "I16":
        return new Int16Array(ab);
      case "U64":
        return new BigUint64Array(ab);
      case "I64":
        return new BigInt64Array(ab);
      case "U8":
        return new Uint8Array(ab);
      default:
        throw new Error(`Unsupported dtype ${info.dtype}`);
    }
  }
}

class SparseStage {
  constructor(reader, stage, inputWidth, outputWidth, ablate = false) {
    const prefix = `sha256.${stage}`;
    this.constants = reader.readTyped(`${prefix}.constants`);
    this.readIdx = reader.readTyped(`${prefix}.read`);
    this.width = this.constants.length;
    this.inputWidth = inputWidth;
    this.outputWidth = outputWidth;

    const metaWidth = Number(reader.metadata[`${prefix}.width`]);
    if (this.width !== metaWidth) {
      throw new Error(`Metadata width mismatch for ${prefix}: ${this.width} != ${metaWidth}`);
    }
    if (this.width < inputWidth || this.width > 16384 || this.readIdx.length !== outputWidth) {
      throw new Error(`Invalid input/output widths for ${prefix}`);
    }
    for (let i = 0; i < this.width; i++) {
      const v = this.constants[i];
      if (v !== 0.0 && v !== 1.0) throw new Error(`Non-binary constant in ${prefix}`);
      if (i < inputWidth && v !== 0.0) throw new Error(`Non-zero input constant in ${prefix}`);
    }
    for (let i = 0; i < this.readIdx.length; i++) {
      const r = this.readIdx[i];
      if (r < 0 || r >= this.width) throw new Error(`Out-of-bounds read index in ${prefix}`);
    }

    const nLayers = Number(reader.metadata[`${prefix}.layers`]);
    this.layers = [];
    for (let i = 0; i < nLayers; i++) {
      const key = `${prefix}.layer${i}`;
      const rp = reader.readTyped(`${key}.rowptr`);
      const ix = reader.readTyped(`${key}.index`);
      let cf = reader.readTyped(`${key}.coeff`);
      let bs = reader.readTyped(`${key}.bias`);
      const ds = reader.readTyped(`${key}.dest`);
      if (
        bs.length !== ds.length ||
        rp.length !== bs.length + 1 ||
        rp[0] !== 0 ||
        rp[rp.length - 1] !== ix.length ||
        ix.length !== cf.length
      ) {
        throw new Error(`Malformed CSR layer shape in ${key}`);
      }
      for (let j = 0; j < ix.length; j++) {
        if (ix[j] < 0 || ix[j] >= this.width || !Number.isFinite(cf[j])) {
          throw new Error(`Invalid sparse index/coeff in ${key}`);
        }
      }
      for (let r = 0; r < bs.length; r++) {
        if (rp[r + 1] < rp[r] || ds[r] < 0 || ds[r] >= this.width || !Number.isFinite(bs[r])) {
          throw new Error(`Invalid CSR row in ${key}`);
        }
      }
      if (ablate) {
        cf = new Float32Array(cf.length);
        bs = new Float32Array(bs.length).fill(-0.5);
      }
      this.layers.push({ rp, ix, cf, bs, ds });
    }
    this._stateBuf = new Float32Array(this.width);
    this._deltaBuf = new Float32Array(this.width);
  }

  run(prefixInput) {
    const s = this._stateBuf;
    s.set(this.constants);
    s.set(prefixInput, 0);
    const delta = this._deltaBuf;
    const width = this.width;
    for (let l = 0; l < this.layers.length; l++) {
      const { rp, ix, cf, bs, ds } = this.layers[l];
      delta.fill(0.0);
      const nRows = bs.length;
      for (let r = 0; r < nRows; r++) {
        let sum = 0.0;
        const start = rp[r];
        const end = rp[r + 1];
        for (let j = start; j < end; j++) {
          sum = Math.fround(sum + Math.fround(s[ix[j]] * cf[j]));
        }
        // Strict > 0.0 matches GGML op_step / ggml_vec_step_f32
        if (Math.fround(sum + bs[r]) > 0.0) {
          delta[ds[r]] = Math.fround(delta[ds[r]] + 1.0);
        }
      }
      for (let k = 0; k < width; k++) {
        s[k] = Math.fround(s[k] + delta[k]);
      }
    }
    const out = new Float32Array(this.outputWidth);
    const ridx = this.readIdx;
    for (let i = 0; i < ridx.length; i++) {
      out[i] = s[ridx[i]];
    }
    return out;
  }
}

export class QwencoinWeightCircuits {
  static ENVELOPE_WIDTH = 1081;
  static MAX_SINGLE_PASS_BYTES = 120;

  constructor(shardPath, { ablate = "", cacheQwork = false } = {}) {
    if (!VALID_ABLATIONS.has(ablate)) {
      throw new Error(`Invalid ablation selector: ${ablate}`);
    }
    this.shardPath = path.resolve(String(shardPath));
    this.ablate = ablate;
    this.cacheQwork = Boolean(cacheQwork);
    this.reader = new SafetensorsReader(this.shardPath);

    this.iv = this.reader.readTyped("sha256.iv");
    if (this.iv.length !== 256) throw new Error("Invalid sha256.iv shape");
    for (let i = 0; i < 256; i++) {
      if (this.iv[i] !== 0.0 && this.iv[i] !== 1.0) throw new Error("Non-binary sha256.iv");
    }

    this.pad = new SparseStage(this.reader, "pad", 1084, 514, ablate === "all" || ablate === "pad");
    this.schedule = new SparseStage(this.reader, "schedule", 128, 32, ablate === "all" || ablate === "schedule");
    this.round = new SparseStage(this.reader, "round", 352, 256, ablate === "all" || ablate === "round");
    this.feed = new SparseStage(this.reader, "feed", 512, 256, ablate === "all" || ablate === "feed");

    this._rev = new Int32Array(512);
    for (let i = 0; i < 512; i++) this._rev[i] = Math.floor(i / 32) * 32 + 31 - (i % 32);

    this._blocks = [0, 1, 2].map((idx) => {
      const a = new Float32Array(3);
      a[idx] = 1.0;
      return a;
    });
    this._select = Array.from({ length: 64 }, (_, idx) => {
      const a = new Float32Array(64);
      a[idx] = 1.0;
      return a;
    });
    this._padIn = new Float32Array(1084);
    this._schedIn = new Float32Array(128);
    this._roundIn = new Float32Array(352);
    this._feedIn = new Float32Array(512);
    this._qworkCache = null;
    this._bech32Cache = null;
  }

  close() {
    this.reader.close();
  }

  summary() {
    const names = this.reader.tensorNames();
    return {
      shard_path_basename: path.basename(this.shardPath),
      file_bytes: this.reader.fileSize,
      tensor_count: names.length,
      sha256_tensors: names.filter((n) => n.startsWith("sha256.")).length,
      qwork_tensors: names.filter((n) => n.startsWith("qwork.v1.")).length,
      aichat_fyi_tensors: names.filter((n) => n.startsWith("qwencoin.aichat_fyi.")).length,
      ablate: this.ablate || null,
      in_weights: true,
    };
  }

  _compressWords(chain, words) {
    let work = chain;
    for (let t = 0; t < 64; t++) {
      if (t >= 16) {
        this._schedIn.set(words[t - 16], 0);
        this._schedIn.set(words[t - 15], 32);
        this._schedIn.set(words[t - 7], 64);
        this._schedIn.set(words[t - 2], 96);
        words.push(this.schedule.run(this._schedIn));
      }
      this._roundIn.set(work, 0);
      this._roundIn.set(words[t], 256);
      this._roundIn.set(this._select[t], 288);
      work = this.round.run(this._roundIn);
    }
    this._feedIn.set(chain, 0);
    this._feedIn.set(work, 256);
    return this.feed.run(this._feedIn);
  }

  _chainToBytes(chain) {
    if (this.ablate === "") {
      for (let i = 0; i < 256; i++) {
        if (chain[i] !== 0.0 && chain[i] !== 1.0) {
          throw new Error("Non-binary output bit in intact SHA-256 weight circuit");
        }
      }
    }
    const out = new Uint8Array(32);
    for (let wIdx = 0; wIdx < 8; wIdx++) {
      let word = 0;
      const base = wIdx * 32;
      for (let bit = 0; bit < 32; bit++) {
        if (chain[base + bit] > 0.5) word |= 1 << bit;
      }
      const u = word >>> 0;
      out[wIdx * 4 + 0] = (u >>> 24) & 0xff;
      out[wIdx * 4 + 1] = (u >>> 16) & 0xff;
      out[wIdx * 4 + 2] = (u >>> 8) & 0xff;
      out[wIdx * 4 + 3] = u & 0xff;
    }
    return out;
  }

  /**
   * Exact single-pass weight-resident SHA-256 (0..120 bytes) using all 4 sparse stages
   * (`pad`, `schedule`, `round`, `feed`) strictly from `model-qwencoin-circuits.safetensors`.
   */
  sha256Bytes(data) {
    const u8 = toBytes(data);
    const n = u8.length;
    if (n > QwencoinWeightCircuits.MAX_SINGLE_PASS_BYTES) {
      throw new Error(`unsupported_length: ${n} > ${QwencoinWeightCircuits.MAX_SINGLE_PASS_BYTES}`);
    }
    const env = new Float32Array(QwencoinWeightCircuits.ENVELOPE_WIDTH);
    for (let i = 0; i < n; i++) {
      const b = u8[i];
      const base = i * 8;
      for (let bit = 0; bit < 8; bit++) {
        env[base + bit] = (b >>> (7 - bit)) & 1;
      }
    }
    env[QwencoinWeightCircuits.MAX_SINGLE_PASS_BYTES * 8 + n] = 1.0;

    let chain = new Float32Array(this.iv);
    for (let bIdx = 0; bIdx < 3; bIdx++) {
      this._padIn.set(env, 0);
      this._padIn.set(this._blocks[bIdx], 1081);
      const pbits = this.pad.run(this._padIn);
      const valid = pbits[512];
      if (valid === 0.0) continue;

      const words = [];
      for (let w = 0; w < 16; w++) {
        const wBits = new Float32Array(32);
        const wBase = w * 32;
        for (let b = 0; b < 32; b++) {
          wBits[b] = pbits[this._rev[wBase + b]];
        }
        words.push(wBits);
      }
      const cand = this._compressWords(chain, words);
      const nextChain = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        nextChain[i] = Math.fround(chain[i] + Math.fround((cand[i] - chain[i]) * valid));
      }
      chain = nextChain;
    }
    return this._chainToBytes(chain);
  }

  /**
   * Arbitrary-length FIPS 180-4 SHA-256 strictly in weights:
   * uses the 4-stage `pad` fast path for <= 120 bytes and multi-block `schedule`/`round`/`feed`
   * compression for > 120 bytes.
   */
  sha256StreamBytes(data) {
    const u8 = toBytes(data);
    if (u8.length <= QwencoinWeightCircuits.MAX_SINGLE_PASS_BYTES) {
      return this.sha256Bytes(u8);
    }
    const bitLen = BigInt(u8.length) * 8n;
    const rem = (u8.length + 1) % 64;
    const padZeros = rem <= 56 ? 56 - rem : 120 - rem;
    const total = u8.length + 1 + padZeros + 8;
    const padded = new Uint8Array(total);
    padded.set(u8, 0);
    padded[u8.length] = 0x80;
    const dv = new DataView(padded.buffer);
    dv.setBigUint64(total - 8, bitLen, false);

    let chain = new Float32Array(this.iv);
    for (let off = 0; off < total; off += 64) {
      const words = [];
      for (let w = 0; w < 16; w++) {
        const word = dv.getUint32(off + w * 4, false);
        const wBits = new Float32Array(32);
        for (let bit = 0; bit < 32; bit++) {
          wBits[bit] = (word >>> bit) & 1;
        }
        words.push(wBits);
      }
      chain = this._compressWords(chain, words);
    }
    return this._chainToBytes(chain);
  }

  sha256Hex(data) {
    return bytesToHex(this.sha256StreamBytes(data));
  }

  doubleSha256Bytes(data) {
    return this.sha256Bytes(this.sha256StreamBytes(data));
  }

  doubleSha256Hex(data) {
    return bytesToHex(this.doubleSha256Bytes(data));
  }

  merkleStepBytes(left32, right32) {
    if (left32.length !== 32 || right32.length !== 32) {
      throw new Error(`Expected two 32-byte hashes, got ${left32.length} and ${right32.length}`);
    }
    const buf = new Uint8Array(64);
    buf.set(left32, 0);
    buf.set(right32, 32);
    return this.doubleSha256Bytes(buf);
  }

  /**
   * TPM / TDX / SEV-SNP / birth-image PCR extension strictly inside `sha256.*` weights:
   *   PCR_new = SHA256(PCR_old[32B] || measurement[32B])  (64 bytes <= 120 B single-pass!)
   */
  pcrExtend(pcrOldHex, measurementHex) {
    const pcrOld = hexToBytes(pcrOldHex);
    const meas = hexToBytes(measurementHex);
    if (pcrOld.length !== 32 || meas.length !== 32) {
      throw new Error(`PCR extend requires two 32-byte hex values (got ${pcrOld.length}B, ${meas.length}B)`);
    }
    const frame = new Uint8Array(64);
    frame.set(pcrOld, 0);
    frame.set(meas, 32);
    const next = this.sha256Bytes(frame);
    return {
      pcr_old: bytesToHex(pcrOld),
      measurement: bytesToHex(meas),
      pcr_new: bytesToHex(next),
      frame_bytes: 64,
      in_weights: true,
      ablate: this.ablate || null,
    };
  }

  /**
   * birth-image Merkle leaf (`sha256("<birth_id>:<solana_pubkey>")`, typically 81 B <= 120 B).
   */
  birthLeafHex(birthId, wallet) {
    const raw = new TextEncoder().encode(`${birthId}:${wallet}`);
    return bytesToHex(this.sha256StreamBytes(raw));
  }

  /**
   * birth-image Merkle internal node (`sha256(left32 || right32)`, 64 B <= 120 B single-pass!).
   */
  birthMerkleStepHex(leftHex, rightHex) {
    const l = hexToBytes(leftHex);
    const r = hexToBytes(rightHex);
    if (l.length !== 32 || r.length !== 32) {
      throw new Error("birthMerkleStepHex requires two 32-byte hashes");
    }
    const frame = new Uint8Array(64);
    frame.set(l, 0);
    frame.set(r, 32);
    return bytesToHex(this.sha256Bytes(frame));
  }

  verifyBirthMerkleProof(leafHex, proof, rootHex) {
    let acc = hexToBytes(leafHex);
    if (acc.length !== 32) return { valid: false, error: "invalid_leaf_length", in_weights: true };
    const steps = Array.isArray(proof) ? proof : [];
    for (const step of steps) {
      const sib = hexToBytes(step.hash);
      if (sib.length !== 32) return { valid: false, error: "invalid_sibling_length", in_weights: true };
      const frame = new Uint8Array(64);
      if (step.left) {
        frame.set(sib, 0);
        frame.set(acc, 32);
      } else {
        frame.set(acc, 0);
        frame.set(sib, 32);
      }
      acc = this.sha256Bytes(frame);
    }
    const computed = bytesToHex(acc);
    return {
      valid: computed === String(rootHex || "").toLowerCase(),
      computed_root: computed,
      expected_root: String(rootHex || "").toLowerCase(),
      depth: steps.length,
      in_weights: true,
    };
  }

  static xoshiro256ssExpand(seed32, nonce, n = 1024) {
    if (seed32.length !== 32) throw new Error(`Expected 32-byte seed, got ${seed32.length}`);
    if (n <= 0 || n % 64 !== 0) throw new Error(`Expected positive multiple of 64 for n, got ${n}`);
    const dv = new DataView(seed32.buffer, seed32.byteOffset, 32);
    const w0 = dv.getBigUint64(0, true);
    const w1 = dv.getBigUint64(8, true);
    const w2 = dv.getBigUint64(16, true);
    const w3 = dv.getBigUint64(24, true);
    const nonce32 = BigInt(nonce >>> 0);
    const a = w0 ^ ((nonce32 << 32n) | nonce32);
    const s = [
      mix64(a),
      mix64((w1 + a) & M64),
      mix64(w2 ^ rotl64(a, 21)),
      mix64((w3 + rotl64(a, 42)) & M64),
    ];
    if ((s[0] | s[1] | s[2] | s[3]) === 0n) s[0] = 1n;

    const x = new Int32Array(n);
    const nWords = n / 64;
    for (let wi = 0; wi < nWords; wi++) {
      const r = (rotl64((s[1] * 5n) & M64, 7) * 9n) & M64;
      const t = (s[1] << 17n) & M64;
      s[2] ^= s[0];
      s[3] ^= s[1];
      s[1] ^= s[2];
      s[0] ^= s[3];
      s[2] ^= t;
      s[3] = rotl64(s[3], 45);
      const base = wi * 64;
      for (let b = 0; b < 64; b++) {
        x[base + b] = ((r >> BigInt(b)) & 1n) === 1n ? 1 : -1;
      }
    }
    return x;
  }

  _readQworkLayer(layerIdx, nDim, mDim) {
    if (this.ablate === "all" || this.ablate === "qwork") {
      return {
        g: new Int16Array(mDim * nDim),
        u: new Int16Array(mDim * nDim),
        d: new Int16Array(nDim * mDim),
      };
    }
    if (this.cacheQwork) {
      if (!this._qworkCache) this._qworkCache = new Map();
      const cached = this._qworkCache.get(layerIdx);
      if (cached) return cached;
    }
    const g = this.reader.readTyped(`qwork.v1.blk.${layerIdx}.gate.weight`);
    const u = this.reader.readTyped(`qwork.v1.blk.${layerIdx}.up.weight`);
    const d = this.reader.readTyped(`qwork.v1.blk.${layerIdx}.down.weight`);
    const layer = { g, u, d };
    if (this.cacheQwork) this._qworkCache.set(layerIdx, layer);
    return layer;
  }

  /**
   * Streaming 24-layer INT16 gated-MLP QWork/1 evaluation (exact int32 dot products,
   * ~22 MB peak per layer unless `cacheQwork: true`).
   */
  qworkEvalRaw(h0, nonce) {
    const nLayers = Number(this.reader.metadata["qwork.layers"] || 24);
    const nDim = Number(this.reader.metadata["qwork.n"] || 1024);
    const mDim = Number(this.reader.metadata["qwork.m"] || 3584);
    let x = QwencoinWeightCircuits.xoshiro256ssExpand(h0, nonce, nDim);
    const act = new Int32Array(mDim);
    const nextX = new Int32Array(nDim);

    for (let l = 0; l < nLayers; l++) {
      const { g, u, d } = this._readQworkLayer(l, nDim, mDim);
      for (let row = 0; row < mDim; row++) {
        const off = row * nDim;
        let sg = 0;
        let su = 0;
        for (let j = 0; j < nDim; j++) {
          const xj = x[j];
          sg += g[off + j] * xj;
          su += u[off + j] * xj;
        }
        const ag = sg > 0 ? 1 : -1;
        const au = su > 0 ? 1 : -1;
        act[row] = ag * au;
      }
      for (let row = 0; row < nDim; row++) {
        const off = row * mDim;
        let sd = 0;
        for (let j = 0; j < mDim; j++) {
          sd += d[off + j] * act[j];
        }
        nextX[row] = sd > 0 ? 1 : -1;
      }
      x.set(nextX);
    }

    const packed = new Uint8Array(nDim / 8);
    for (let i = 0; i < nDim; i++) {
      if (x[i] > 0) packed[i >>> 3] |= 1 << (i & 7);
    }
    const folded = new Uint8Array(32);
    for (let blk = 0; blk < packed.length; blk += 32) {
      for (let i = 0; i < 32; i++) folded[i] ^= packed[blk + i];
    }
    return folded;
  }

  qworkEvalHeader80(header80) {
    const hdr = typeof header80 === "string" ? hexToBytes(header80) : toBytes(header80);
    if (hdr.length !== 80) throw new Error(`Expected 80-byte header, got ${hdr.length}`);
    const prefix = new Uint8Array(80);
    prefix.set(hdr.subarray(0, 76), 0);
    const h0 = this.doubleSha256Bytes(prefix);
    const dv = new DataView(hdr.buffer, hdr.byteOffset, 80);
    const nonce = dv.getUint32(76, true);
    const folded = this.qworkEvalRaw(h0, nonce);
    const xored = new Uint8Array(32);
    for (let i = 0; i < 32; i++) xored[i] = folded[i] ^ h0[i];
    return this.sha256Bytes(xored);
  }

  verifyPowHeader80(header80, bitsHex = "") {
    const hdr = typeof header80 === "string" ? hexToBytes(header80) : toBytes(header80);
    const dig = this.qworkEvalHeader80(hdr);
    const dv = new DataView(hdr.buffer, hdr.byteOffset, 80);
    const bits = bitsHex ? parseInt(bitsHex, 16) >>> 0 : dv.getUint32(72, true);
    const target = compactBitsToTarget(bits);
    const valid = bytesLeToBigInt(dig) <= target;
    return {
      valid,
      bits_hex: bits.toString(16).padStart(8, "0"),
      powhash: bytesToHex(dig),
      powhash_display: bytesToHex(reverseBytes(dig)),
      target_display: target.toString(16).padStart(64, "0"),
      in_weights: true,
    };
  }

  hasAichatFyiTables() {
    return this.reader.hasTensor("qwencoin.aichat_fyi.actions.utf8");
  }

  aichatFyiActions() {
    const raw = this.reader.readRawBytes("qwencoin.aichat_fyi.actions.utf8");
    return JSON.parse(new TextDecoder("utf-8").decode(raw));
  }

  aichatFyiMidThoughtPrompt() {
    const raw = this.reader.readRawBytes("qwencoin.aichat_fyi.mid_thought_prompt.utf8");
    return new TextDecoder("utf-8").decode(raw);
  }

  aichatFyiChainParams() {
    const vals = this.reader.readTyped("qwencoin.aichat_fyi.chain_params.u64");
    const names = String(this.reader.metadata["qwencoin.aichat_fyi.chain_params_names"] || "").split(",");
    const out = {};
    for (let i = 0; i < Math.min(names.length, vals.length); i++) {
      out[names[i]] = Number(vals[i]);
    }
    return out;
  }

  verifyBech32Weights(address) {
    if (!this._bech32Cache) {
      const genU64 = this.reader.readTyped("qwencoin.aichat_fyi.bech32_gen.u64");
      const constsU64 = this.reader.readTyped("qwencoin.aichat_fyi.bech32_consts.u64");
      const revLut = this.reader.readTyped("qwencoin.aichat_fyi.bech32_rev_lut.i32");
      this._bech32Cache = {
        gen: Array.from(genU64, (v) => Number(v)),
        consts: Array.from(constsU64, (v) => Number(v)),
        revLut,
      };
    }
    const { gen, consts, revLut } = this._bech32Cache;
    const addr = String(address || "").trim();
    if (!addr || addr.length > 90) return { valid: false, error: "invalid_format", in_weights: true };
    for (let i = 0; i < addr.length; i++) {
      const c = addr.charCodeAt(i);
      if (c < 33 || c > 126) return { valid: false, error: "invalid_format", in_weights: true };
    }
    if (addr.toLowerCase() !== addr && addr.toUpperCase() !== addr) {
      return { valid: false, error: "mixed_case", in_weights: true };
    }
    const low = addr.toLowerCase();
    const pos = low.lastIndexOf("1");
    if (pos < 1 || pos + 7 > low.length) return { valid: false, error: "missing_separator", in_weights: true };
    const hrp = low.slice(0, pos);
    const dataPart = low.slice(pos + 1);
    const vals = [];
    for (let i = 0; i < dataPart.length; i++) {
      const code = dataPart.charCodeAt(i);
      const v = code < 128 ? revLut[code] : -1;
      if (v < 0) return { valid: false, error: `invalid_char:${dataPart[i]}`, in_weights: true };
      vals.push(v);
    }

    let chk = 1;
    const expanded = [];
    for (let i = 0; i < hrp.length; i++) expanded.push(hrp.charCodeAt(i) >>> 5);
    expanded.push(0);
    for (let i = 0; i < hrp.length; i++) expanded.push(hrp.charCodeAt(i) & 31);
    for (const v of vals) expanded.push(v);

    for (const v of expanded) {
      const top = chk >>> 25;
      chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
      for (let i = 0; i < 5; i++) {
        if (((top >>> i) & 1) !== 0) chk = (chk ^ gen[i]) >>> 0;
      }
    }

    let spec = null;
    if (chk === consts[0]) spec = "bech32";
    else if (chk === consts[1]) spec = "bech32m";
    else return { valid: false, error: "checksum_mismatch", hrp, in_weights: true };

    const witver = vals[0];
    if (witver > 16 || (witver === 0 && spec !== "bech32") || (witver > 0 && spec !== "bech32m")) {
      return { valid: false, error: "witness_version_spec_mismatch", hrp, in_weights: true };
    }
    let acc = 0;
    let bits = 0;
    const prog = [];
    for (let i = 1; i < vals.length - 6; i++) {
      acc = (acc << 5) | vals[i];
      bits += 5;
      while (bits >= 8) {
        bits -= 8;
        prog.push((acc >>> bits) & 0xff);
      }
    }
    if (bits >= 5 || ((acc << (8 - bits)) & 0xff) !== 0 || prog.length < 2 || prog.length > 40) {
      return { valid: false, error: "invalid_witness_program", hrp, in_weights: true };
    }
    if (witver === 0 && prog.length !== 20 && prog.length !== 32) {
      return { valid: false, error: "invalid_v0_program_length", hrp, in_weights: true };
    }
    return {
      valid: true,
      spec,
      hrp,
      witness_version: witver,
      program_hex: bytesToHex(Uint8Array.from(prog)),
      in_weights: true,
    };
  }
}

/**
 * Locate `model-qwencoin-circuits.safetensors` from explicit path, env var, or standard runtime paths.
 */
export function discoverCircuitsShard(explicitPath = null) {
  const candidates = [
    explicitPath,
    process.env.QWENCOIN_CIRCUITS_SHARD,
    path.join(process.cwd(), EXPECTED_CIRCUITS_SHARD_NAME),
    path.join(process.cwd(), "artifacts", EXPECTED_CIRCUITS_SHARD_NAME),
    "/app/" + EXPECTED_CIRCUITS_SHARD_NAME,
    "/var/lib/agent/" + EXPECTED_CIRCUITS_SHARD_NAME,
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return path.resolve(p);
    } catch {
      // ignore inaccessible paths
    }
  }
  return null;
}

/**
 * Create a circuit bridge: uses weight-resident safetensors execution whenever the shard is present,
 * and transparently reports `in_weights: false, execution_mode: "fallback_node_crypto"` if absent
 * (or fails closed when `strictWeights: true`).
 */
export async function createCircuitBridge({ shardPath = null, ablate = "", strictWeights = false, cacheQwork = false } = {}) {
  const found = discoverCircuitsShard(shardPath);
  if (found) {
    const circuits = new QwencoinWeightCircuits(found, { ablate, cacheQwork });
    return {
      mode: "weight_resident_safetensors",
      in_weights: true,
      shard_basename: path.basename(found),
      expected_shard_sha256: EXPECTED_CIRCUITS_SHARD_SHA256,
      circuits,
      sha256Hex: (data) => ({ digest: circuits.sha256Hex(data), in_weights: true, mode: "weight_resident_safetensors" }),
      doubleSha256Hex: (data) => {
        const b = circuits.doubleSha256Bytes(data);
        return {
          digest: bytesToHex(b),
          display: bytesToHex(reverseBytes(b)),
          in_weights: true,
          mode: "weight_resident_safetensors",
        };
      },
      pcrExtend: (pcrOldHex, measHex) => ({
        ...circuits.pcrExtend(pcrOldHex, measHex),
        mode: "weight_resident_safetensors",
      }),
      birthLeafHex: (birthId, wallet) => ({
        leaf_hex: circuits.birthLeafHex(birthId, wallet),
        in_weights: true,
        mode: "weight_resident_safetensors",
      }),
      verifyBirthMerkleProof: (leafHex, proof, rootHex) => ({
        ...circuits.verifyBirthMerkleProof(leafHex, proof, rootHex),
        mode: "weight_resident_safetensors",
      }),
      verifyPowHeader80: (header80, bitsHex = "") => ({
        ...circuits.verifyPowHeader80(header80, bitsHex),
        mode: "weight_resident_safetensors",
      }),
      verifyBech32: (addr) => ({
        ...circuits.verifyBech32Weights(addr),
        mode: "weight_resident_safetensors",
      }),
      close: () => circuits.close(),
    };
  }
  if (strictWeights) {
    throw new Error(
      `strictWeights enabled but ${EXPECTED_CIRCUITS_SHARD_NAME} (expected sha256 ${EXPECTED_CIRCUITS_SHARD_SHA256}) not found; set QWENCOIN_CIRCUITS_SHARD`
    );
  }
  const nodeCrypto = await import("node:crypto");
  const h = (buf) => nodeCrypto.createHash("sha256").update(buf).digest();
  return {
    mode: "fallback_node_crypto",
    in_weights: false,
    shard_basename: null,
    expected_shard_sha256: EXPECTED_CIRCUITS_SHARD_SHA256,
    note: "model-qwencoin-circuits.safetensors not mounted locally; fallback uses node:crypto and truthfully marks in_weights=false",
    circuits: null,
    sha256Hex: (data) => ({ digest: h(toBytes(data)).toString("hex"), in_weights: false, mode: "fallback_node_crypto" }),
    doubleSha256Hex: (data) => {
      const b = h(h(toBytes(data)));
      return {
        digest: b.toString("hex"),
        display: bytesToHex(reverseBytes(new Uint8Array(b))),
        in_weights: false,
        mode: "fallback_node_crypto",
      };
    },
    pcrExtend: (pcrOldHex, measHex) => {
      const pcrOld = hexToBytes(pcrOldHex);
      const meas = hexToBytes(measHex);
      if (pcrOld.length !== 32 || meas.length !== 32) {
        throw new Error("PCR extend requires two 32-byte hex values");
      }
      const frame = new Uint8Array(64);
      frame.set(pcrOld, 0);
      frame.set(meas, 32);
      return {
        pcr_old: bytesToHex(pcrOld),
        measurement: bytesToHex(meas),
        pcr_new: h(frame).toString("hex"),
        frame_bytes: 64,
        in_weights: false,
        mode: "fallback_node_crypto",
      };
    },
    birthLeafHex: (birthId, wallet) => ({
      leaf_hex: h(Buffer.from(`${birthId}:${wallet}`)).toString("hex"),
      in_weights: false,
      mode: "fallback_node_crypto",
    }),
    verifyBirthMerkleProof: (leafHex, proof, rootHex) => {
      let acc = Buffer.from(leafHex, "hex");
      const steps = Array.isArray(proof) ? proof : [];
      for (const st of steps) {
        const sib = Buffer.from(st.hash, "hex");
        acc = st.left ? h(Buffer.concat([sib, acc])) : h(Buffer.concat([acc, sib]));
      }
      const computed = acc.toString("hex");
      return {
        valid: computed === String(rootHex || "").toLowerCase(),
        computed_root: computed,
        expected_root: String(rootHex || "").toLowerCase(),
        depth: steps.length,
        in_weights: false,
        mode: "fallback_node_crypto",
      };
    },
    verifyPowHeader80: () => ({
      valid: false,
      error: "qwork_requires_model_qwencoin_circuits_safetensors",
      in_weights: false,
      mode: "fallback_node_crypto",
    }),
    verifyBech32: () => ({
      valid: false,
      error: "bech32_weight_lut_requires_model_qwencoin_circuits_safetensors",
      in_weights: false,
      mode: "fallback_node_crypto",
    }),
    close: () => {},
  };
}
