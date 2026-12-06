export interface ElementRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DistilledElement {
  id: number;
  tag: string;
  role?: string;
  type?: string;
  label: string;
  value?: string;
  checked?: boolean;
  placeholder?: string;
  options?: string[];
  min?: string;
  max?: string;
  step?: string;
  draggable?: boolean;
  disabled?: boolean;
  questionContext?: string;
  inMatrix?: boolean;
  rect: ElementRect;
}

export interface MatrixGroup {
  title: string;
  columns: string[];
  rows: Array<{ label: string; optionIds: number[] }>;
}

export interface BlockerSignals {
  captchaDetected: boolean;
  twoFactorDetected: boolean;
  paymentFormDetected: boolean;
  reasons: string[];
}

export interface DomSnapshot {
  url: string;
  title: string;
  viewport: {
    width: number;
    height: number;
    scrollY: number;
    scrollHeight: number;
  };
  headings: string[];
  alerts: string[];
  textBlocks: string[];
  matrixGroups: MatrixGroup[];
  elements: DistilledElement[];
  hasLoginForm: boolean;
  blockers: BlockerSignals;
  fingerprint: string;
  capturedAt: number;
}

export const DISTILL_PAGE_SCRIPT = `(() => {
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const trunc = (s, n = 120) => {
    const c = clean(s);
    return c.length > n ? c.slice(0, n - 1) + '…' : c;
  };

  function getDocWin(el) {
    return (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const win = getDocWin(el);
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    return true;
  }

  // Collect elements across main document, open shadow roots, and same-origin iframes
  function collectAllEntries(root, offsetX = 0, offsetY = 0, out = []) {
    const walker = (root.ownerDocument || document).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      out.push({ node, offsetX, offsetY });
      if (node.shadowRoot) {
        collectAllEntries(node.shadowRoot, offsetX, offsetY, out);
      }
      if (node.tagName === 'IFRAME' && isVisible(node)) {
        try {
          const iDoc = node.contentDocument;
          if (iDoc && iDoc.documentElement) {
            const ir = node.getBoundingClientRect();
            collectAllEntries(iDoc.documentElement, offsetX + ir.left, offsetY + ir.top, out);
          }
        } catch {
          // Cross-origin iframe — skip cleanly
        }
      }
      node = walker.nextNode();
    }
    return out;
  }

  const allEntries = collectAllEntries(document.documentElement);
  for (const entry of allEntries) {
    if (entry.node.hasAttribute && entry.node.hasAttribute('data-kora-id')) {
      entry.node.removeAttribute('data-kora-id');
    }
  }

  const standardSelector = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="radio"]',
    '[role="checkbox"]',
    '[role="combobox"]',
    '[role="listbox"]',
    '[role="option"]',
    '[role="slider"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[contenteditable="true"]',
    '[draggable="true"]',
    '[data-draggable="true"]',
    '[tabindex]:not([tabindex="-1"])',
    '[onclick]'
  ].join(',');

  function findHiddenLabelInput(labelEl) {
    if (!labelEl || labelEl.tagName !== 'LABEL') return null;
    const doc = labelEl.ownerDocument || document;
    let target = null;
    const forId = labelEl.getAttribute('for');
    if (forId) {
      target = doc.getElementById(forId);
    }
    if (!target) {
      target = labelEl.querySelector('input[type="radio"], input[type="checkbox"]');
    }
    if (!target || (target.type !== 'radio' && target.type !== 'checkbox')) return null;
    if (isVisible(target)) return null; // Visible input is tagged directly
    return target;
  }

  function hasTaggedAncestor(el) {
    let cur = el.parentElement;
    while (cur) {
      if (cur.hasAttribute && cur.hasAttribute('data-kora-candidate')) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function resolveLabel(el) {
    const doc = el.ownerDocument || document;
    const aria = el.getAttribute('aria-label');
    if (aria) return trunc(aria, 100);
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const texts = labelledBy
        .split(/\\s+/)
        .map((id) => doc.getElementById(id)?.innerText || '')
        .filter(Boolean)
        .join(' ');
      if (texts) return trunc(texts, 100);
    }
    if (el.id) {
      const lbl = doc.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lbl && lbl.innerText) return trunc(lbl.innerText, 100);
    }
    const parentLabel = el.closest('label');
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll('input,select,textarea').forEach((c) => c.remove());
      if (clean(clone.textContent)) return trunc(clone.textContent, 100);
    }
    if (el.tagName === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'submit' || t === 'button' || t === 'reset') {
        if (el.value) return trunc(el.value, 80);
      }
      if (el.placeholder) return trunc(el.placeholder, 80);
      if (el.name) return trunc(el.name, 60);
    }
    if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      if (el.placeholder) return trunc(el.placeholder, 80);
      if (el.getAttribute('name')) return trunc(el.getAttribute('name'), 60);
    }
    const inner = clean(el.innerText || el.textContent || '');
    if (inner) return trunc(inner, 100);
    if (el.title) return trunc(el.title, 80);
    const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt');
    if (imgAlt) return trunc(imgAlt, 80);
    return el.getAttribute('name') || el.tagName.toLowerCase();
  }

  function resolveQuestionContext(el) {
    const fieldset = el.closest('fieldset');
    if (fieldset) {
      const legend = fieldset.querySelector('legend');
      if (legend && clean(legend.innerText)) return trunc(legend.innerText, 120);
    }
    const qContainer = el.closest('[data-question], .question, .survey-question, [role="group"], [role="radiogroup"]');
    if (qContainer) {
      const aria = qContainer.getAttribute('aria-label');
      if (aria) return trunc(aria, 120);
      const heading = qContainer.querySelector('h1,h2,h3,h4,legend,.question-title,.question-text,label,p');
      if (heading && heading !== el && !el.contains(heading) && clean(heading.innerText)) {
        return trunc(heading.innerText, 120);
      }
    }
    return undefined;
  }

  function classifyInteractive(el) {
    if (!el.matches || !isVisible(el)) return null;
    if (el.matches(standardSelector)) return { mode: 'standard' };
    const hiddenInput = findHiddenLabelInput(el);
    if (hiddenInput) return { mode: 'hidden-label', hiddenInput };

    const tag = el.tagName;
    if (tag === 'DIV' || tag === 'SPAN' || tag === 'LI' || tag === 'ARTICLE' || tag === 'SECTION' || tag === 'P' || tag === 'A') {
      const win = getDocWin(el);
      const style = win.getComputedStyle(el);
      if (style.cursor !== 'pointer') return null;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 16 || r.width > window.innerWidth * 0.96 || r.height > 380) {
        return null;
      }
      if (hasTaggedAncestor(el)) return null;
      if (el.querySelector('a,button,input,select,textarea,[role="button"],[role="radio"],[role="checkbox"]')) {
        return null;
      }
      const txt = clean(el.innerText || el.getAttribute('aria-label') || '');
      if (!txt || txt.length > 140) return null;
      return { mode: 'pointer-clickable' };
    }
    return null;
  }

  // Pass 1: gather candidate interactive entries
  const rawCandidates = [];
  for (const entry of allEntries) {
    const kind = classifyInteractive(entry.node);
    if (!kind) continue;
    entry.node.setAttribute('data-kora-candidate', '1');
    const r = entry.node.getBoundingClientRect();
    const absTop = r.top + entry.offsetY;
    const absBottom = r.bottom + entry.offsetY;
    const inViewport = absBottom >= 0 && absTop <= window.innerHeight;
    const tag = entry.node.tagName.toLowerCase();
    const isFormOrAction = tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'button' || kind.mode === 'hidden-label';
    rawCandidates.push({
      ...entry,
      kind,
      priority: (isFormOrAction ? 2 : 0) + (inViewport ? 1 : 0)
    });
  }

  for (const c of rawCandidates) {
    c.node.removeAttribute('data-kora-candidate');
  }

  // Cap at 160 elements to keep huge pages compact while prioritizing forms & viewport controls
  let selectedCandidates = rawCandidates;
  if (rawCandidates.length > 160) {
    const sortedByPrio = [...rawCandidates].sort((a, b) => b.priority - a.priority);
    const keepSet = new Set(sortedByPrio.slice(0, 160));
    selectedCandidates = rawCandidates.filter((c) => keepSet.has(c));
  }

  const elements = [];
  const nodeToId = new WeakMap();
  let nextId = 1;

  for (const item of selectedCandidates) {
    const node = item.node;
    const tag = node.tagName.toLowerCase();
    const id = nextId++;
    node.setAttribute('data-kora-id', String(id));
    nodeToId.set(node, id);

    const rect = node.getBoundingClientRect();
    let type = tag === 'input' ? (node.getAttribute('type') || 'text').toLowerCase() : undefined;
    const role = node.getAttribute('role') || (item.kind.mode === 'pointer-clickable' ? 'button' : undefined);
    const label = resolveLabel(node);
    const questionContext = resolveQuestionContext(node);

    let value = undefined;
    let checked = undefined;
    let options = undefined;

    if (item.kind.mode === 'hidden-label' && item.kind.hiddenInput) {
      type = item.kind.hiddenInput.type;
      checked = Boolean(item.kind.hiddenInput.checked);
    } else if (tag === 'input') {
      if (type === 'checkbox' || type === 'radio') {
        checked = Boolean(node.checked);
      } else if (type === 'password') {
        value = node.value ? '••••••' : '';
      } else {
        value = typeof node.value === 'string' ? trunc(node.value, 80) : undefined;
      }
    } else if (tag === 'textarea') {
      value = trunc(node.value || '', 100);
    } else if (tag === 'select') {
      const selectedOpt = node.options?.[node.selectedIndex];
      value = selectedOpt ? trunc(selectedOpt.text || selectedOpt.value, 60) : '';
      options = Array.from(node.options || []).slice(0, 20).map((o) => trunc(o.text || o.value, 45));
    } else if (node.isContentEditable) {
      value = trunc(node.innerText || '', 80);
    } else if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      const ariaChecked = node.getAttribute('aria-checked');
      if (ariaChecked === 'true' || ariaChecked === 'false') {
        checked = ariaChecked === 'true';
      }
    }

    const draggable =
      node.getAttribute('draggable') === 'true' ||
      node.getAttribute('data-draggable') === 'true' ||
      undefined;

    elements.push({
      id,
      tag,
      role,
      type,
      label,
      value,
      checked,
      placeholder: node.getAttribute('placeholder') ? trunc(node.getAttribute('placeholder'), 60) : undefined,
      options,
      min: node.getAttribute('min') || undefined,
      max: node.getAttribute('max') || undefined,
      step: node.getAttribute('step') || undefined,
      draggable,
      disabled: Boolean(node.disabled || node.getAttribute('aria-disabled') === 'true') || undefined,
      questionContext: questionContext && questionContext !== label ? questionContext : undefined,
      rect: {
        x: Math.round(item.offsetX + rect.left + rect.width / 2),
        y: Math.round(item.offsetY + rect.top + rect.height / 2),
        w: Math.round(rect.width),
        h: Math.round(rect.height)
      }
    });
  }

  // Detect matrix/Likert tables and group them compactly
  const matrixGroups = [];
  for (const table of document.querySelectorAll('table')) {
    if (!isVisible(table)) continue;
    const rows = Array.from(table.querySelectorAll('tbody tr, tr'));
    const headerRow = table.querySelector('thead tr') || rows[0];
    const headerCells = headerRow ? Array.from(headerRow.querySelectorAll('th,td')).map((c) => trunc(c.innerText, 30)) : [];
    const matrixRows = [];
    for (const r of rows) {
      if (r === headerRow && r.querySelectorAll('input[type="radio"],input[type="checkbox"]').length === 0) continue;
      const inputs = Array.from(r.querySelectorAll('input[type="radio"],input[type="checkbox"]'));
      if (inputs.length >= 2) {
        const optionIds = inputs.map((inp) => nodeToId.get(inp)).filter(Boolean);
        if (optionIds.length >= 2) {
          const rowLabelCell = r.querySelector('th, td:first-child');
          const rowLabel = trunc(rowLabelCell?.innerText || 'Rij', 70);
          matrixRows.push({ label: rowLabel, optionIds });
          for (const oid of optionIds) {
            const elObj = elements.find((e) => e.id === oid);
            if (elObj) elObj.inMatrix = true;
          }
        }
      }
    }
    if (matrixRows.length > 0) {
      const cap = table.querySelector('caption')?.innerText || table.getAttribute('aria-label') || 'Matrix';
      matrixGroups.push({
        title: trunc(cap, 80),
        columns: headerCells.slice(1).filter(Boolean),
        rows: matrixRows
      });
    }
  }

  // Headings
  const headings = Array.from(document.querySelectorAll('h1,h2,h3,legend'))
    .filter(isVisible)
    .map((h) => trunc(h.innerText, 90))
    .filter(Boolean)
    .slice(0, 12);

  // Alerts / errors
  const alerts = Array.from(document.querySelectorAll('[role="alert"], .error, .alert, .invalid-feedback, [aria-invalid="true"]'))
    .filter(isVisible)
    .map((a) => trunc(a.innerText || a.getAttribute('aria-errormessage') || '', 120))
    .filter(Boolean)
    .slice(0, 8);

  // Visible non-interactive prompt text blocks (for survey questions/instructions)
  const textBlocks = [];
  const seenText = new Set(headings);
  for (const el of document.querySelectorAll('p, .question-text, .survey-intro, [data-question-text]')) {
    if (!isVisible(el)) continue;
    const t = trunc(el.innerText, 180);
    if (t && t.length >= 4 && !seenText.has(t)) {
      seenText.add(t);
      textBlocks.push(t);
      if (textBlocks.length >= 16) break;
    }
  }

  // Login form signal for Vault prompting
  const hasPasswordInput = elements.some((e) => e.tag === 'input' && e.type === 'password');
  const hasEmailOrUserInput = elements.some(
    (e) =>
      e.tag === 'input' &&
      (e.type === 'email' ||
        /e-?mail|user(name)?|gebruikersnaam|inlog/i.test((e.label || '') + ' ' + (e.placeholder || '')))
  );
  const hasLoginCue =
    /log\s*in|sign\s*in|inloggen|aanmelden|wachtwoord/i.test(headings.join(' ')) ||
    elements.some(
      (e) =>
        (e.tag === 'button' || e.role === 'button' || e.type === 'submit') &&
        /log\s*in|sign\s*in|inloggen|aanmelden/i.test(e.label || '')
    );
  const hasLoginForm = hasPasswordInput || (hasEmailOrUserInput && hasLoginCue);

  // Blocker heuristics (ignore invisible reCAPTCHA v3 badges!)
  const bodyText = (document.body?.innerText || '').toLowerCase();
  const reasons = [];
  let captchaDetected = false;
  let twoFactorDetected = false;
  let paymentFormDetected = false;

  const isInvisibleRecaptcha = (el) => {
    if (!el) return false;
    if (el.closest('.grecaptcha-badge')) return true;
    if (el.getAttribute('data-size') === 'invisible') return true;
    const src = (el.getAttribute('src') || '').toLowerCase();
    if (src.includes('size=invisible') || (src.includes('recaptcha/api2/anchor') && src.includes('badge='))) {
      return true;
    }
    return false;
  };

  const captchaCandidates = Array.from(
    document.querySelectorAll(
      '.g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/api2/anchor"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]'
    )
  ).filter((el) => isVisible(el) && !isInvisibleRecaptcha(el));

  if (captchaCandidates.length > 0) {
    captchaDetected = true;
    reasons.push('Zichtbare CAPTCHA widget gedetecteerd');
  } else if (/verify you are human|ik ben geen robot|bevestig dat u een mens bent|solve.*captcha|checking your browser|just a moment\\.\\.\\./i.test(bodyText)) {
    captchaDetected = true;
    reasons.push('Menselijke verificatie / CAPTCHA tekst gedetecteerd');
  }

  if (/two-factor|2fa|tweestapsverificatie|authenticatiecode|verification code|one-time password|sms-code|otp/i.test(bodyText)) {
    const hasCodeInput = elements.some((e) => e.tag === 'input' && /code|otp|token|pin/i.test((e.label || '') + (e.placeholder || '')));
    if (hasCodeInput) {
      twoFactorDetected = true;
      reasons.push('2FA / verificatiecode invoer gedetecteerd');
    }
  }

  const cardEl = document.querySelector('iframe[src*="stripe"], iframe[src*="adyen"], input[autocomplete="cc-number"]');
  if (cardEl && isVisible(cardEl)) {
    paymentFormDetected = true;
    reasons.push('Betaalformulier gedetecteerd');
  }

  // Full-page fingerprint including scroll and ALL elements (prevents false loop triggers!)
  const fingerprintParts = [
    location.href,
    String(Math.round(window.scrollY / 50)),
    headings.slice(0, 6).join('|'),
    alerts.join('|'),
    textBlocks.slice(0, 8).join('|'),
    elements
      .map((e) => e.id + ':' + e.tag + ':' + e.label + ':' + (e.value || '') + ':' + (e.checked ?? '') + ':' + (e.disabled ?? ''))
      .join(';')
  ];
  const fpStr = fingerprintParts.join('||');
  let hash = 0;
  for (let i = 0; i < fpStr.length; i++) {
    hash = ((hash << 5) - hash + fpStr.charCodeAt(i)) | 0;
  }

  return {
    url: location.href,
    title: trunc(document.title, 80),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollY: Math.round(window.scrollY),
      scrollHeight: Math.round(document.documentElement.scrollHeight)
    },
    headings,
    alerts,
    textBlocks,
    matrixGroups,
    elements,
    hasLoginForm,
    blockers: {
      captchaDetected,
      twoFactorDetected,
      paymentFormDetected,
      reasons
    },
    fingerprint: String(hash),
    capturedAt: Date.now()
  };
})()`;

