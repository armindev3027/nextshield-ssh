import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getConfig } from './config';

// Cached derived vault key so scryptSync runs once per secret instead of per row
let cachedSecretSource: string | null = null;
let cachedVaultKey: Buffer | null = null;
let warnedMissingVaultSecret = false;

export function isVaultSecretConfigured(): boolean {
  return Boolean(process.env.VAULT_SECRET && process.env.VAULT_SECRET.trim().length >= 16);
}

function loadOrCreatePersistedSecret(): string {
  const dataDir = getConfig().dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  const secretPath = path.join(dataDir, '.vault_secret');

  let secret = '';
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 16) {
      secret = existing;
    }
  }

  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    try {
      fs.writeFileSync(secretPath, secret, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        const existing = fs.readFileSync(secretPath, 'utf8').trim();
        if (existing.length >= 16) {
          secret = existing;
        } else {
          fs.writeFileSync(secretPath, secret, { encoding: 'utf8', mode: 0o600 });
        }
      } else {
        throw err;
      }
    }
  }

  if (!warnedMissingVaultSecret) {
    warnedMissingVaultSecret = true;
    console.warn(
      `[Crypto] VAULT_SECRET is not set; using persisted secret at ${secretPath}. Set VAULT_SECRET (>=16 chars) in .env.`
    );
  }

  return secret;
}

function resolveVaultSecretSource(): string {
  const rawEnv = process.env.VAULT_SECRET;
  const trimmedEnv = rawEnv !== undefined ? rawEnv.trim() : '';
  if (trimmedEnv.length > 0) {
    if (trimmedEnv.length < 16) {
      throw new Error('VAULT_SECRET must be at least 16 characters');
    }
    return trimmedEnv;
  }

  if (cachedSecretSource !== null) {
    return cachedSecretSource;
  }

  return loadOrCreatePersistedSecret();
}

export function getVaultKey(): Buffer {
  const source = resolveVaultSecretSource();

  if (cachedVaultKey && cachedSecretSource === source) {
    return cachedVaultKey;
  }

  cachedVaultKey = crypto.scryptSync(source, 'nexus-connect-vault-v1', 32);
  cachedSecretSource = source;
  return cachedVaultKey;
}

/**
 * Reset cached vault secret and derived key (useful in tests).
 */
export function resetCryptoCache(): void {
  cachedSecretSource = null;
  cachedVaultKey = null;
  warnedMissingVaultSecret = false;
}

/**
 * Reset vault key cache (useful when rotating VAULT_SECRET in tests).
 */
export function resetVaultKeyCache(): void {
  resetCryptoCache();
}

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

/**
 * Hash a password using scrypt with a unique 16-byte random salt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Hash a password asynchronously using scrypt with a unique 16-byte random salt.
 */
export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored scrypt hash using constant-time comparison.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

/**
 * Verify a plaintext password asynchronously against a stored scrypt hash using constant-time comparison.
 */
export async function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = await scryptAsync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

/**
 * Encrypt sensitive credentials (SSH private keys, node passwords, tunnel passwords)
 * using versioned AES-256-GCM (v1:iv:tag:ciphertext) with cached derived key.
 */
export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = getVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Attempt to decrypt a versioned (v1:iv:tag:data) or legacy (iv:tag:data) AES-256-GCM secret,
 * distinguishing empty input from decryption failure.
 */
export function tryDecryptSecret(payload: string | null | undefined): { ok: boolean; value: string } {
  if (!payload) return { ok: true, value: '' };
  if (!payload.includes(':')) {
    console.error('[Crypto] Failed to decrypt secret — check VAULT_SECRET');
    return { ok: false, value: '' };
  }

  const parts = payload.split(':');
  let ivHex: string;
  let tagHex: string;
  let dataHex: string;

  if (parts.length === 4 && parts[0] === 'v1') {
    [, ivHex, tagHex, dataHex] = parts;
  } else if (parts.length === 3) {
    [ivHex, tagHex, dataHex] = parts;
  } else {
    console.error('[Crypto] Failed to decrypt secret — check VAULT_SECRET');
    return { ok: false, value: '' };
  }

  const key = getVaultKey();
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return { ok: true, value: decrypted.toString('utf8') };
  } catch {
    console.error('[Crypto] Failed to decrypt secret — check VAULT_SECRET');
    return { ok: false, value: '' };
  }
}

/**
 * Decrypt a versioned (v1:iv:tag:data) or legacy (iv:tag:data) AES-256-GCM secret.
 */
export function decryptSecret(ciphertext: string | null | undefined): string {
  return tryDecryptSecret(ciphertext).value;
}

