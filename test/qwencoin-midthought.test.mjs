// test/qwencoin-midthought.test.mjs — Zero-dependency native test suite for
// `staccDOTsol/birth-image-runtime` (weight-resident circuits, live Merkle & founder Ed25519
// verification, Qwencoin Universe mid-thought default, and Pay4VerifiableWork manifest).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  EXPECTED_CIRCUITS_SHARD_SHA256,
  QwencoinWeightCircuits,
  createCircuitBridge,
  discoverCircuitsShard,
} from "../qwencoin-circuits.mjs";
import {
  buildBirthTreeWithBridge,
  buildPay4VerifiableWorkFleetManifest,
  loadRuntimeMidThoughtManifest,
  midThoughtDispatch,
  parseMidThoughtCalls,
  qwencoinMidThoughtEnabled,
  verifyFleetMerkleSnapshot,
  verifyFounderRootSignature,
} from "../qwencoin-midthought.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const GENESIS_HDR80_HEX = Buffer.from([
  1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  168, 128, 224, 112, 190, 31, 67, 161, 171, 219, 0, 54, 219, 41, 228, 197, 141, 227, 232, 100,
  108, 151, 137, 10, 184, 130, 25, 156, 249, 155, 220, 35, 96, 73, 245, 106, 255, 255, 0, 32, 6, 0, 0, 0,
]).toString("hex");

test("all repository .mjs scripts pass node --check", () => {
  const mjsFiles = fs.readdirSync(REPO_ROOT).filter((f) => f.endsWith(".mjs"));
  assert.ok(mjsFiles.length >= 25, `expected >= 25 .mjs files, got ${mjsFiles.length}`);
  for (const f of mjsFiles) {
    execFileSync(process.execPath, ["--check", path.join(REPO_ROOT, f)], { stdio: "pipe" });
  }
});

test("static qwencoin-midthought.json manifest & Pay4VerifiableWork fleet manifest", () => {
  assert.equal(qwencoinMidThoughtEnabled({}), true);
  assert.equal(qwencoinMidThoughtEnabled({ QWENCOIN_MIDTHOUGHT: "0" }), false);

  const manifest = loadRuntimeMidThoughtManifest(REPO_ROOT);
  assert.ok(manifest, "qwencoin-midthought.json must load cleanly");
  assert.equal(manifest.circuits_shard.sha256, EXPECTED_CIRCUITS_SHARD_SHA256);
  assert.equal(manifest.aichat_fyi.total_actions, 145);
  assert.equal(manifest.birth_image.total_actions, 116);
  assert.equal(manifest.birth_image.combined_qwencoin_universe_tool_count, 60);
  assert.equal(manifest.birth_image_baked_tools.length, 10);

  const fleet = buildPay4VerifiableWorkFleetManifest(REPO_ROOT);
  assert.equal(fleet.schema, "qwencoin.pay4verifiablework.fleet-manifest.v1");
  assert.deepEqual(fleet.payment_rails, ["x402-qwc", "x402-qwork", "zkapi"]);
  assert.ok(fleet.fleet_snapshot.total_agents > 0);
  assert.equal(fleet.fleet_snapshot.founder_ed25519_valid, true);
});

test("live/merkle.json founder Ed25519 signature & live fleet Merkle verification", async () => {
  const merkle = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "live/merkle.json"), "utf8"));
  assert.equal(verifyFounderRootSignature(merkle.root, merkle.sig, merkle.founder), true);
  assert.equal(verifyFounderRootSignature("00".repeat(32), merkle.sig, merkle.founder), false);

  const snap = await verifyFleetMerkleSnapshot({ baseDir: REPO_ROOT, sampleSize: 6 });
  assert.equal(snap.ok, true);
  assert.equal(snap.founder_ed25519_valid, true);
  assert.equal(snap.sample_proofs_checked, snap.sample_proofs_passed);
  assert.ok(snap.sample_proofs_checked >= 1);
});

test("Ergo, Qwen JSON/XML, and native Inkling mid-thought parsing + dispatch + write lock", async () => {
  const trace = [
    '<ctrl1>Checking fleet merkle.<ctrl3>{"name":"birth_runtime_read","arguments":{"action":"runtime_merkle"}}<ctrl4>',
    '<think><tool_call>{"name":"birth_pcr_extend","arguments":{"action":"extend","measurement_hex":"' +
      "22".repeat(32) +
      '"}}</tool_call>',
    '<tool_call><function=birth_runtime_write><parameter=action>anchor_root</parameter></function></tool_call></think>',
    '<|content_invoke_tool_json|>{"name":"pay4vwork_manifest","args":{}}<|end_message|>',
  ].join("\n");

  const calls = parseMidThoughtCalls(trace);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].dialect, "ergo");
  assert.equal(calls[1].dialect, "qwen_json");
  assert.equal(calls[2].dialect, "qwen_xml");
  assert.equal(calls[3].dialect, "inkling");

  const r0 = await midThoughtDispatch(calls[0].name, calls[0].arguments, { baseDir: REPO_ROOT });
  assert.equal(r0.ok, true);
  assert.equal(r0.untrusted_data_boundary, "UNTRUSTED_DATA");
  assert.equal(typeof r0.data.root, "string");

  const r2Denied = await midThoughtDispatch(calls[2].name, calls[2].arguments, { baseDir: REPO_ROOT });
  assert.equal(r2Denied.ok, false);
  assert.equal(r2Denied.blocked, true);
  assert.equal(r2Denied.reason, "write_gate_default_deny");

  const r2Approved = await midThoughtDispatch(
    calls[2].name,
    { ...calls[2].arguments, write_approved: true },
    { baseDir: REPO_ROOT }
  );
  assert.equal(r2Approved.ok, true);
  assert.equal(r2Approved.dry_run, true);
});