export const SOM_OVERLAY_SCRIPT = `(() => {
  const existing = document.getElementById('__kora_som_overlay');
  if (existing) existing.remove();
  const root = document.createElement('div');
  root.id = '__kora_som_overlay';
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
  document.querySelectorAll('[data-kora-id]').forEach((el) => {
    const id = el.getAttribute('data-kora-id');
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    if (r.bottom < 0 || r.top > window.innerHeight) return;
    const tag = document.createElement('div');
    tag.textContent = id;
    tag.style.cssText =
      'position:fixed;' +
      'left:' + Math.max(0, Math.round(r.left)) + 'px;' +
      'top:' + Math.max(0, Math.round(r.top)) + 'px;' +
      'background:#111827;color:#fff;font:bold 11px/1 monospace;' +
      'padding:2px 4px;border-radius:3px;border:1px solid #10b981;opacity:0.92;';
    root.appendChild(tag);
  });
  document.documentElement.appendChild(root);
})()`;

export const REMOVE_SOM_OVERLAY_SCRIPT = `(() => {
  const existing = document.getElementById('__kora_som_overlay');
  if (existing) existing.remove();
})()`;

function formatElementLine(el: DistilledElement): string {
  const kind = el.type ? `${el.tag}[${el.type}]` : el.role ? `${el.tag}[role=${el.role}]` : el.tag;
  const ctxPrefix = el.questionContext ? `${el.questionContext} -> ` : '';
  const parts: string[] = [`[${el.id}] ${kind} "${ctxPrefix}${el.label}"`];

  if (typeof el.checked === 'boolean') {
    parts.push(el.checked ? '(checked)' : '(unchecked)');
  }
  if (el.value !== undefined && el.value !== '') {
    parts.push(`val="${el.value}"`);
  }
  if (el.min !== undefined || el.max !== undefined) {
    parts.push(`range=${el.min ?? 0}..${el.max ?? 100}`);
  }
  if (el.options && el.options.length > 0) {
    parts.push(`opts=[${el.options.join(' | ')}]`);
  }
  if (el.draggable) {
    parts.push('(draggable)');
  }
  if (el.disabled) {
    parts.push('(disabled)');
  }
  return parts.join(' ');
}

