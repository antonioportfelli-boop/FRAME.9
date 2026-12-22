import assert from "node:assert/strict";
import { generateKeyPairSync, createHash, randomBytes, X509Certificate } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
const frame = resolve(process.env.FTC_FRAME_CHECKOUT ?? "./frame");
const kratt = resolve(process.env.FTC_KRATT_CHECKOUT ?? "./kratt");
const fromKratt = (name) => import(pathToFileURL(join(kratt,"packages/kratt-core/src",name)));
const { receiveHello, verifyHello } = await fromKratt("sovereign-uip.mjs");
const { createTrustStore } = await fromKratt("sovereign-cia-trust.mjs");
const { PrimeStore } = await fromKratt("prime-store.mjs");
const pin = (dir) => execFileSync("git",["-C",dir,"rev-parse","HEAD"],{encoding:"utf8"}).trim();
const randomHex = () => randomBytes(32).toString("hex");
const hash = (value) => "sha256:" + createHash("sha256").update(value).digest("hex");
function fixture(t, certificateFingerprint = hash("fixture: no real certificate")) {
  const dir = mkdtempSync(join(tmpdir(),"frame-native-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const now = Date.now();
  const cfg = {
    repositoryId:"1408364881",sourceSha:pin(frame),tenant:"sandbox-a",keyId:"frame-test",
    destination:"kratt-prime", destinationSha:pin(kratt), certificateFingerprint,
    manifestDigest:hash("fixture: approval manifest"),trustRevision:2,minimumTrustRevision:2,
    notBefore:now-1000,notAfter:now+300000,revoked:false,
  };
  const configPath = join(dir,"config"), keyPath = join(dir,"key");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(keyPath,privateKey.export({format:"pem",type:"pkcs8"}),{mode:0o600});
  const request = {challenge:randomHex(),expiresAt:now+55000};
  function run(config=cfg,input=request) {
    writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
    return spawnSync(process.execPath,[join(frame,"tools/nx-bridge/runtime/frame-native-stdio.mjs"),configPath,keyPath],
      {input:JSON.stringify(input),encoding:"utf8",env:{},timeout:5000,maxBuffer:16384});
  }
  function response() {
    const child = run();
    assert.equal(child.status,0,child.stderr);
    return JSON.parse(child.stdout);
  }
  const descriptorPin = { repositoryId:cfg.repositoryId,provider:"github",component:"frame-9",
    sourceSha:cfg.sourceSha,tenant:cfg.tenant,trustRevision:cfg.trustRevision,manifestDigest:cfg.manifestDigest,
    certificateFingerprint:cfg.certificateFingerprint,challenge:request.challenge, keyId:cfg.keyId,
    audience:"kratt-prime",audienceSha:cfg.destinationSha,version:"frame-native-identity/v1",executionAdmission:"DENY" };
  function host(revoked=false) {
    const trust = createTrustStore({revision:2,keys:[{
      keyId:cfg.keyId, component:"frame-9",tenant:cfg.tenant,sourceSha:cfg.sourceSha,
      notBefore:cfg.notBefore,notAfter:cfg.notAfter,revoked,
      publicKeyPem: publicKey.export({format:"pem",type:"spki"}),
    }]},{minimumRevision:2});
    return {trust, now:Date.now(),minimumVersion:1,allowedCapabilities:["diagnostics.read","health.read"],
      expected:{source:"frame-9",destination:"kratt-prime",sourceSha:cfg.sourceSha,destinationSha:cfg.destinationSha,
        tenant:cfg.tenant,challenge:request.challenge}};
  }
  const statementValid = (r,h,extra={}) => {
    const b=r.descriptor.body;
    const expected={...descriptorPin,...extra,uipDigest:hash(r.uip)};
    return Object.entries(expected).every(([k,v])=>b[k]===v) &&
      h.trust.verify("frame-native-descriptor",r.descriptor,{component:"frame-9",tenant:h.expected.tenant,sourceSha:h.expected.sourceSha,now:h.now});
  };
  return {cfg,dir,request,run,response,host,statementValid};
}
test("Actual FRAME child produces CIA-signed descriptor and KRATT accepts one UIP proof, never execution",async(t)=>{
  const f=fixture(t), r=f.response(), h=f.host();
  assert.ok(f.statementValid(r,h));
  const path=join(f.dir,"journal.jsonl");
  const p=await receiveHello(r.uip,h,new PrimeStore({path}));
  assert.equal(p.reservation,"PROOF_RECORDED");
  assert.equal(p.admission,"DENY");
  const replay=await receiveHello(r.uip,h,new PrimeStore({path}));
  assert.equal(replay.reason,"UIP_REPLAY_OR_UNCERTAIN");
  assert.equal((await new PrimeStore({path}).readAll()).length,1);
});
test("Two verifier instances can persist at most one proof for the same challenge",async(t)=>{
  const f=fixture(t), r=f.response(), h=f.host(), path=join(f.dir,"journal.jsonl");
  const receipts=await Promise.all([1,2].map(()=>receiveHello(r.uip,h,new PrimeStore({path}))));
  assert.equal(receipts.filter(r=>r.reservation==="PROOF_RECORDED").length,1);
  assert.ok(receipts.every(r=>r.admission==="DENY"));
  assert.equal((await new PrimeStore({path}).readAll()).length,1);
});
test("Scope, signature, revocation, expiry and descriptor tampering deny attestation",t=>{
  const f=fixture(t), r=f.response(), h=f.host();
  for(const override of [{tenant:"other-tenant"},{sourceSha:"a".repeat(40)},{challenge:randomHex()}])
    assert.equal(verifyHello(r.uip,{...h,expected:{...h.expected,...override}}).verified,false);
  assert.equal(verifyHello(r.uip,f.host(true)).verified,false);
  assert.equal(verifyHello(r.uip,{...h,now:f.request.expiresAt}).verified,false);
  const invalid=JSON.parse(r.uip);
  invalid.body.signature=(invalid.body.signature[0]==="A"?"B":"A")+invalid.body.signature.slice(1);
  assert.equal(verifyHello(JSON.stringify(invalid),h).verified,false);
  assert.equal(f.statementValid(r,h,{repositoryId:"1"}),false);
  assert.equal(f.statementValid(r,h,{runtimeId:"different-instance"}),false);
  r.descriptor.body.runtimeId="different-instance";
  assert.equal(f.statementValid(r,h),false);
});
test("Host rejects wrong repository, revoked key status, trust rollback and invalid challenge",t=>{
  const f=fixture(t);
  for(const override of [{repositoryId:"1"},{revoked:true},{trustRevision:1}]) {
    const child=f.run({...f.cfg,...override});
    assert.equal(child.status,1);
    assert.equal(child.stdout,"");
    assert.equal(child.stderr,"FRAME_NATIVE_IDENTITY_DENIED\n");
  }
  assert.equal(f.run(f.cfg,{...f.request,expiresAt:Date.now()-1}).status,1);
  assert.equal(f.run(f.cfg,{...f.request,tenant:"other"}).status,1);
});
test("Fresh process has a unique runtime identity and separate challenge-bound descriptor",t=>{
  const f=fixture(t), a=f.response(), b=f.response();
  assert.notEqual(a.descriptor.body.runtimeId,b.descriptor.body.runtimeId);
  assert.equal(f.statementValid(a,f.host()),true);
  assert.equal(f.statementValid(b,f.host(),{runtimeId:a.descriptor.body.runtimeId}),false);
});

test("Existing P0.6 mTLS carries FRAME proof with host-pinned leaf and no dispatch", async (t) => {
  const { createDrcServer, drcCall } = await import(pathToFileURL(join(kratt,
    "packages/kratt-orchestrator/src/omega/sovereign-drc-transport.mjs")));
  const dir = mkdtempSync(join(tmpdir(), "frame-native-tls-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const openssl = (...args) => execFileSync("openssl", args,
    {cwd:dir, stdio:"ignore", timeout:5000});
  openssl("req","-x509","-newkey","ed25519","-nodes","-keyout","ca.key","-out","ca.pem","-subj","/CN=FTC ephemeral","-days","1");
  const read = name => readFileSync(join(dir,name),"utf8");
  function issue(name, serial) {
    openssl("req","-new","-newkey","ed25519","-nodes","-keyout",name+".key","-out",name+".csr","-subj","/CN="+name);
    openssl("x509","-req","-in",name+".csr","-CA","ca.pem","-CAkey","ca.key","-set_serial",String(serial),"-out",name+".pem","-days","1");
    return {key:read(name+".key"),cert:read(name+".pem"),ca:read("ca.pem")};
  }
  const client = issue("frame9",1), serverIdentity = issue("kratt",2), other = issue("unlisted",3);
  const clientPin = new X509Certificate(client.cert).fingerprint256;
  const certDigest = "sha256:" + clientPin.replaceAll(":","").toLowerCase();
  const f = fixture(t,certDigest);
  const r = f.response(), h = f.host(), path = join(f.dir,"journal.jsonl");
  // A single host mapping binds this authenticated role to exactly one leaf.
  const server = createDrcServer({identity:serverIdentity,peers:[{role:"frame-9",fingerprint:clientPin}],
    handle: async (body,role) => {
      if(role!=="frame-9" || !f.statementValid(body,h)) return {status:"DENIED"};
      const proof=await receiveHello(body.uip,h,new PrimeStore({path}));
      return {status:proof.verified?"PROOF_RECORDED":"DENIED",executionAdmission:proof.admission};
    }});
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const endpoint={port:server.address().port,fingerprint:new X509Certificate(serverIdentity.cert).fingerprint256};
  // The rejected leaf is valid under the same CA but not in the host registry.
  await assert.rejects(drcCall(other,endpoint,r),/DRC_HTTP_DENIED/);
  assert.deepEqual(await drcCall(client,endpoint,r),{executionAdmission:"DENY",status:"PROOF_RECORDED"});
  assert.deepEqual(await drcCall(client,endpoint,r),{executionAdmission:"DENY",status:"DENIED"});
  assert.equal((await new PrimeStore({path}).readAll()).length,1);
});