test("CLI status, verify-tree, and midthought-demo exit cleanly", () => {
  for (const cmd of ["status", "verify-tree", "midthought-demo"]) {
    const out = execFileSync(process.execPath, [path.join(REPO_ROOT, "qwencoin-midthought.mjs"), cmd], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const parsed = JSON.parse(out);
    assert.ok(parsed && typeof parsed === "object");
  }
});

test("weight-resident circuits (SHA-256, PCR-extend, Merkle, QWork/1 Genesis, ablation)", async (t) => {
  const shard = discoverCircuitsShard();
  if (!shard) {
    t.skip("QWENCOIN_CIRCUITS_SHARD not mounted in this environment");
    return;
  }
  const bridge = await createCircuitBridge({ shardPath: shard, strictWeights: true });
  try {
    assert.equal(bridge.in_weights, true);
    assert.equal(bridge.mode, "weight_resident_safetensors");

    const pcr0 = "00".repeat(32);
    const meas = "b41fea1a2a72e4286b95b10d4f7be3265caaa3a4ce197b4145c0b4a56a35c785";
    const pcr = bridge.pcrExtend(pcr0, meas);
    assert.equal(pcr.in_weights, true);
    assert.equal(pcr.pcr_new, crypto.createHash("sha256").update(Buffer.from(pcr0 + meas, "hex")).digest("hex"));

    const abl = new QwencoinWeightCircuits(shard, { ablate: "round" });
    try {
      assert.notEqual(abl.pcrExtend(pcr0, meas).pcr_new, pcr.pcr_new);
    } finally {
      abl.close();
    }

    const pow = bridge.verifyPowHeader80(GENESIS_HDR80_HEX);
    assert.equal(pow.valid, true);
    assert.equal(pow.in_weights, true);
    assert.equal(pow.powhash_display, "0083bfd7a2ae5796c139f180b33630684eb71751e4b2b3153ffe288da7739d1d");

    const tree = buildBirthTreeWithBridge(
      [
        { birth_id: "b2fb0227-e809-49dc-9023-5b71a6aa9b50", solana: "J8NZmCZA7g8JAnfjmF5YaUSz6wnMiNVGcBYsjDUmgx8z" },
        { birth_id: "04cc848e-baac-4d4c-a3b9-278b8a185802", solana: "AcHSTxazhNz6zvvFSswSfAaJ9Jhuih8YXB1ozTqUMABM" },
        { birth_id: "0781cc43-db9f-4dfc-a584-6b2e2791f902", solana: "So11111111111111111111111111111111111111112" },
      ],
      bridge
    );
    assert.equal(tree.in_weights, true);
    assert.equal(tree.leaf_count, 3);
    for (const l of tree.leaves) {
      const leaf = bridge.birthLeafHex(l.birth_id, l.wallet).leaf_hex;
      const v = bridge.verifyBirthMerkleProof(leaf, tree.proofs[l.wallet], tree.root);
      assert.equal(v.valid, true);
      assert.equal(v.in_weights, true);
    }
  } finally {
    bridge.close();
  }
});

test("strict OPSEC hygiene across all added/modified files (zero secrets, zero local paths)", () => {
  const checkedFiles = [
    "qwencoin-circuits.mjs",
    "qwencoin-midthought.mjs",
    "qwencoin-midthought.json",
    "test/qwencoin-midthought.test.mjs",
  ];
  const forbidden = [
    /\bhf_[A-Za-z0-9]{20,}\b/,
    /\b(?:gho|ghp|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
    /[A-Za-z]:\\Users\\[^\\\s"']+/,
    /[A-Za-z]:\/Users\/[^/\s"']+/,
    /\/mnt\/[a-z]\/Users\/[^/\s"']+/,
  ];
  for (const rel of checkedFiles) {
    const txt = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    for (const pat of forbidden) {
      assert.equal(pat.test(txt), false, `hygiene pattern ${pat} matched in ${rel}`);
    }
  }
  const cfgRaw = fs.readFileSync(path.join(REPO_ROOT, "qwencoin-midthought.json"), "utf8");
  assert.equal(cfgRaw.includes("\\u"), false, "minja-safe config must contain zero \\uXXXX escapes");
});
