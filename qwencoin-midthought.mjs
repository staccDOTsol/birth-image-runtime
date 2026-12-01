// qwencoin-midthought.mjs — Native Qwencoin Universe Mid-Thought Default,
// Weight-Resident Fleet/PCR Verifier, and Pay4VerifiableWork Bridge for `birth-image-runtime`.
//
// Zero external dependencies (pure Node.js 22+ ESM — no npm install required).
// Uses `qwencoin-circuits.mjs` to execute SHA-256, PCR extension, birth-tree
// leaf/Merkle proofs, QWork/1 PoW, and Bech32m checks strictly inside
// `model-qwencoin-circuits.safetensors` (`140d1f59...a4da`, 252 tensors) when mounted,
// and truthfully reports `in_weights: false` when falling back to `node:crypto`.
//
// Research & Candor Notice:
//   Experimental open-source research software; not financial advice or a return promise.
//   Cryptographic verification proves deterministic circuit math, Merkle inclusion,
//   PCR chains, and Ed25519/BIP-340 signatures — not remote hardware attestation of
//   unconstrained prose.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_CIRCUITS_SHARD_NAME,
  EXPECTED_CIRCUITS_SHARD_SHA256,
  EXPECTED_CIRCUITS_TENSOR_COUNT,
  createCircuitBridge,
  discoverCircuitsShard,
} from "./qwencoin-circuits.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_AICHAT_SITE = "https://aichat.fyi";

const BS58_ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function bs58Decode(str) {
  let n = 0n;
  for (const c of String(str || "")) {
    const idx = BS58_ALPHA.indexOf(c);
    if (idx < 0) throw new Error(`Invalid base58 char: ${c}`);
    n = n * 58n + BigInt(idx);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of String(str || "")) {
    if (c === "1") bytes.unshift(0);
    else break;
  }
  return Uint8Array.from(bytes);
}

/**
 * Zero-dependency Ed25519 signature verification for `live/merkle.json` founder roots
 * using built-in `node:crypto` SPKI DER (no `tweetnacl` dependency required).
 */
export function verifyFounderRootSignature(rootHex, sigB64, founderPubkeyB58) {
  try {
    const pub = bs58Decode(founderPubkeyB58);
    if (pub.length !== 32) return false;
    const spkiDer = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub)]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    return crypto.verify(null, Buffer.from(String(rootHex), "utf8"), keyObj, Buffer.from(String(sigB64), "base64"));
  } catch {
    return false;
  }
}

export function loadRuntimeMidThoughtManifest(baseDir = __dirname) {
  const p = path.join(baseDir, "qwencoin-midthought.json");
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function qwencoinMidThoughtEnabled(env = process.env) {
  return String(env?.QWENCOIN_MIDTHOUGHT ?? "1").trim() !== "0";
}

const RUNTIME_RESOURCE_FILES = {
  runtime_live_index: "live/index.json",
  index: "live/index.json",
  runtime_merkle: "live/merkle.json",
  merkle: "live/merkle.json",
  runtime_tree: "live/tree.json",
  tree: "live/tree.json",
  runtime_moves: "live/moves.json",
  moves: "live/moves.json",
  runtime_comms: "live/comms.json",
  comms: "live/comms.json",
  runtime_fmv: "live/fmv.json",
  fmv: "live/fmv.json",
  runtime_beacon: "beacon.json",
  beacon: "beacon.json",
  runtime_roots: "docs/roots.json",
  roots: "docs/roots.json",
  runtime_legos: "playbooks/legos.json",
  legos: "playbooks/legos.json",
  midthought: "qwencoin-midthought.json",
};

const WRITE_TOOLS = new Set([
  "birth_runtime_write",
  "birth_agent_ipc_write",
  "birth_brain_write",
  "birth_lifecycle_write",
  "wallet_send",
  "ord_inscribe",
  "ord_send",
  "graph_bond",
  "graph_post",
  "aichat_write",
]);

function readLocalJson(relPath, baseDir = __dirname) {
  const full = path.join(baseDir, relPath);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, "utf8"));
}

