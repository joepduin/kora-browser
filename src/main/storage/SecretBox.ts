import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export class SecretBox {
  private readonly keyPath: string;
  private readonly safeStorage?: SafeStorageLike;

  constructor(dataDir: string, safeStorage?: SafeStorageLike) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.keyPath = path.join(dataDir, '.kora.key');
    this.safeStorage = safeStorage;
  }

  get backend(): 'dpapi' | 'local-aes' {
    try {
      if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
        return 'dpapi';
      }
    } catch {
      // fall through
    }
    return 'local-aes';
  }

  private getOrCreateLocalKey(): Buffer {
    if (fs.existsSync(this.keyPath)) {
      const hex = fs.readFileSync(this.keyPath, 'utf8').trim();
      const buf = Buffer.from(hex, 'hex');
      if (buf.length === 32) return buf;
    }
    const key = crypto.randomBytes(32);
    const tmp = `${this.keyPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, key.toString('hex'), { mode: 0o600 });
    fs.renameSync(tmp, this.keyPath);
    try {
      fs.chmodSync(this.keyPath, 0o600);
    } catch {
      // ignore chmod errors on Windows
    }
    return key;
  }

  encrypt(plaintext: string): string {
    if (!plaintext) return '';
    if (this.backend === 'dpapi' && this.safeStorage) {
      const buf = this.safeStorage.encryptString(plaintext);
      return `dpapi:${buf.toString('base64')}`;
    }
    const key = this.getOrCreateLocalKey();
    return `aes:${encryptAesGcm(plaintext, key)}`;
  }

  decrypt(payload: string): string {
    if (!payload) return '';
    if (payload.startsWith('dpapi:')) {
      if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
        throw new Error('Windows DPAPI / safeStorage is niet beschikbaar om geheim te ontsleutelen.');
      }
      const raw = Buffer.from(payload.slice('dpapi:'.length), 'base64');
      return this.safeStorage.decryptString(raw);
    }
    if (payload.startsWith('aes:')) {
      const key = this.getOrCreateLocalKey();
      return decryptAesGcm(payload.slice('aes:'.length), key);
    }
    throw new Error('Onbekend encryptieformaat.');
  }
}

export function deriveScryptKey(password: string, saltHex: string): Buffer {
  return crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 32, {
    N: 16384,
    r: 8,
    p: 1,
  });
}

export function encryptAesGcm(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptAesGcm(encoded: string, key: Buffer): string {
  const parts = encoded.split(':');
  if (parts.length !== 3) {
    throw new Error('Ongeldige versleutelde payload.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(data), decipher.final()]);
  return dec.toString('utf8');
}