export function formatDomSnapshot(
  snapshot: DomSnapshot,
  mode: 'compact' | 'full_text' = 'compact'
): string {
  const lines: string[] = [];
  lines.push(
    `[PAGE] ${snapshot.title || '(geen titel)'} | ${snapshot.url} | scroll ${snapshot.viewport.scrollY}/${snapshot.viewport.scrollHeight} (vp ${snapshot.viewport.width}x${snapshot.viewport.height})`
  );

  if (snapshot.blockers.captchaDetected || snapshot.blockers.twoFactorDetected || snapshot.blockers.paymentFormDetected) {
    lines.push(`[BLOCKER] ${snapshot.blockers.reasons.join('; ')}`);
  }

  if (snapshot.headings.length > 0) {
    lines.push(`[HEADINGS] ${snapshot.headings.join(' > ')}`);
  }

  if (snapshot.alerts.length > 0) {
    lines.push(`[ALERTS] ${snapshot.alerts.join(' | ')}`);
  }

  const maxTextBlocks = mode === 'full_text' ? snapshot.textBlocks.length : 6;
  if (snapshot.textBlocks.length > 0 && maxTextBlocks > 0) {
    lines.push(`[TEXT] ${snapshot.textBlocks.slice(0, maxTextBlocks).join(' / ')}`);
  }

  for (const matrix of snapshot.matrixGroups) {
    lines.push(`[MATRIX: ${matrix.title}] cols: ${matrix.columns.join(' | ')}`);
    for (const row of matrix.rows) {
      lines.push(`  - ${row.label}: [${row.optionIds.join(', ')}]`);
    }
  }

  lines.push('[ELEMENTS]');
  const flatElements = snapshot.elements.filter((el) => !el.inMatrix);
  for (const el of flatElements) {
    lines.push(formatElementLine(el));
  }

  return lines.join('\n');
}