/**
 * Build a birth-image Merkle tree strictly via the Qwencoin circuit bridge
 * (`leaf = SHA256(birth_id:wallet)` <= 120 B; `node = SHA256(left || right)` = 64 B).
 */
export function buildBirthTreeWithBridge(agents, bridge) {
  const leaves = (agents || [])
    .map((a) => {
      const st = a.status || a;
      const wallet = st?.solana?.public_key || (typeof st?.solana === "string" ? st.solana : null);
      const birthId = st?.birth_id || a.birth_id || null;
      return birthId && wallet ? { birth_id: String(birthId), wallet: String(wallet), gen: Number(a.gen || st?.generation || 1) } : null;
    })
    .filter(Boolean)
    .sort((x, y) => (x.birth_id < y.birth_id ? -1 : x.birth_id > y.birth_id ? 1 : 0));

  const leafHashes = leaves.map((l) => bridge.birthLeafHex(l.birth_id, l.wallet).leaf_hex);
  const rows = [leafHashes.slice()];
  let cur = leafHashes.slice();
  while (cur.length > 1) {
    const next = [];
    for (let i = 0; i < cur.length; i += 2) {
      const leftHex = cur[i];
      const rightHex = cur[i + 1] || cur[i];
      const step = bridge.circuits
        ? bridge.circuits.birthMerkleStepHex(leftHex, rightHex)
        : bridge.sha256Hex(Buffer.from(leftHex + rightHex, "hex")).digest;
      next.push(step);
    }
    rows.push(next);
    cur = next;
  }
  const root = cur[0] || "00".repeat(32);
  const proofs = {};
  for (let idx = 0; idx < leaves.length; idx++) {
    const proof = [];
    let i = idx;
    for (let level = 0; level < rows.length - 1; level++) {
      const row = rows[level];
      const sib = i % 2 === 0 ? (i + 1 < row.length ? row[i + 1] : row[i]) : row[i - 1];
      proof.push({ hash: sib, left: i % 2 === 1 });
      i = Math.floor(i / 2);
    }
    proofs[leaves[idx].wallet] = proof;
  }
  return {
    root,
    leaf_count: leaves.length,
    leaves,
    proofs,
    in_weights: bridge.in_weights,
    mode: bridge.mode,
  };
}

/**
 * Verify a live `birth-image-runtime` Merkle snapshot (`live/merkle.json`) and optional
 * sample proof verification strictly via the circuit bridge + pure Node.js Ed25519.
 */
export async function verifyFleetMerkleSnapshot({ baseDir = __dirname, shardPath = null, sampleSize = 8 } = {}) {
  const merkle = readLocalJson("live/merkle.json", baseDir);
  const index = readLocalJson("live/index.json", baseDir);
  const bridge = await createCircuitBridge({ shardPath });
  try {
    const founderSigValid = merkle
      ? verifyFounderRootSignature(merkle.root, merkle.sig, merkle.founder)
      : false;

    const sampleAgents = (index?.agents || []).slice(0, Math.max(1, sampleSize));
    const built = buildBirthTreeWithBridge(sampleAgents, bridge);
    let proofsChecked = 0;
    let proofsPassed = 0;
    for (const l of built.leaves) {
      const leafHex = bridge.birthLeafHex(l.birth_id, l.wallet).leaf_hex;
      const res = bridge.verifyBirthMerkleProof(leafHex, built.proofs[l.wallet], built.root);
      proofsChecked++;
      if (res.valid) proofsPassed++;
    }

    return {
      ok: founderSigValid && proofsChecked > 0 && proofsPassed === proofsChecked,
      live_merkle_root: merkle?.root || null,
      live_merkle_leaves: merkle?.leaves ?? null,
      founder_pubkey: merkle?.founder || null,
      founder_ed25519_valid: founderSigValid,
      sample_tree_leaves: built.leaf_count,
      sample_tree_root: built.root,
      sample_proofs_checked: proofsChecked,
      sample_proofs_passed: proofsPassed,
      in_weights: bridge.in_weights,
      mode: bridge.mode,
    };
  } finally {
    bridge.close();
  }
}

