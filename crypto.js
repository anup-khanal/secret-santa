const encoder = new TextEncoder();
const decoder = new TextDecoder();
const INFO = encoder.encode("secret-santa-envelope-v1");

export function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function bytesToBase64Url(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(value) {
  const cleaned = String(value).replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
  const padded = cleaned + "=".repeat((4 - (cleaned.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

export async function fingerprint(rawPublicKey) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", rawPublicKey));
  return digest.slice(0, 8);
}

async function importAesKey(raw, usages) {
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, usages);
}

async function encryptJson(aesRaw, payload) {
  const key = await importAesKey(aesRaw, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(JSON.stringify(payload))),
  );
  return { iv, ciphertext };
}

async function decryptJson(aesRaw, iv, ciphertext) {
  const key = await importAesKey(aesRaw, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return JSON.parse(decoder.decode(plain));
}

async function deriveAesKey(sharedSecret, salt) {
  const baseKey = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info: INFO },
    baseKey,
    256,
  );
  return new Uint8Array(bits);
}

async function importPublicKey(rawPublicKey) {
  return crypto.subtle.importKey("raw", rawPublicKey, { name: "ECDH", namedCurve: "P-256" }, true, []);
}

async function importPrivateKey(jwk) {
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}

async function sharedSecret(privateKey, publicKey) {
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256));
}

export function rawPublicFromJwk(jwk) {
  const x = base64UrlToBytes(jwk.x);
  const y = base64UrlToBytes(jwk.y);
  const raw = new Uint8Array(1 + x.length + y.length);
  raw[0] = 0x04;
  raw.set(x, 1);
  raw.set(y, 1 + x.length);
  return raw;
}

export async function generateIdentity(name) {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const keyId = await fingerprint(rawPub);
  return { name, rawPub, jwk, keyId };
}

export const MAX_HINT = 200;

export function cleanHint(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_HINT);
}

export function formatClaim({ name, rawPub, hint }) {
  const data = { n: name, p: bytesToBase64Url(rawPub) };
  const wish = cleanHint(hint);
  if (wish) data.w = wish;
  const body = bytesToBase64Url(encoder.encode(JSON.stringify(data)));
  return `SSCLAIM1.${body}`;
}

export function parseClaim(text) {
  const match = String(text).match(/SSCLAIM1\.[A-Za-z0-9_-]+/);
  if (!match) throw new Error("That isn't a claim code.");
  const json = JSON.parse(decoder.decode(base64UrlToBytes(match[0].slice("SSCLAIM1.".length))));
  if (!json || typeof json.n !== "string" || typeof json.p !== "string") {
    throw new Error("That claim code is incomplete.");
  }
  const rawPub = base64UrlToBytes(json.p);
  if (rawPub.length !== 65 || rawPub[0] !== 0x04) throw new Error("That claim code is incomplete.");
  return { name: json.n, rawPub, hint: cleanHint(json.w) };
}

export function formatRecovery(jwk) {
  return `SSKEY1.${bytesToBase64Url(encoder.encode(JSON.stringify(jwk)))}`;
}

export function parseRecovery(text) {
  const match = String(text).match(/SSKEY1\.[A-Za-z0-9_-]+/);
  if (!match) throw new Error("That isn't a recovery code.");
  const jwk = JSON.parse(decoder.decode(base64UrlToBytes(match[0].slice("SSKEY1.".length))));
  if (!jwk || jwk.kty !== "EC" || !jwk.d || !jwk.x || !jwk.y) {
    throw new Error("That recovery code is incomplete.");
  }
  return jwk;
}

export function encodeInvite(data) {
  return bytesToBase64Url(encoder.encode(JSON.stringify(data)));
}

export function decodeInvite(token) {
  const data = JSON.parse(decoder.decode(base64UrlToBytes(token)));
  if (!data || !Array.isArray(data.names) || data.names.length < 2 || data.names.length > 100) {
    throw new Error("bad invite");
  }
  return {
    event: String(data.event || "Secret Santa").slice(0, 60),
    names: data.names.map((name) => String(name).slice(0, 40)),
    avoid: Array.isArray(data.avoid) ? data.avoid : [],
    budget: String(data.budget || "").slice(0, 30),
    date: /^\d{4}-\d{2}-\d{2}$/.test(data.date || "") ? data.date : "",
  };
}

export async function sealQuick(payload) {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const { iv, ciphertext } = await encryptJson(key, payload);
  return bytesToBase64Url(concatBytes(new Uint8Array([1]), iv, key, ciphertext));
}

export async function openQuick(token) {
  const packed = base64UrlToBytes(token);
  if (packed[0] !== 1 || packed.length < 1 + 12 + 32 + 16) throw new Error("torn");
  const iv = packed.slice(1, 13);
  const key = packed.slice(13, 45);
  const ciphertext = packed.slice(45);
  return decryptJson(key, iv, ciphertext);
}

export async function sealLockbox({ rawPub, keyId, payload }) {
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const ephemeralRaw = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const recipient = await importPublicKey(rawPub);
  const secret = await sharedSecret(ephemeral.privateKey, recipient);
  const aes = await deriveAesKey(secret, ephemeralRaw);
  const { iv, ciphertext } = await encryptJson(aes, payload);
  return bytesToBase64Url(concatBytes(new Uint8Array([2]), keyId, ephemeralRaw, iv, ciphertext));
}

export async function openLockbox(token, privateJwk) {
  const packed = base64UrlToBytes(token);
  if (packed[0] !== 2 || packed.length < 1 + 8 + 65 + 12 + 16) throw new Error("torn");
  const keyId = packed.slice(1, 9);
  const ephemeralRaw = packed.slice(9, 74);
  const iv = packed.slice(74, 86);
  const ciphertext = packed.slice(86);
  const ephemeralPublic = await importPublicKey(ephemeralRaw);
  const privateKey = await importPrivateKey(privateJwk);
  const secret = await sharedSecret(privateKey, ephemeralPublic);
  const aes = await deriveAesKey(secret, ephemeralRaw);
  return { keyId, payload: await decryptJson(aes, iv, ciphertext) };
}

export function envelopeVersion(token) {
  const packed = base64UrlToBytes(token);
  if (!packed.length) throw new Error("torn");
  return packed[0];
}
