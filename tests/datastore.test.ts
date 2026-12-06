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

  it('persists self-learning AgentBrainData lessons, confidence reinforcement, domain ranking, and survey outcomes', () => {
    const dir = makeTempDir();
    const ds = new DataStore(dir, new SecretBox(dir), false);
    const { profile } = ds.createAgent({
      name: 'Brein Agent',
      role: 'Survey Expert',
      speedMode: 'fast',
    });

    // Empty initially
    const empty = ds.getAgentBrain(profile.id);
    expect(empty.lessons).toHaveLength(0);
    expect(empty.stats.totalRuns).toBe(0);

    // Add domain-specific lesson & reinforce near-identical lesson without duplicating
    const first = ds.addOrReinforceLesson(profile.id, {
      domain: 'https://panel.primeopinion.com/surveys/123',
      category: 'screener',
      lesson: 'Kies bij aankoopvragen geen onlogische aantallen',
      source: 'agent',
    });
    expect(first.lesson.domain).toBe('panel.primeopinion.com');
    expect(first.lesson.confidence).toBe(1);

    const reinforced = ds.addOrReinforceLesson(profile.id, {
      domain: 'panel.primeopinion.com',
      category: 'screener',
      lesson: 'kies bij aankoopvragen geen onlogische aantallen',
      source: 'auto',
    });
    expect(reinforced.brain.lessons).toHaveLength(1);
    expect(reinforced.lesson.id).toBe(first.lesson.id);
    expect(reinforced.lesson.confidence).toBe(2);

    // Add parent domain & global lessons to test relevance ranking
    const parentLesson = ds.addOrReinforceLesson(profile.id, {
      domain: 'primeopinion.com',
      category: 'navigation',
      lesson: 'Wacht op redirect na profielvraag',
      source: 'agent',
    });
    const globalLesson = ds.addOrReinforceLesson(profile.id, {
      domain: 'global',
      category: 'trap',
      lesson: 'Lees controlevragen altijd letterlijk',
      source: 'user',
    });
    ds.addOrReinforceLesson(profile.id, {
      domain: 'andere-site.nl',
      category: 'general',
      lesson: 'Niet relevant voor PrimeOpinion',
      source: 'agent',
    });

    const ranked = ds.getRelevantLessons(profile.id, 'panel.primeopinion.com', 10);
    expect(ranked.map((l) => l.domain)).toEqual([
      'panel.primeopinion.com',
      'primeopinion.com',
      'global',
    ]);
    expect(ranked[0].id).toBe(first.lesson.id);
    expect(ranked[1].id).toBe(parentLesson.lesson.id);
    expect(ranked[2].id).toBe(globalLesson.lesson.id);

    // Record outcomes
    ds.recordSurveyOutcome(profile.id, {
      domain: 'panel.primeopinion.com',
      title: 'Consumentenonderzoek A',
      outcome: 'completed',
      stepsCount: 14,
      durationMs: 42000,
    });
    ds.recordSurveyOutcome(profile.id, {
      domain: 'panel.primeopinion.com',
      title: 'Testonderzoek B',
      outcome: 'screenout',
      stepsCount: 3,
      durationMs: 8000,
    });
    ds.recordSurveyOutcome(profile.id, {
      domain: 'panel.primeopinion.com',
      title: 'Testonderzoek C',
      outcome: 'quota_full',
      stepsCount: 5,
      durationMs: 11000,
    });

    const afterDelete = ds.deleteLesson(profile.id, parentLesson.lesson.id);
    expect(afterDelete.lessons.some((l) => l.id === parentLesson.lesson.id)).toBe(false);

    // Reload from disk in fresh DataStore instance
    const dsReloaded = new DataStore(dir, new SecretBox(dir), false);
    const reloadedBrain = dsReloaded.getAgentBrain(profile.id);
    expect(reloadedBrain.stats).toEqual({
      completed: 1,
      screenouts: 1,
      quotaFull: 1,
      totalRuns: 3,
    });
    expect(reloadedBrain.history).toHaveLength(3);
    expect(reloadedBrain.history[0].outcome).toBe('quota_full');
    expect(reloadedBrain.lessons.some((l) => l.id === first.lesson.id && l.confidence === 2)).toBe(true);
  });
});