/**
 * Build the Pay4VerifiableWork-compatible fleet manifest for `birth-image-runtime`.
 */
export function buildPay4VerifiableWorkFleetManifest(baseDir = __dirname, opts = {}) {
  const merkle = readLocalJson("live/merkle.json", baseDir);
  const index = readLocalJson("live/index.json", baseDir);
  const manifest = loadRuntimeMidThoughtManifest(baseDir);
  const shardPath = discoverCircuitsShard(opts.shardPath || null);
  const agents = index?.agents || [];
  const freshCount = agents.filter((a) => !a.stale).length;

  return {
    schema: "qwencoin.pay4verifiablework.fleet-manifest.v1",
    repo: "staccDOTsol/birth-image-runtime",
    dashboard_url: "https://staccdotsol.github.io/birth-image-runtime/",
    midthought_manifest_url: "https://staccdotsol.github.io/birth-image-runtime/qwencoin-midthought.json",
    midthought_default: qwencoinMidThoughtEnabled(),
    circuits_attestation: {
      shard_filename: EXPECTED_CIRCUITS_SHARD_NAME,
      expected_sha256: EXPECTED_CIRCUITS_SHARD_SHA256,
      expected_tensor_count: EXPECTED_CIRCUITS_TENSOR_COUNT,
      local_shard_mounted: Boolean(shardPath),
      execution_mode: shardPath ? "weight_resident_safetensors" : "fallback_node_crypto",
    },
    fleet_snapshot: {
      total_agents: agents.length,
      fresh_agents: freshCount,
      merkle_root: merkle?.root || null,
      merkle_leaves: merkle?.leaves ?? null,
      founder_ed25519_valid: merkle ? verifyFounderRootSignature(merkle.root, merkle.sig, merkle.founder) : false,
    },
    payment_rails: ["x402-qwc", "x402-qwork", "zkapi"],
    supported_dialects: ["ergo", "qwen_hermes", "inkling", "deepseek", "glm", "gpt_oss", "openai"],
    catalog_summary: {
      aichat_fyi_actions: manifest?.aichat_fyi?.total_actions ?? 145,
      birth_image_actions: manifest?.birth_image?.total_actions ?? 116,
      combined_baked_tools: manifest?.birth_image?.combined_qwencoin_universe_tool_count ?? 60,
      write_gate: "default_deny",
    },
    verification_scope:
      "Experimental research infrastructure. Cryptographic verification checks deterministic weight-circuit math, Merkle inclusion, PCR chains, and signatures — not remote hardware attestation of unconstrained prose, and makes no financial or return claims.",
  };
}

/**
 * Parse Ergo `<ctrl3>{...}<ctrl4>` and Qwen/Inkling `<tool_call>` (JSON & XML) mid-thought calls.
 */
