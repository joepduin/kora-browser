import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DataStore } from '../src/main/storage/DataStore';
import { SecretBox } from '../src/main/storage/SecretBox';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-ds-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('DataStore', () => {
  it('persists agents, info.md learned facts, edits, and undo cleanly', () => {
    const dir = makeTempDir();
    const ds = new DataStore(dir, new SecretBox(dir), false);

    const created = ds.createAgent({
      name: 'Lisa Test',
      role: 'Tester',
      speedMode: 'fast',
    });
    expect(created.profile.name).toBe('Lisa Test');

    const added = ds.appendLearnedFact(
      created.profile.id,
      'Huisdieren',
      'Heeft een golden retriever genaamd Max'
    );
    expect(added.infoMarkdown).toContain('Heeft een golden retriever genaamd Max');

    const editedMd = ds.editLearnedFactInInfo(
      created.profile.id,
      added.factId,
      'Heeft twee katten genaamd Luna en Milo'
    );
    expect(editedMd).toContain('Heeft twee katten genaamd Luna en Milo');
    expect(editedMd).not.toContain('golden retriever');

    const undoneMd = ds.removeLearnedFactFromInfo(created.profile.id, added.factId);
    expect(undoneMd).not.toContain('Luna en Milo');

    // Verify reload from disk
    const ds2 = new DataStore(dir, new SecretBox(dir), false);
    const profiles = ds2.listAgentProfiles();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].name).toBe('Lisa Test');
  });

  it('encrypts provider API keys at rest on disk', () => {
    const dir = makeTempDir();
    const ds = new DataStore(dir, new SecretBox(dir), false);
    const secretKey = 'sk-test-super-secret-value-12345';

    const saved = ds.saveProvider({
      name: 'OpenAI Test',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: secretKey,
      models: ['gpt-4.1-mini'],
      enabled: true,
    });

    expect(saved.hasApiKey).toBe(true);
    const rawDisk = fs.readFileSync(path.join(dir, 'providers.json'), 'utf8');
    expect(rawDisk).not.toContain(secretKey);

    const creds = ds.getProviderCredentials(saved.id);
    expect(creds?.apiKey).toBe(secretKey);
  });
});