/**
 * Generate a cryptographically secure session or subscription token.
 */
export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Generate a strong ASCII-safe password compatible with Linux chpasswd & SSH clients.
 */
export function generateSafePassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#%-_';
  const randomBytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[randomBytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Compute SHA-256 hex digest (used for hashing session & one-time node enrollment tokens).
 */
export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export const CONTROL_PLANE_KEY_COMMENT = 'nextshield-control-plane';

function sshWireString(data: Buffer | string): Buffer {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length, 0);
  return Buffer.concat([len, buf]);
}

function encodeOpenSshEd25519PrivateKey(
  rawPrivSeed: Buffer,
  rawPub: Buffer,
  pubWireBlob: Buffer,
  comment: string
): string {
  const magic = Buffer.from('openssh-key-v1\0', 'ascii');
  const numKeys = Buffer.alloc(4);
  numKeys.writeUInt32BE(1, 0);

  const checkInt = crypto.randomBytes(4);
  const privInnerParts: Buffer[] = [
    checkInt,
    checkInt,
    sshWireString('ssh-ed25519'),
    sshWireString(rawPub),
    sshWireString(Buffer.concat([rawPrivSeed, rawPub])),
    sshWireString(comment),
  ];
  let privBlock = Buffer.concat(privInnerParts);
  const padLen = (8 - (privBlock.length % 8)) % 8;
  if (padLen > 0) {
    const pad = Buffer.alloc(padLen);
    for (let i = 0; i < padLen; i++) pad[i] = i + 1;
    privBlock = Buffer.concat([privBlock, pad]);
  }

  const fullBlob = Buffer.concat([
    magic,
    sshWireString('none'),
    sshWireString('none'),
    sshWireString(''),
    numKeys,
    sshWireString(pubWireBlob),
    sshWireString(privBlock),
  ]);

  const b64 = fullBlob.toString('base64');
  const wrapped = b64.match(/.{1,70}/g)?.join('\n') || b64;
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${wrapped}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

/**
 * Convert legacy PKCS#8 Ed25519 PEM private keys ("BEGIN PRIVATE KEY") to
 * OpenSSH v1 format ("BEGIN OPENSSH PRIVATE KEY") natively supported by ssh2/node-ssh.
 */
export function normalizeSshPrivateKey(privateKey: string, comment = CONTROL_PLANE_KEY_COMMENT): string {
  const trimmed = privateKey.trim();
  if (!trimmed.startsWith('-----BEGIN PRIVATE KEY-----')) {
    return privateKey;
  }
  try {
    const privObj = crypto.createPrivateKey(trimmed);
    if (privObj.asymmetricKeyType !== 'ed25519') {
      return privateKey;
    }
    const pubObj = crypto.createPublicKey(privObj);
    const pkcs8Der = privObj.export({ type: 'pkcs8', format: 'der' }) as Buffer;
    const spkiDer = pubObj.export({ type: 'spki', format: 'der' }) as Buffer;
    const rawPrivSeed = pkcs8Der.subarray(pkcs8Der.length - 32);
    const rawPub = spkiDer.subarray(spkiDer.length - 32);
    const pubWireBlob = Buffer.concat([sshWireString('ssh-ed25519'), sshWireString(rawPub)]);
    return encodeOpenSshEd25519PrivateKey(rawPrivSeed, rawPub, pubWireBlob, comment);
  } catch {
    return privateKey;
  }
}

/**
 * Generate a dedicated Ed25519 SSH keypair for control-plane-to-node authentication.
 * Produces an OpenSSH v1 private key (natively supported by ssh2/node-ssh),
 * an RFC 8709 OpenSSH authorized_keys public key line, and its SHA256 fingerprint.
 */
export function generateEd25519SshKeyPair(comment = CONTROL_PLANE_KEY_COMMENT): {
  privateKeyPem: string;
  publicKeyOpenSsh: string;
  fingerprint: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer;
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const rawPrivSeed = pkcs8Der.subarray(pkcs8Der.length - 32);
  const rawPub = spkiDer.subarray(spkiDer.length - 32);

  const wireBlob = Buffer.concat([sshWireString('ssh-ed25519'), sshWireString(rawPub)]);
  const privateKeyPem = encodeOpenSshEd25519PrivateKey(rawPrivSeed, rawPub, wireBlob, comment);
  const publicKeyOpenSsh = `ssh-ed25519 ${wireBlob.toString('base64')} ${comment}`;
  const fingerprint = `SHA256:${crypto
    .createHash('sha256')
    .update(wireBlob)
    .digest('base64')
    .replace(/=+$/, '')}`;

  return { privateKeyPem, publicKeyOpenSsh, fingerprint };
}