export function parseMidThoughtCalls(rawText) {
  const text = String(rawText || "");
  const calls = [];
  let idx = 0;

  for (const m of text.matchAll(/<ctrl3>\s*(\{[\s\S]*?\})\s*<ctrl4>/g)) {
    try {
      const obj = JSON.parse(m[1]);
      if (obj && typeof obj.name === "string") {
        calls.push({ id: `ergo-${++idx}`, dialect: "ergo", name: obj.name, arguments: obj.arguments ?? obj.args ?? {} });
      }
    } catch {
      // ignore malformed
    }
  }
  for (const m of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    const body = m[1].trim();
    if (body.startsWith("{")) {
      try {
        const obj = JSON.parse(body);
        if (obj && typeof obj.name === "string") {
          calls.push({ id: `qwen-${++idx}`, dialect: "qwen_json", name: obj.name, arguments: obj.arguments ?? obj.args ?? {} });
        }
      } catch {
        // ignore malformed
      }
      continue;
    }
    const fm = body.match(/<function=([A-Za-z0-9_.-]+)>([\s\S]*?)<\/function>/);
    if (fm) {
      const argsObj = {};
      for (const pm of fm[2].matchAll(/<parameter=([A-Za-z0-9_.-]+)>\s*([\s\S]*?)\s*<\/parameter>/g)) {
        const rawVal = pm[2].trim();
        try {
          argsObj[pm[1]] = JSON.parse(rawVal);
        } catch {
          argsObj[pm[1]] = rawVal;
        }
      }
      calls.push({ id: `qwen-xml-${++idx}`, dialect: "qwen_xml", name: fm[1], arguments: argsObj });
    }
  }
  for (const m of text.matchAll(/<\|content_invoke_tool_json\|>\s*(\{[\s\S]*?\})\s*(?:<\|end_message\|>|$)/g)) {
    try {
      const obj = JSON.parse(m[1]);
      if (obj && typeof obj.name === "string") {
        calls.push({ id: `inkling-${++idx}`, dialect: "inkling", name: obj.name, arguments: obj.arguments ?? obj.args ?? {} });
      }
    } catch {
      // ignore malformed
    }
  }
  return calls;
}

/**
 * Dispatch a read-only or write-gated mid-thought tool call against `birth-image-runtime`.
 */
export async function midThoughtDispatch(toolName, args = {}, opts = {}) {
  const tool = String(toolName || "").trim();
  const a = args && typeof args === "object" ? args : {};
  const baseDir = opts.baseDir || __dirname;

  if (WRITE_TOOLS.has(tool) || tool.endsWith("_write")) {
    if (a.write_approved !== true) {
      return {
        ok: false,
        blocked: true,
        reason: "write_gate_default_deny",
        tool,
        message: "Write tools are default-denied mid-thought; explicit approval (write_approved=true) is required.",
      };
    }
    return { ok: true, dry_run: true, write_approved: true, tool, args: a };
  }

  const bridge = opts.bridge || (await createCircuitBridge({ shardPath: opts.shardPath, ablate: opts.ablate || "" }));
  const shouldClose = !opts.bridge;
  try {
    switch (tool) {
      case "sha256":
      case "qwencoin_sha256": {
        const buf = a.hex !== undefined ? Buffer.from(String(a.hex).replace(/^0x/i, ""), "hex") : Buffer.from(String(a.utf8 ?? ""), "utf8");
        return { ok: true, tool, ...(a.double ? bridge.doubleSha256Hex(buf) : bridge.sha256Hex(buf)) };
      }
      case "qwork_eval":
      case "verify_pow":
      case "qwencoin_qwork_eval": {
        return { ok: true, tool, ...bridge.verifyPowHeader80(String(a.header80_hex || ""), String(a.bits_hex || "")) };
      }
      case "birth_pcr_extend": {
        const action = String(a.action || "extend").toLowerCase();
        if (action === "verify_chain" && Array.isArray(a.measurements_hex)) {
          let cur = String(a.pcr_old_hex || "00".repeat(32));
          const steps = [];
          for (const m of a.measurements_hex) {
            const r = bridge.pcrExtend(cur, String(m));
            steps.push(r);
            cur = r.pcr_new;
          }
          const matched = a.expected_pcr_hex ? cur === String(a.expected_pcr_hex).toLowerCase() : true;
          return { ok: matched, action, final_pcr: cur, steps_count: steps.length, in_weights: bridge.in_weights, mode: bridge.mode };
        }
        const pcrOld = String(a.pcr_old_hex || "00".repeat(32));
        return { ok: true, action: "extend", ...bridge.pcrExtend(pcrOld, String(a.measurement_hex || "")) };
      }
      case "birth_verify_attestation": {
        const action = String(a.action || "leaf_hash").toLowerCase();
        const params = typeof a.params_json === "string" ? JSON.parse(a.params_json) : a.params_json || a;
        if (action === "leaf_hash") {
          return { ok: true, action, ...bridge.birthLeafHex(String(params.birth_id || ""), String(params.wallet || "")) };
        }
        if (action === "merkle_verify") {
          const leafHex = params.leaf_hex || bridge.birthLeafHex(String(params.birth_id || ""), String(params.wallet || "")).leaf_hex;
          return { ok: true, action, leaf_hex: leafHex, ...bridge.verifyBirthMerkleProof(leafHex, params.proof || [], String(params.root_hex || "")) };
        }
        if (action === "tdx_report_data") {
          const payload = `${params.wallet || ""}:${params.image_digest || ""}:${params.nonce || ""}`;
          return { ok: true, action, ...bridge.sha256Hex(payload) };
        }
        if (action === "verify_manifest") {
          const canonStr = typeof params.manifest === "string" ? params.manifest : JSON.stringify(params.manifest || {});
          const h = bridge.sha256Hex(canonStr);
          const match = params.expected_sha256 ? h.digest === String(params.expected_sha256).toLowerCase() : true;
          return { ok: match, action, ...h };
        }
        return { ok: false, error: `unsupported birth_verify_attestation action '${action}'` };
      }
      case "birth_runtime_read": {
        const key = String(a.action || a.resource || "merkle").toLowerCase();
        const rel = RUNTIME_RESOURCE_FILES[key];
        if (!rel) return { ok: false, error: `unknown runtime resource '${key}'` };
        const data = readLocalJson(rel, baseDir);
        if (data === null) return { ok: false, error: `file not found: ${rel}` };
        const summary =
          key === "index" || key === "runtime_live_index"
            ? { at: data.at, count: data.count ?? (data.agents || []).length, fresh: data.fresh, sample_birth_ids: (data.agents || []).slice(0, 5).map((x) => x.birth_id) }
            : data;
        return {
          ok: true,
          untrusted_data_boundary: "UNTRUSTED_DATA",
          resource: rel,
          data: summary,
        };
      }
      case "pay4vwork_manifest": {
        return { ok: true, manifest: buildPay4VerifiableWorkFleetManifest(baseDir, opts) };
      }
      default:
        return { ok: false, error: `unknown runtime mid-thought tool '${tool}'` };
    }
  } finally {
    if (shouldClose) bridge.close();
  }
}

