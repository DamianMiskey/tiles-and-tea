/** Encrypts with our WebCrypto code and decrypts with Node's own crypto, written from the RFCs. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { b64url, encrypt, fromB64url, validSubscription, vapidHeader } from "../src/push.ts";

function browser() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, sub: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } } };
}

function decrypt(body: Uint8Array, ecdh: ReturnType<typeof createECDH>, auth: Buffer) {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16), rs = buf.readUInt32BE(16), idlen = buf[20];
  const serverKey = buf.subarray(21, 21 + idlen), sealed = buf.subarray(21 + idlen);
  assert.equal(rs, 4096);
  const shared = ecdh.computeSecret(serverKey);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), serverKey]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2);
  return plain.subarray(0, -1).toString();
}

test("a push message decrypts on the browser's side", async () => {
  const { ecdh, auth, sub } = browser();
  const message = JSON.stringify({ title: "Your turn", body: "Sam played FAVOURITE for 86 ✦" });
  assert.equal(decrypt(await encrypt(sub, message), ecdh, auth), message);
});

test("the VAPID signature verifies with the public key", async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const header = await vapidHeader("https://web.push.apple.com/abc", { publicKey: b64url(raw), privateJwk: JSON.stringify(jwk), subject: "https://words.djmiskey.com" });
  const [, token, k] = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
  assert.equal(k, b64url(raw));
  const [h, c, s] = token.split(".");
  const claims = JSON.parse(Buffer.from(fromB64url(c)).toString());
  assert.equal(claims.aud, "https://web.push.apple.com");
  assert.ok(claims.exp > Date.now() / 1000);
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x!, y: jwk.y! }, format: "jwk" });
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, fromB64url(s)));
});

test("only real push services are accepted", () => {
  const { sub } = browser();
  assert.ok(validSubscription(sub));
  assert.ok(validSubscription({ ...sub, endpoint: "https://web.push.apple.com/QOE" }));
  assert.ok(!validSubscription({ ...sub, endpoint: "https://evil.example.com/push" }));
  assert.ok(!validSubscription({ ...sub, endpoint: "http://fcm.googleapis.com/x" }));
  assert.ok(!validSubscription({ ...sub, keys: { p256dh: "short", auth: sub.keys.auth } }));
  assert.ok(!validSubscription(null));
});