export function computeSnapshotDiff(
  prev: DomSnapshot | null,
  next: DomSnapshot
): { isDiff: boolean; text: string } {
  if (!prev || prev.url !== next.url) {
    return { isDiff: false, text: formatDomSnapshot(next) };
  }

  const keyOf = (e: DistilledElement) =>
    `${e.tag}|${e.type ?? ''}|${e.role ?? ''}|${e.label}|${e.questionContext ?? ''}`;

  const prevMap = new Map<string, DistilledElement>();
  for (const e of prev.elements) {
    prevMap.set(keyOf(e), e);
  }

  const nextMap = new Map<string, DistilledElement>();
  for (const e of next.elements) {
    nextMap.set(keyOf(e), e);
  }

  let unchanged = 0;
  const changed: DistilledElement[] = [];
  const added: DistilledElement[] = [];

  for (const e of next.elements) {
    const k = keyOf(e);
    const old = prevMap.get(k);
    if (!old) {
      added.push(e);
    } else if (
      old.value !== e.value ||
      old.checked !== e.checked ||
      old.disabled !== e.disabled ||
      old.id !== e.id
    ) {
      changed.push(e);
    } else {
      unchanged++;
    }
  }

  const removed: DistilledElement[] = [];
  for (const e of prev.elements) {
    if (!nextMap.has(keyOf(e))) {
      removed.push(e);
    }
  }

  const totalMax = Math.max(prev.elements.length, next.elements.length, 1);
  const overlapRatio = (unchanged + changed.length) / totalMax;
  const deltaSize = changed.length + added.length + removed.length;

  if (overlapRatio < 0.55 || deltaSize > 28) {
    return { isDiff: false, text: formatDomSnapshot(next) };
  }

  const lines: string[] = [];
  lines.push(
    `[PAGE DIFF] ${next.url} | scroll ${next.viewport.scrollY}/${next.viewport.scrollHeight} (${unchanged} elementen ongewijzigd)`
  );

  if (next.blockers.captchaDetected || next.blockers.twoFactorDetected || next.blockers.paymentFormDetected) {
    lines.push(`[BLOCKER] ${next.blockers.reasons.join('; ')}`);
  }

  if (JSON.stringify(prev.alerts) !== JSON.stringify(next.alerts) && next.alerts.length > 0) {
    lines.push(`[ALERTS] ${next.alerts.join(' | ')}`);
  }

  if (changed.length > 0) {
    lines.push('[CHANGED]');
    for (const el of changed) {
      lines.push(formatElementLine(el));
    }
  }
  if (added.length > 0) {
    lines.push('[ADDED]');
    for (const el of added) {
      lines.push(formatElementLine(el));
    }
  }
  if (removed.length > 0) {
    lines.push(`[REMOVED] ${removed.map((r) => `[${r.id}] "${r.label}"`).join(', ')}`);
  }
  if (changed.length === 0 && added.length === 0 && removed.length === 0) {
    lines.push('(geen DOM-wijzigingen ten opzichte van vorige stap)');
  }

  return { isDiff: true, text: lines.join('\n') };
}