// CLI entry point
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const [, , cmd = "status", ...rest] = process.argv;
  if (cmd === "status") {
    console.log(JSON.stringify(buildPay4VerifiableWorkFleetManifest(__dirname), null, 2));
  } else if (cmd === "verify-tree") {
    const res = await verifyFleetMerkleSnapshot({ baseDir: __dirname });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  } else if (cmd === "pcr-extend") {
    const pcrOld = rest[0] || "00".repeat(32);
    const meas = rest[1] || "b41fea1a2a72e4286b95b10d4f7be3265caaa3a4ce197b4145c0b4a56a35c785";
    const res = await midThoughtDispatch("birth_pcr_extend", { action: "extend", pcr_old_hex: pcrOld, measurement_hex: meas });
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === "midthought-demo") {
    const sampleTrace =
      '<ctrl1>Verifying fleet Merkle root and PCR step mid-thought.<ctrl3>{"name":"birth_runtime_read","arguments":{"action":"runtime_merkle"}}<ctrl4>' +
      '<ctrl3>{"name":"birth_pcr_extend","arguments":{"action":"extend","pcr_old_hex":"' + "00".repeat(32) + '","measurement_hex":"b41fea1a2a72e4286b95b10d4f7be3265caaa3a4ce197b4145c0b4a56a35c785"}}<ctrl4><ctrl2>';
    const calls = parseMidThoughtCalls(sampleTrace);
    const results = [];
    for (const c of calls) {
      results.push({ ...c, result: await midThoughtDispatch(c.name, c.arguments, { baseDir: __dirname }) });
    }
    console.log(JSON.stringify({ calls: results.length, results }, null, 2));
  } else {
    console.error("usage: node qwencoin-midthought.mjs [status|verify-tree|pcr-extend|midthought-demo]");
    process.exit(2);
  }
}
