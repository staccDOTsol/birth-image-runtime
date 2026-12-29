#!/usr/bin/env python3
# Offline verifier for birth-image-runtime tree.json (stdlib only, no network).
# Rules (from merkle.mjs@d2f0841e): leaf=sha256("<birth_id>:<wallet>"),
# node=sha256(L||R), odd node paired with itself, proof step left=True => sibling on left.
import hashlib, json, sys, datetime
H=lambda b: hashlib.sha256(b).digest()
def fold(leaf_hex, proof):
    cur=bytes.fromhex(leaf_hex)
    for s in proof:
        sib=bytes.fromhex(s["hash"])
        cur=H(sib+cur) if s["left"] else H(cur+sib)
    return cur.hex()
def rebuild(leaves_hex):
    cur=[bytes.fromhex(x) for x in leaves_hex]
    while len(cur)>1:
        cur=[H(cur[i]+(cur[i+1] if i+1<len(cur) else cur[i])) for i in range(0,len(cur),2)]
    return cur[0].hex() if cur else "00"*32
def main(path):
    d=json.load(open(path,"rb"))
    ts=datetime.datetime.now(datetime.timezone.utc).isoformat()
    root=d["root"]; L=d["leaves"]; P=d["proofs"]
    r={"ts":ts,"file":path,"file_sha256":hashlib.sha256(open(path,"rb").read()).hexdigest(),
       "root":root,"leaves":len(L),"proofs":len(P),
       "has_root_sig":"root_sig" in d,"has_signer":"signer" in d}
    leaf_ok=incl_ok=0; fails=[]
    for l in L:
        lh=H(f'{l["birth_id"]}:{l["wallet"]}'.encode()).hex()
        a=(lh==l["leaf"]); leaf_ok+=a
        pr=P.get(l["wallet"])
        b=pr is not None and fold(l["leaf"],pr)==root; incl_ok+=b
        if not(a and b): fails.append({"wallet":l["wallet"],"leaf_recompute":a,"inclusion":b})
    r["leaf_recompute_ok"]=f"{leaf_ok}/{len(L)}"
    r["inclusion_ok"]=f"{incl_ok}/{len(L)}"
    rb=rebuild([l["leaf"] for l in L]); r["root_rebuilt_from_leaf_order"]=rb; r["root_rebuild_match"]=(rb==root)
    wallets=[l["wallet"] for l in L]; ids=[l["birth_id"] for l in L]
    r["distinct_wallets"]=len(set(wallets)); r["distinct_birth_ids"]=len(set(ids))
    # negative controls: each must FAIL to verify
    neg={}
    w0=L[0]["wallet"]; p0=P[w0]
    flip=L[0]["leaf"][:-1]+("0" if L[0]["leaf"][-1]!="0" else "1")
    neg["tampered_leaf"]=fold(flip,p0)==root
    bad=[dict(s) for s in p0]; bad[0]["left"]=not bad[0]["left"]
    neg["flipped_direction"]=fold(L[0]["leaf"],bad)==root
    neg["wrong_proof_other_wallet"]=fold(L[0]["leaf"],P[L[1]["wallet"]])==root
    neg["truncated_proof"]=fold(L[0]["leaf"],p0[:-1])==root
    neg["fake_wallet_leaf"]=fold(H(f'{L[0]["birth_id"]}:11111111111111111111111111111111'.encode()).hex(),p0)==root
    r["negative_controls_accepted"]=neg
    r["negative_controls_rejected"]=f"{sum(not v for v in neg.values())}/{len(neg)}"
    r["failures"]=fails
    print(json.dumps(r,indent=1))
    return 0 if (incl_ok==len(L) and leaf_ok==len(L) and not any(neg.values())) else 1
if __name__=="__main__": sys.exit(main(sys.argv[1]))
