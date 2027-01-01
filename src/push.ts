/**
 * Web Push, by hand with WebCrypto: the message is encrypted for the browser (RFC 8291,
 * aes128gcm) and the request is signed with our VAPID key (RFC 8292), so any browser's push
 * service will deliver it.
 */
export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
export type Vapid = { publicKey: string; privateJwk: string; subject: string };

/** Only real push services, so a subscription can't point this Worker at any other site. */
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

const text = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;
export const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromB64url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const join = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, at), (at += p.length);
  return out;
};

export function validSubscription(sub: unknown): sub is Subscription {
  const s = sub as Subscription;
  try {
    const url = new URL(s.endpoint);
    return url.protocol === "https:" && PUSH_HOSTS.test(url.hostname) && s.endpoint.length < 1024 &&
      fromB64url(s.keys.p256dh).length === 65 && fromB64url(s.keys.auth).length === 16;
  } catch {
    return false;
  }
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** The encrypted body for one subscription. salt and local are only passed in by tests. */
export async function encrypt(sub: Subscription, payload: string, salt: Bytes = crypto.getRandomValues(new Uint8Array(16)), local?: CryptoKeyPair) {
  const theirs = fromB64url(sub.keys.p256dh), auth = fromB64url(sub.keys.auth);
  const mine = local ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const minePublic = new Uint8Array((await crypto.subtle.exportKey("raw", mine.publicKey)) as ArrayBuffer);
  const theirKey = await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = { name: "ECDH", public: theirKey } as unknown as Parameters<typeof crypto.subtle.deriveBits>[0];
  const shared = new Uint8Array(await crypto.subtle.deriveBits(ecdh, mine.privateKey, 256));

  const ikm = await hkdf(auth, shared, join(text.encode("WebPush: info\0"), theirs, minePublic), 32);
  const cek = await hkdf(salt, ikm, text.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, text.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record: the message, then the 0x02 that marks the last record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(text.encode(payload), new Uint8Array([2]))));

  const header = new Uint8Array(16 + 4 + 1 + minePublic.length);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = minePublic.length;
  header.set(minePublic, 21);
  return join(header, sealed);
}

export async function vapidHeader(endpoint: string, vapid: Vapid) {
  const part = (o: object) => b64url(text.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: vapid.subject })}`;
  const { d, x, y } = JSON.parse(vapid.privateJwk);
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d, x, y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, text.encode(unsigned));
  return `vapid t=${unsigned}.${b64url(signature)}, k=${vapid.publicKey}`;
}

/** Sends one message. Returns the push service's status: 404 or 410 means the subscription is gone. */
export async function send(sub: Subscription, message: object, vapid: Vapid) {
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapidHeader(sub.endpoint, vapid),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(3 * 24 * 3600),
      urgency: "normal",
    },
    body: await encrypt(sub, JSON.stringify(message)),
  });
  return res.status;
}
