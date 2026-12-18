import { describe, expect, it } from 'vitest';
import {
  buildDistillFrameScript,
  computeSnapshotDiff,
  formatDomSnapshot,
  mergeCrossOriginFrameSnapshots,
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

  it('merges cross-origin child frame snapshots cleanly with dedupe, progress, matrixGroups, blockers, and fingerprint', () => {
    const mainSnap = makeSnapshot({
      url: 'https://panel.example.nl/host',
      headings: ['Hoofdpanel'],
      textBlocks: ['Instructie in host'],
      progress: undefined,
      matrixGroups: [],
      elements: [
        { id: 1, tag: 'button', label: 'Sluiten', rect: { x: 10, y: 10, w: 80, h: 30 } },
      ],
    });

    const childSnap: DomSnapshot = {
      url: 'https://iframe.surveyvendor.com/step',
      title: 'Externe Survey',
      viewport: { width: 800, height: 600, scrollY: 0, scrollHeight: 600 },
      progress: '75%',
      headings: ['Hoofdpanel', 'Beoordeling'],
      alerts: ['Vul alle onderdelen in'],
      textBlocks: ['Instructie in host', 'Sleep uw top keuze naar boven.'],
      matrixGroups: [
        {
          title: 'Stellingen',
          columns: ['Oneens', 'Eens'],
          rows: [{ label: 'Kwaliteit', optionIds: [10002, 10003] }],
        },
      ],
      elements: [
        // Colliding id 1 should be skipped while unique cross-origin ids are kept
        { id: 1, tag: 'div', label: 'Duplicate id', rect: { x: 0, y: 0, w: 10, h: 10 } },
        {
          id: 10001,
          tag: 'div',
          role: 'slider',
          label: 'Tevredenheid',
          value: '6',
          min: '0',
          max: '10',
          rect: { x: 150, y: 240, w: 220, h: 24 },
        },
        {
          id: 10002,
          tag: 'div',
          role: 'radio',
          label: 'Oneens',
          inMatrix: true,
          rect: { x: 200, y: 310, w: 20, h: 20 },
        },
        {
          id: 10003,
          tag: 'div',
          role: 'radio',
          label: 'Eens',
          inMatrix: true,
          rect: { x: 260, y: 310, w: 20, h: 20 },
        },
      ],
      hasLoginForm: false,
      blockers: {
        captchaDetected: false,
        twoFactorDetected: false,
        paymentFormDetected: false,
        reasons: [],
      },
      fingerprint: 'child-fp',
      capturedAt: mainSnap.capturedAt + 25,
    };

    const merged = mergeCrossOriginFrameSnapshots(mainSnap, [childSnap]);
    expect(merged.progress).toBe('75%');
    expect(merged.headings).toEqual(['Hoofdpanel', 'Beoordeling']);
    expect(merged.textBlocks).toEqual(['Instructie in host', 'Sleep uw top keuze naar boven.']);
    expect(merged.alerts).toEqual(['Vul alle onderdelen in']);
    expect(merged.matrixGroups).toHaveLength(1);
    expect(merged.elements.map((e) => e.id)).toEqual([1, 10001, 10002, 10003]);
    expect(merged.fingerprint).not.toBe(mainSnap.fingerprint);

    const formatted = formatDomSnapshot(merged, 'compact');
    expect(formatted).toContain('progress 75%');
    expect(formatted).toContain('[10001] div[role=slider] "Tevredenheid" val="6" range=0..10');
  });

  it('reports below-fold counts, (lager) markers, [OPENSTAAND] items, and strips cluttered nav/footer links cleanly', () => {
    const cluttered = makeSnapshot({
      viewport: {
        width: 1280,
        height: 800,
        clientHeight: 800,
        scrollY: 0,
        scrollHeight: 1650,
        remainingBelowPx: 850,
        remainingAbovePx: 0,
      },
      belowFoldInteractiveCount: 2,
      hasVisualChoices: true,
      unansweredMatrixRows: ['Klantenservice'],
      unansweredGroups: ['frequency'],
      unansweredRequiredFields: ['Opmerkingen'],
      elements: [
        { id: 1, tag: 'a', label: 'Home', region: 'nav', rect: { x: 10, y: 10, w: 60, h: 20 }, viewportPos: 'visible' },
        { id: 2, tag: 'a', label: 'Over ons', region: 'nav', rect: { x: 80, y: 10, w: 70, h: 20 }, viewportPos: 'visible' },
        { id: 3, tag: 'a', label: 'Privacy', region: 'footer', rect: { x: 10, y: 1600, w: 60, h: 20 }, viewportPos: 'below' },
        { id: 4, tag: 'a', label: 'Voorwaarden', region: 'footer', rect: { x: 80, y: 1600, w: 90, h: 20 }, viewportPos: 'below' },
        { id: 5, tag: 'input', type: 'radio', groupName: 'frequency', label: 'Dagelijks', rect: { x: 40, y: 260, w: 16, h: 16 }, viewportPos: 'visible' },
        { id: 6, tag: 'textarea', label: 'Opmerkingen', required: true, rect: { x: 40, y: 1120, w: 300, h: 80 }, viewportPos: 'below' },
        { id: 7, tag: 'button', label: 'Volgende', region: 'footer', rect: { x: 40, y: 1260, w: 120, h: 36 }, viewportPos: 'below' },
      ],
    });

    const compactText = formatDomSnapshot(cluttered, 'compact');
    expect(compactText).toContain('850px onder de vouw, 2 elementen lager');
    expect(compactText).toContain('[OPENSTAAND]');
    expect(compactText).toContain('Matrix-rijen: Klantenservice');
    expect(compactText).toContain('Keuzevragen: frequency');
    expect(compactText).toContain('Verplichte velden: Opmerkingen');
    expect(compactText).toContain('[6] textarea "Opmerkingen" (lager)');
    expect(compactText).toContain('[7] button "Volgende"');
    expect(compactText).not.toContain('"Home" (nav)');
    expect(compactText).not.toContain('"Privacy" (footer)');

    const fullText = formatDomSnapshot(cluttered, 'full_text');
    expect(fullText).toContain('[1] a "Home" (nav)');
  });

  it('tracks scroll deltas and promotes elements transitioning from below-fold to visible in computeSnapshotDiff', () => {
    const before = makeSnapshot({
      viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 1600, remainingBelowPx: 800 },
      elements: [
        { id: 1, tag: 'input', type: 'radio', label: 'Optie A', checked: false, rect: { x: 50, y: 300, w: 16, h: 16 }, viewportPos: 'visible' },
        { id: 2, tag: 'button', label: 'Verstuur', rect: { x: 50, y: 1200, w: 120, h: 36 }, viewportPos: 'below' },
      ],
    });

    const after = makeSnapshot({
      viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 500, scrollHeight: 1600, remainingBelowPx: 300 },
      elements: [
        { id: 1, tag: 'input', type: 'radio', label: 'Optie A', checked: false, rect: { x: 50, y: -200, w: 16, h: 16 }, viewportPos: 'above' },
        { id: 2, tag: 'button', label: 'Verstuur', rect: { x: 50, y: 700, w: 120, h: 36 }, viewportPos: 'visible' },
      ],
    });

    const diff = computeSnapshotDiff(before, after);
    expect(diff.isDiff).toBe(true);
    expect(diff.text).toContain('300px onder de vouw');
    expect(diff.text).toContain('[2] button "Verstuur"');
  });

  it('summarizes [ACCORDION-RIJEN] answered vs unanswered rows and detects accordion state changes in diffs', () => {
    const before = makeSnapshot({
      matrixGroups: [],
      elements: [
        {
          id: 1,
          tag: 'button',
          label: 'KIA',
          isAccordionRow: true,
          expanded: false,
          answeredValue: '7',
          rect: { x: 40, y: 120, w: 320, h: 44 },
        },
        {
          id: 2,
          tag: 'button',
          label: 'ASN Bank',
          isAccordionRow: true,
          expanded: true,
          rect: { x: 40, y: 180, w: 320, h: 44 },
        },
        {
          id: 3,
          tag: 'button',
          label: 'Rabobank',
          isAccordionRow: true,
          expanded: false,
          rect: { x: 40, y: 360, w: 320, h: 44 },
        },
      ],
    });

    const formatted = formatDomSnapshot(before, 'compact');
    expect(formatted).toContain('[ACCORDION-RIJEN] (1/3 beantwoord):');
    expect(formatted).toContain('- [1] "KIA" -> beantwoord: "7"');
    expect(formatted).toContain('- [2] "ASN Bank" -> ONBEANTWOORD [OPEN]');
    expect(formatted).toContain('- [3] "Rabobank" -> ONBEANTWOORD');

    const after = makeSnapshot({
      matrixGroups: [],
      elements: [
        before.elements[0],
        { ...before.elements[1], expanded: false, answeredValue: '5' },
        { ...before.elements[2], expanded: true },
      ],
    });
    const diff = computeSnapshotDiff(before, after);
    expect(diff.isDiff).toBe(true);
    expect(diff.text).toContain('[2] button "ASN Bank" (collapsed) (beantwoord: "5")');
    expect(diff.text).toContain('[3] button "Rabobank" (expanded)');
  });

  it('compiles generated DomDistiller browser script cleanly and merges hasImageOnlyChoices across frames', () => {
    const script = buildDistillFrameScript();
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('hasImageOnlyChoices');
    expect(script).toContain('isAccordionRow');
    expect(script).toContain('SelectedCount');
    expect(script).toContain('parentElement.nextElementSibling');

    const host = makeSnapshot({ hasVisualChoices: false, hasImageOnlyChoices: undefined });
    const child = makeSnapshot({
      url: 'https://iframe.example.nl/q',
      hasVisualChoices: true,
      hasImageOnlyChoices: true,
      elements: [
        {
          id: 10001,
          tag: 'button',
          label: '',
          hasMedia: true,
          rect: { x: 100, y: 100, w: 120, h: 120 },
        },
      ],
    });
    const merged = mergeCrossOriginFrameSnapshots(host, [child]);
    expect(merged.hasVisualChoices).toBe(true);
    expect(merged.hasImageOnlyChoices).toBe(true);
  });
});
