import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  VaultCredentialInput,
  VaultCredentialMetadata,
  VaultCredentialUI,
  VaultScope,
  VaultStatus,
} from '../../shared/types';
import {
  SecretBox,
  decryptAesGcm,
  deriveScryptKey,
  encryptAesGcm,
} from './SecretBox';

interface MasterLockHeader {
  salt: string;
  verifier: string;
}

interface StoredVaultEntry {
  id: string;
  title: string;
  domains: string[];
  username: string;
  /** Encrypted with SecretBox when no master lock; encrypted with MasterKey (then SecretBox) when master lock is enabled */
  encryptedPassword: string;
  encryptedNotes?: string;
  scope: VaultScope;
  allowedAgentIds: string[];
  createdAt: number;
  updatedAt: number;
}

interface VaultFilePayload {
  version: 1;
  masterLock?: MasterLockHeader;
  entries: StoredVaultEntry[];
}

const VERIFIER_MAGIC = 'KORA_VAULT_VERIFIED_V1';

function normalizeDomain(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('://')) {
      return new URL(trimmed).hostname.replace(/^www\./, '');
    }
  } catch {
    // ignore
  }
  return trimmed.split('/')[0].split(':')[0].replace(/^www\./, '');
}

export function domainMatches(domains: string[], hostname?: string): boolean {
  if (!hostname) return false;
  const host = hostname.toLowerCase().split(':')[0].replace(/^www\./, '');
  if (!host) return false;
  return domains.some((d) => {
    const clean = normalizeDomain(d);
    if (!clean) return false;
    return host === clean || host.endsWith(`.${clean}`) || clean.endsWith(`.${host}`);
  });
}

export class VaultStore {
  private readonly filePath: string;
  private readonly secretBox: SecretBox;
  private unlockedMasterKey: Buffer | null = null;

  constructor(rootDir: string, secretBox: SecretBox) {
    this.filePath = path.join(rootDir, 'vault.json');
    this.secretBox = secretBox;
    fs.mkdirSync(rootDir, { recursive: true });
    if (!fs.existsSync(this.filePath)) {
      this.writeFile({ version: 1, entries: [] });
    }
  }

