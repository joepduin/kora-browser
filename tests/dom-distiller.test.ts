import { describe, expect, it } from 'vitest';
import {
  computeSnapshotDiff,
  formatDomSnapshot,
  type DomSnapshot,
} from '../src/main/browser/DomDistiller';

function makeSnapshot(overrides: Partial<DomSnapshot> = {}): DomSnapshot {
  return {
    url: 'https://survey.example.nl/page-2',
    title: 'Klanttevredenheidsonderzoek',
    viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 1400 },
    headings: ['Deel 2: Ervaringen'],
    alerts: [],
    textBlocks: ['Beantwoord onderstaande vragen zo eerlijk mogelijk.'],
    matrixGroups: [
      {
        title: 'Hoe tevreden bent u over:',
        columns: ['1 Zeer ontevreden', '2', '3', '4', '5 Zeer tevreden'],
        rows: [
          { label: 'Klantenservice', optionIds: [10, 11, 12, 13, 14] },
          { label: 'Bezorgsnelheid', optionIds: [15, 16, 17, 18, 19] },
        ],
      },
    ],
    elements: [
      {
        id: 1,
        tag: 'input',
        type: 'radio',
        label: 'Wekelijks',
        questionContext: 'Hoe vaak bestelt u online?',
        checked: false,
        rect: { x: 100, y: 120, w: 16, h: 16 },
      },
      {
        id: 2,
        tag: 'input',
        type: 'radio',
        label: 'Maandelijks',
        questionContext: 'Hoe vaak bestelt u online?',
        checked: false,
        rect: { x: 100, y: 150, w: 16, h: 16 },
      },
      {
        id: 3,
        tag: 'input',
        type: 'text',
        label: 'Woonplaats',
        value: '',
        rect: { x: 120, y: 200, w: 240, h: 32 },
      },
      {
        id: 10,
        tag: 'input',
        type: 'radio',
        label: '1',
        checked: false,
        inMatrix: true,
        rect: { x: 200, y: 300, w: 16, h: 16 },
      },
      {
        id: 14,
        tag: 'input',
        type: 'radio',
        label: '5',
        checked: false,
        inMatrix: true,
        rect: { x: 400, y: 300, w: 16, h: 16 },
      },
      {
        id: 20,
        tag: 'button',
        label: 'Volgende',
        rect: { x: 200, y: 500, w: 100, h: 36 },
      },
    ],
    blockers: {
      captchaDetected: false,
      twoFactorDetected: false,
      paymentFormDetected: false,
      reasons: [],
    },
    hasLoginForm: false,
    fingerprint: 'fp-1',
    capturedAt: Date.now(),
    ...overrides,
  };
}

