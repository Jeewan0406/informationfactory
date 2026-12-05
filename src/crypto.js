// Encryption for Jeewan Information Factory.
//
// Key design:
//   passphrase --Argon2id--> key-encryption key (KEK, AES-256-GCM)
//   KEK wraps a random 256-bit data key (DEK, AES-256-GCM)
//   DEK encrypts every note, index shard and setting before it is stored anywhere.
//
// Changing the passphrase only re-wraps the DEK, so notes never need re-encrypting.
// Every encrypted blob is bound to its purpose (its "aad" label), so a stored file
// cannot be swapped for another one without the decryption failing.

import { argon2id } from 'hash-wasm';

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = globalThis.crypto.subtle;

export const BLOB_PREFIX = 'JIF1.';

// Argon2id settings: 64 MiB of memory, 3 passes, 1 lane, 32-byte output.
export const DEFAULT_KDF = { alg: 'argon2id', memKiB: 65536, iterations: 3, parallelism: 1 };

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

// ---------- base64 helpers (chunked so large notes never overflow the stack) ----------
export function bytesToB64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}
export function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const toUrl = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromUrl = (u) => {
  let b = u.replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  return b;
};

// ---------- compression (shrinks text before encryption) ----------
async function streamBytes(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const gzip = (b) => streamBytes(b, new CompressionStream('gzip'));
const gunzip = (b) => streamBytes(b, new DecompressionStream('gzip'));

// ---------- key derivation ----------
export async function deriveKek(passphrase, saltBytes, kdf = DEFAULT_KDF) {
  if (kdf.alg !== 'argon2id') throw new Error('Unsupported key derivation: ' + kdf.alg);
  const raw = await argon2id({
    password: passphrase.normalize('NFKC'),
    salt: saltBytes,
    iterations: kdf.iterations,
    parallelism: kdf.parallelism,
    memorySize: kdf.memKiB,
    hashLength: 32,
    outputType: 'binary',
  });
  const kek = await subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['wrapKey', 'unwrapKey']);
  raw.fill(0);
  return kek;
}

// Creates a brand-new vault header plus the unlocked data key.
export async function createVault(passphrase) {
  const salt = randomBytes(16);
  const kdf = { ...DEFAULT_KDF };
  const kek = await deriveKek(passphrase, salt, kdf);
  const dek = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const iv = randomBytes(12);
  const wrapped = await subtle.wrapKey('raw', dek, kek, { name: 'AES-GCM', iv, additionalData: enc.encode('jif:dek:v1') });
  const header = {
    format: 'jif-vault',
    version: 1,
    created: new Date().toISOString(),
    cipher: 'AES-256-GCM',
    kdf: { ...kdf, salt: bytesToB64(salt) },
    wrapIv: bytesToB64(iv),
    wrappedKey: bytesToB64(new Uint8Array(wrapped)),
  };
  // Re-import as non-extractable for day-to-day use.
  const usable = await unlockVault(header, passphrase);
  return { header, dek: usable };
}

// Returns the data key, or throws 'WRONG_PASSPHRASE'.
export async function unlockVault(header, passphrase, extractable = false) {
  if (!header || header.format !== 'jif-vault') throw new Error('This is not a Jeewan Information Factory vault.');
  const k = header.kdf || {};
  if (!(k.memKiB >= 8192 && k.memKiB <= 1048576 && k.iterations >= 1 && k.iterations <= 20 && k.parallelism >= 1 && k.parallelism <= 8)) {
    throw new Error('This vault uses unsafe key settings and was not opened.');
  }
  const kek = await deriveKek(passphrase, b64ToBytes(header.kdf.salt), header.kdf);
  try {
    return await subtle.unwrapKey(
      'raw',
      b64ToBytes(header.wrappedKey),
      kek,
      { name: 'AES-GCM', iv: b64ToBytes(header.wrapIv), additionalData: enc.encode('jif:dek:v1') },
      { name: 'AES-GCM', length: 256 },
      extractable,
      ['encrypt', 'decrypt']
    );
  } catch {
    throw new Error('WRONG_PASSPHRASE');
  }
}

// Re-wraps the same data key under a new passphrase (new salt too).
export async function rewrapVault(header, oldPass, newPass) {
  const dek = await unlockVault(header, oldPass, true);
  const salt = randomBytes(16);
  const kdf = { ...DEFAULT_KDF };
  const kek = await deriveKek(newPass, salt, kdf);
  const iv = randomBytes(12);
  const wrapped = await subtle.wrapKey('raw', dek, kek, { name: 'AES-GCM', iv, additionalData: enc.encode('jif:dek:v1') });
  return {
    ...header,
    updated: new Date().toISOString(),
    kdf: { ...kdf, salt: bytesToB64(salt) },
    wrapIv: bytesToB64(iv),
    wrappedKey: bytesToB64(new Uint8Array(wrapped)),
  };
}

// ---------- blob encryption ----------
// Output: "JIF1." + base64url(iv[12] + AES-GCM ciphertext+tag) of gzip(JSON).
export async function encryptJson(dek, aad, value) {
  const plain = await gzip(enc.encode(JSON.stringify(value)));
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode('jif1|' + aad) }, dek, plain)
  );
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return BLOB_PREFIX + toUrl(bytesToB64(out));
}

export async function decryptJson(dek, aad, blob) {
  if (typeof blob !== 'string' || !blob.startsWith(BLOB_PREFIX)) throw new Error('Unknown file format');
  const raw = b64ToBytes(fromUrl(blob.slice(BLOB_PREFIX.length)));
  const iv = raw.subarray(0, 12);
  const ct = raw.subarray(12);
  let plain;
  try {
    plain = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode('jif1|' + aad) }, dek, ct);
  } catch {
    throw new Error('DECRYPT_FAILED');
  }
  return JSON.parse(dec.decode(await gunzip(new Uint8Array(plain))));
}

// Git's blob id: SHA-1 over "blob <length>\0<content>". Used to tell which files changed.
export async function gitBlobSha(text) {
  const body = enc.encode(text);
  const head = enc.encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head, 0);
  all.set(body, head.length);
  const h = new Uint8Array(await subtle.digest('SHA-1', all));
  return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function newId() {
  // 16 random bytes, time-ordered prefix so ids sort roughly by creation.
  const t = Date.now().toString(36).padStart(9, '0');
  const r = Array.from(randomBytes(10), (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 14);
  return t + r;
}

// Rough passphrase strength in bits, for the strength meter only.
export function passphraseBits(p) {
  if (!p) return 0;
  let pool = 0;
  if (/[a-z]/.test(p)) pool += 26;
  if (/[A-Z]/.test(p)) pool += 26;
  if (/[0-9]/.test(p)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(p)) pool += 33;
  const unique = new Set(p).size;
  const effLen = Math.min(p.length, unique * 2);
  return Math.round(effLen * Math.log2(Math.max(pool, 2)));
}
