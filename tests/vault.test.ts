import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SecretBox } from '../src/main/storage/SecretBox';
import { VaultStore } from '../src/main/storage/VaultStore';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-vault-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('VaultStore', () => {
  it('encrypts passwords on disk and enforces zero-leak metadata projection', () => {
    const dir = makeTempDir();
    const vault = new VaultStore(dir, new SecretBox(dir));

    const pw1 = 'GeheimSurveyWachtwoord!2026';
    const pw2 = 'PriveAgent1Wachtwoord#88';

    vault.saveCredential({
      title: 'Shared Survey Panel',
      domains: ['https://www.panelclix.nl/login'],
      username: 'bram@example.com',
      password: pw1,
      scope: 'all',
      allowedAgentIds: [],
    });

    const priv = vault.saveCredential({
      title: 'Private Agent 1',
      domains: ['private-site.nl'],
      username: 'agent1@example.com',
      password: pw2,
      scope: 'agent',
      allowedAgentIds: ['agent-1'],
    });

    const rawDisk = fs.readFileSync(path.join(dir, 'vault.json'), 'utf8');
    expect(rawDisk).not.toContain(pw1);
    expect(rawDisk).not.toContain(pw2);

    // Zero-leak metadata check
    const metaA1 = vault.listMetadataForAgent('agent-1', 'panelclix.nl');
    expect(metaA1).toHaveLength(2);
    expect(metaA1[0].title).toBe('Shared Survey Panel'); // domain sorted first
    for (const m of metaA1) {
      expect(Object.keys(m).sort()).toEqual(['domains', 'id', 'title', 'username']);
      expect(JSON.stringify(m)).not.toContain(pw1);
      expect(JSON.stringify(m)).not.toContain(pw2);
    }

    // Scope isolation check
    const metaA2 = vault.listMetadataForAgent('agent-2');
    expect(metaA2).toHaveLength(1);
    expect(metaA2[0].title).toBe('Shared Survey Panel');
    expect(() => vault.getSecretForInjection(priv.id, 'agent-2')).toThrow();
    expect(vault.getSecretForInjection(priv.id, 'agent-1').password).toBe(pw2);
  });

  it('supports optional master password lock, wrong password rejection, unlock, and removal', () => {
    const dir = makeTempDir();
    const vault = new VaultStore(dir, new SecretBox(dir));
    const secretPw = 'MijnKluisGeheim!1';

    const saved = vault.saveCredential({
      title: 'Bank / Survey Portal',
      domains: ['survey.nl'],
      username: 'user@survey.nl',
      password: secretPw,
      scope: 'all',
      allowedAgentIds: [],
    });

    vault.setMasterPassword('Master1234');
    expect(vault.getStatus().hasMasterPassword).toBe(true);
    expect(vault.getStatus().unlocked).toBe(true);

    vault.lock();
    expect(vault.getStatus().unlocked).toBe(false);
    expect(() => vault.getSecretForInjection(saved.id, 'agent-1')).toThrow(/vergrendeld/i);

    expect(() => vault.unlock('WrongPass')).toThrow(/onjuist/i);
    vault.unlock('Master1234');
    expect(vault.getStatus().unlocked).toBe(true);
    expect(vault.getSecretForInjection(saved.id, 'agent-1').password).toBe(secretPw);

    vault.removeMasterPassword('Master1234');
    expect(vault.getStatus().hasMasterPassword).toBe(false);
    expect(vault.getSecretForInjection(saved.id, 'agent-1').password).toBe(secretPw);
  });
});