  private readFile(): VaultFilePayload {
    if (!fs.existsSync(this.filePath)) {
      return { version: 1, entries: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as VaultFilePayload;
      return {
        version: 1,
        masterLock: parsed.masterLock,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      };
    } catch {
      return { version: 1, entries: [] };
    }
  }

  private writeFile(payload: VaultFilePayload): void {
    const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  getStatus(): VaultStatus {
    const file = this.readFile();
    const hasMasterPassword = Boolean(file.masterLock);
    return {
      hasMasterPassword,
      unlocked: !hasMasterPassword || this.unlockedMasterKey !== null,
      count: file.entries.length,
      encryptionBackend: this.secretBox.backend,
    };
  }

  private ensureUnlocked(): void {
    const file = this.readFile();
    if (file.masterLock && !this.unlockedMasterKey) {
      throw new Error('De Password Vault is vergrendeld. Ontgrendel met je hoofdwachtwoord.');
    }
  }

  private encryptSecret(plaintext: string, masterKey: Buffer | null): string {
    if (!plaintext) return '';
    const inner = masterKey ? `m:${encryptAesGcm(plaintext, masterKey)}` : `p:${plaintext}`;
    return this.secretBox.encrypt(inner);
  }

  private decryptSecret(payload: string, masterKey: Buffer | null): string {
    if (!payload) return '';
    const inner = this.secretBox.decrypt(payload);
    if (inner.startsWith('p:')) {
      return inner.slice(2);
    }
    if (inner.startsWith('m:')) {
      if (!masterKey) {
        throw new Error('De Password Vault is vergrendeld.');
      }
      return decryptAesGcm(inner.slice(2), masterKey);
    }
    throw new Error('Ongeldige vault-sleutel.');
  }

  unlock(masterPassword: string): VaultStatus {
    const file = this.readFile();
    if (!file.masterLock) {
      return this.getStatus();
    }
    const candidateKey = deriveScryptKey(masterPassword, file.masterLock.salt);
    try {
      const check = decryptAesGcm(file.masterLock.verifier, candidateKey);
      if (check !== VERIFIER_MAGIC) {
        throw new Error('Onjuist hoofdwachtwoord.');
      }
    } catch {
      throw new Error('Onjuist hoofdwachtwoord.');
    }
    this.unlockedMasterKey = candidateKey;
    return this.getStatus();
  }

  lock(): VaultStatus {
    this.unlockedMasterKey = null;
    return this.getStatus();
  }

  setMasterPassword(newPassword: string, currentPassword?: string): VaultStatus {
    if (newPassword.trim().length < 4) {
      throw new Error('Kies een hoofdwachtwoord van minimaal 4 tekens.');
    }
    const file = this.readFile();
    let oldKey: Buffer | null = this.unlockedMasterKey;

    if (file.masterLock) {
      if (!oldKey) {
        if (!currentPassword) {
          throw new Error('Huidig hoofdwachtwoord vereist.');
        }
        this.unlock(currentPassword);
        oldKey = this.unlockedMasterKey;
      }
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const newKey = deriveScryptKey(newPassword, salt);
    const verifier = encryptAesGcm(VERIFIER_MAGIC, newKey);

    const reEncryptedEntries = file.entries.map((entry) => {
      const pw = this.decryptSecret(entry.encryptedPassword, oldKey);
      const notes = entry.encryptedNotes
        ? this.decryptSecret(entry.encryptedNotes, oldKey)
        : '';
      return {
        ...entry,
        encryptedPassword: this.encryptSecret(pw, newKey),
        encryptedNotes: notes ? this.encryptSecret(notes, newKey) : undefined,
        updatedAt: Date.now(),
      };
    });

    this.writeFile({
      version: 1,
      masterLock: { salt, verifier },
      entries: reEncryptedEntries,
    });

    this.unlockedMasterKey = newKey;
    return this.getStatus();
  }

  removeMasterPassword(currentPassword: string): VaultStatus {
    const file = this.readFile();
    if (!file.masterLock) {
      return this.getStatus();
    }
    this.unlock(currentPassword);
    const oldKey = this.unlockedMasterKey;

    const decryptedEntries = file.entries.map((entry) => {
      const pw = this.decryptSecret(entry.encryptedPassword, oldKey);
      const notes = entry.encryptedNotes
        ? this.decryptSecret(entry.encryptedNotes, oldKey)
        : '';
      return {
        ...entry,
        encryptedPassword: this.encryptSecret(pw, null),
        encryptedNotes: notes ? this.encryptSecret(notes, null) : undefined,
        updatedAt: Date.now(),
      };
    });

    this.writeFile({
      version: 1,
      entries: decryptedEntries,
    });

    this.unlockedMasterKey = null;
    return this.getStatus();
  }

  listForUI(): VaultCredentialUI[] {
    const file = this.readFile();
    const isUnlocked = !file.masterLock || this.unlockedMasterKey !== null;
    return file.entries
      .map((entry) => {
        let notes: string | undefined;
        if (isUnlocked && entry.encryptedNotes) {
          try {
            notes = this.decryptSecret(entry.encryptedNotes, this.unlockedMasterKey);
          } catch {
            notes = undefined;
          }
        }
        return {
          id: entry.id,
          title: entry.title,
          domains: entry.domains,
          username: entry.username,
          hasPassword: Boolean(entry.encryptedPassword),
          notes,
          scope: entry.scope,
          allowedAgentIds: entry.allowedAgentIds,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  saveCredential(input: VaultCredentialInput): VaultCredentialUI {
    this.ensureUnlocked();
    const file = this.readFile();
    const id = input.id || `cred-${crypto.randomUUID().slice(0, 8)}`;
    const existingIdx = file.entries.findIndex((e) => e.id === id);
    const existing = existingIdx >= 0 ? file.entries[existingIdx] : undefined;

    if (!existing && !input.password) {
      throw new Error('Wachtwoord is verplicht bij een nieuw vault-item.');
    }

    const encryptedPassword =
      typeof input.password === 'string' && input.password.length > 0
        ? this.encryptSecret(input.password, this.unlockedMasterKey)
        : existing!.encryptedPassword;

    const encryptedNotes =
      typeof input.notes === 'string'
        ? input.notes.trim()
          ? this.encryptSecret(input.notes.trim(), this.unlockedMasterKey)
          : undefined
        : existing?.encryptedNotes;

    const cleanDomains = Array.from(
      new Set(input.domains.map(normalizeDomain).filter(Boolean))
    );

    const now = Date.now();
    const nextEntry: StoredVaultEntry = {
      id,
      title: input.title.trim() || cleanDomains[0] || input.username.trim() || 'Inloggegevens',
      domains: cleanDomains,
      username: input.username.trim(),
      encryptedPassword,
      encryptedNotes,
      scope: input.scope,
      allowedAgentIds:
        input.scope === 'all' ? [] : Array.from(new Set(input.allowedAgentIds.filter(Boolean))),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existingIdx >= 0) {
      file.entries[existingIdx] = nextEntry;
    } else {
      file.entries.push(nextEntry);
    }

    this.writeFile(file);

    return {
      id: nextEntry.id,
      title: nextEntry.title,
      domains: nextEntry.domains,
      username: nextEntry.username,
      hasPassword: Boolean(nextEntry.encryptedPassword),
      notes: input.notes?.trim() || undefined,
      scope: nextEntry.scope,
      allowedAgentIds: nextEntry.allowedAgentIds,
      createdAt: nextEntry.createdAt,
      updatedAt: nextEntry.updatedAt,
    };
  }

  revealPassword(id: string): string {
    this.ensureUnlocked();
    const file = this.readFile();
    const entry = file.entries.find((e) => e.id === id);
    if (!entry) {
      throw new Error('Vault-item niet gevonden.');
    }
    return this.decryptSecret(entry.encryptedPassword, this.unlockedMasterKey);
  }

  deleteCredential(id: string): void {
    this.ensureUnlocked();
    const file = this.readFile();
    file.entries = file.entries.filter((e) => e.id !== id);
    this.writeFile(file);
  }

  private isAgentAuthorized(entry: StoredVaultEntry, agentId: string): boolean {
    if (entry.scope === 'all') return true;
    return entry.allowedAgentIds.includes(agentId);
  }

  /**
   * STRICT ZERO-LEAK: Only returns id, title, domains, username for the LLM context.
   * Passwords NEVER leave VaultStore except to the local CDP injection driver.
   */
  listMetadataForAgent(agentId: string, currentHostname?: string): VaultCredentialMetadata[] {
    const file = this.readFile();
    const allowed = file.entries.filter((e) => this.isAgentAuthorized(e, agentId));
    const sorted = [...allowed].sort((a, b) => {
      const aMatch = domainMatches(a.domains, currentHostname) ? 1 : 0;
      const bMatch = domainMatches(b.domains, currentHostname) ? 1 : 0;
      return bMatch - aMatch;
    });

    return sorted.map((e) => ({
      id: e.id,
      title: e.title,
      domains: [...e.domains],
      username: e.username,
    }));
  }

  /**
   * STRICT ZERO-LEAK: Splits authorized credentials into direct matches (by domain or title)
   * and other authorized entries so the LLM immediately spots the right Vault login.
   */
  matchCredentialsForPage(
    agentId: string,
    currentHostname?: string,
    pageTitle?: string
  ): { matched: VaultCredentialMetadata[]; allAuthorized: VaultCredentialMetadata[] } {
    const allAuthorized = this.listMetadataForAgent(agentId, currentHostname);
    const hostClean = currentHostname?.toLowerCase().split(':')[0].replace(/^www\./, '') || '';
    const titleLower = pageTitle?.toLowerCase() || '';

    const matched = allAuthorized.filter((c) => {
      if (hostClean && domainMatches(c.domains, hostClean)) return true;
      if (titleLower && c.title && titleLower.includes(c.title.toLowerCase())) return true;
      return false;
    });

    return { matched, allAuthorized };
  }

  /**
   * Main-process-only helper for CdpDriver.fillCredentialLocally().
   */
  getSecretForInjection(
    vaultId: string,
    agentId: string
  ): { username: string; password: string; domains: string[]; title: string } {
    this.ensureUnlocked();
    const file = this.readFile();
    const entry = file.entries.find((e) => e.id === vaultId);
    if (!entry) {
      throw new Error(`Vault-item "${vaultId}" bestaat niet.`);
    }
    if (!this.isAgentAuthorized(entry, agentId)) {
      throw new Error(
        `Agent "${agentId}" heeft geen toegang tot vault-item "${entry.title}".`
      );
    }
    const password = this.decryptSecret(entry.encryptedPassword, this.unlockedMasterKey);
    return {
      username: entry.username,
      password,
      domains: [...entry.domains],
      title: entry.title,
    };
  }
}