describe('DomDistiller', () => {
  it('formats matrix groups compactly without duplicating matrix cells in flat list', () => {
    const snap = makeSnapshot();
    const text = formatDomSnapshot(snap, 'compact');

    expect(text).toContain('[MATRIX: Hoe tevreden bent u over:]');
    expect(text).toContain('Klantenservice: [10, 11, 12, 13, 14]');
    expect(text).not.toContain('[10] input[radio]');
    expect(text).toContain('[1] input[radio] "Hoe vaak bestelt u online? -> Wekelijks"');
    expect(text).toContain('[20] button "Volgende"');
  });

  it('emits compact diff on same URL and full snapshot on URL change', () => {
    const prev = makeSnapshot();
    const nextSameUrl = makeSnapshot({
      elements: prev.elements.map((el) =>
        el.id === 3 ? { ...el, value: 'Utrecht' } : el
      ),
      fingerprint: 'fp-2',
    });

    const fullText = formatDomSnapshot(nextSameUrl, 'compact');
    const diff = computeSnapshotDiff(prev, nextSameUrl);
    expect(diff.isDiff).toBe(true);
    expect(diff.text).toContain('[PAGE DIFF]');
    expect(diff.text).toContain('val="Utrecht"');
    expect(diff.text.length).toBeLessThan(fullText.length);

    const nextOtherUrl = makeSnapshot({ url: 'https://survey.example.nl/page-3' });
    const diffNewUrl = computeSnapshotDiff(prev, nextOtherUrl);
    expect(diffNewUrl.isDiff).toBe(false);
    expect(diffNewUrl.text).toContain('[PAGE]');
  });

  it('catches element ID shifts in computeSnapshotDiff instead of dropping elements', () => {
    const prev = makeSnapshot();
    const nextShifted = makeSnapshot({
      elements: prev.elements.map((el) =>
        el.id === 20 ? { ...el, id: 25 } : el
      ),
      fingerprint: 'fp-id-shift',
    });

    const diff = computeSnapshotDiff(prev, nextShifted);
    expect(diff.isDiff).toBe(true);
    expect(diff.text).toContain('[25] button "Volgende"');
  });

  it('highlights blocker alerts when CAPTCHA is detected and omits blockers when none are visible', () => {
    const cleanText = formatDomSnapshot(makeSnapshot(), 'compact');
    expect(cleanText).not.toContain('[BLOCKER]');

    const snap = makeSnapshot({
      blockers: {
        captchaDetected: true,
        twoFactorDetected: false,
        paymentFormDetected: false,
        reasons: ['Zichtbare CAPTCHA widget gedetecteerd'],
      },
    });
    const text = formatDomSnapshot(snap, 'compact');
    expect(text).toContain('[BLOCKER] Zichtbare CAPTCHA widget gedetecteerd');
  });

  it('formats region tags, selected state, and card context for accurate button disambiguation', () => {
    const snap = makeSnapshot({
      elements: [
        {
          id: 1,
          tag: 'a',
          label: 'Start',
          region: 'nav',
          rect: { x: 40, y: 20, w: 60, h: 24 },
        },
        {
          id: 2,
          tag: 'button',
          label: 'Start',
          questionContext: 'Consumentenonderzoek 2026',
          region: 'main',
          selected: true,
          rect: { x: 200, y: 240, w: 100, h: 36 },
        },
        {
          id: 3,
          tag: 'button',
          label: 'Accepteren',
          region: 'dialog',
          rect: { x: 500, y: 400, w: 120, h: 36 },
        },
        {
          id: 4,
          tag: 'a',
          label: 'Privacy',
          region: 'footer',
          rect: { x: 100, y: 900, w: 80, h: 20 },
        },
      ],
    });

    const text = formatDomSnapshot(snap, 'compact');
    expect(text).toContain('[1] a "Start" (nav)');
    expect(text).toContain('[2] button "Consumentenonderzoek 2026 -> Start" (selected)');
    expect(text).toContain('[3] button "Accepteren" (dialog)');
    expect(text).toContain('[4] a "Privacy" (footer)');
  });

  it('detects SPA question heading and textBlocks changes on identical URL in computeSnapshotDiff', () => {
    const prev = makeSnapshot({
      url: 'https://survey.example.nl/spa',
      headings: ['Vraag 1'],
      textBlocks: ['Wat is uw leeftijd?'],
      fingerprint: 'spa-1',
    });
    const next = makeSnapshot({
      url: 'https://survey.example.nl/spa',
      headings: ['Controle vraag'],
      textBlocks: ['Hier volgt een controle vraag. Wilt u het cijfer twintig aanklikken?'],
      fingerprint: 'spa-2',
    });

    const diff = computeSnapshotDiff(prev, next);
    expect(diff.isDiff).toBe(true);
    expect(diff.text).toContain('[HEADINGS] Controle vraag');
    expect(diff.text).toContain('Hier volgt een controle vraag. Wilt u het cijfer twintig aanklikken?');
    expect(diff.text).not.toContain('(geen DOM-wijzigingen ten opzichte van vorige stap)');
  });

  it('preserves up to 14 text blocks in compact format so survey questions below intro copy are not truncated', () => {
    const blocks = Array.from({ length: 14 }, (_, i) => `Tekstblok nummer ${i + 1}`);
    const snap = makeSnapshot({ textBlocks: blocks });
    const text = formatDomSnapshot(snap, 'compact');
    expect(text).toContain('Tekstblok nummer 10');
    expect(text).toContain('Tekstblok nummer 14');
  });
});
