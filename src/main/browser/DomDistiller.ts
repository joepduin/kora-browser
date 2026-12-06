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
  selected?: boolean;
  region?: 'dialog' | 'nav' | 'header' | 'footer' | 'main';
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

  function findClosestCrossShadow(el, selector) {
    let cur = el;
    while (cur) {
      if (cur.nodeType === 1 && cur.closest) {
        const hit = cur.closest(selector);
        if (hit) return hit;
      }
      const root = cur.getRootNode ? cur.getRootNode() : null;
      cur = root && root.host ? root.host : null;
    }
    return null;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const win = getDocWin(el);
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    if (
      style.clip === 'rect(0px, 0px, 0px, 0px)' ||
      style.clip === 'rect(0, 0, 0, 0)' ||
      style.clipPath === 'inset(50%)' ||
      style.clipPath === 'inset(100%)'
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    if (rect.right + (win.scrollX || 0) <= 0) return false;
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

  function findHiddenInputInside(el) {
    if (!el || el.tagName === 'INPUT' || !el.querySelectorAll) return null;
    const inputs = el.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    if (inputs.length !== 1) return null;
    if (isVisible(inputs[0])) return null;
    return inputs[0];
  }

  function hasTaggedAncestor(el) {
    let cur = el.parentElement;
    while (cur) {
      if (cur.hasAttribute && cur.hasAttribute('data-kora-candidate')) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function resolveRegion(el) {
    if (findClosestCrossShadow(el, '[role="dialog"], [aria-modal="true"], dialog')) return 'dialog';
    if (findClosestCrossShadow(el, 'nav, [role="navigation"]')) return 'nav';
    if (findClosestCrossShadow(el, 'header, [role="banner"]')) return 'header';
    if (findClosestCrossShadow(el, 'footer, [role="contentinfo"]')) return 'footer';
    if (findClosestCrossShadow(el, 'main, [role="main"]')) return 'main';
    return undefined;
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
      if (t === 'radio' || t === 'checkbox') {
        const nextSib = el.nextElementSibling;
        if (nextSib && !nextSib.querySelector('input,select,textarea')) {
          const sibTxt = clean(nextSib.innerText || nextSib.textContent || '');
          if (sibTxt && sibTxt.length <= 100) return trunc(sibTxt, 100);
        }
        const parent = el.parentElement;
        if (parent && parent.querySelectorAll('input[type="radio"],input[type="checkbox"]').length <= 1) {
          const clone = parent.cloneNode(true);
          clone.querySelectorAll('input,select,textarea,script,style').forEach((c) => c.remove());
          const pTxt = clean(clone.textContent || '');
          if (pTxt && pTxt.length <= 120) return trunc(pTxt, 100);
        }
        const td = el.closest('td');
        const tr = td ? td.closest('tr') : null;
        if (td && tr) {
          const rowInputs = tr.querySelectorAll('input[type="radio"],input[type="checkbox"]');
          if (rowInputs.length === 1) {
            const sibCells = Array.from(tr.querySelectorAll('th,td'))
              .filter((c) => c !== td)
              .map((c) => clean(c.innerText || c.textContent || ''))
              .filter(Boolean)
              .join(' ');
            if (sibCells && sibCells.length <= 120) return trunc(sibCells, 100);
          } else if (rowInputs.length >= 2) {
            const tbl = tr.closest('table');
            const hdrRow = tbl ? (tbl.querySelector('thead tr') || tbl.querySelector('tr')) : null;
            const hdrCells = hdrRow ? Array.from(hdrRow.querySelectorAll('th,td')) : [];
            const hdrCell = hdrCells[td.cellIndex];
            const hTxt = hdrCell ? clean(hdrCell.innerText || hdrCell.textContent || '') : '';
            if (hTxt) return trunc(hTxt, 80);
          }
        }
        if (el.value && el.value.toLowerCase() !== 'on') return trunc(el.value, 80);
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
    const svgTitle = clean(el.querySelector('svg title')?.textContent || '');
    if (svgTitle) return trunc(svgTitle, 80);
    const tip = clean(el.getAttribute('data-tooltip') || el.getAttribute('data-testid') || '');
    if (tip) return trunc(tip, 80);
    return el.getAttribute('name') || el.tagName.toLowerCase();
  }

  const GENERIC_ACTION_REGEX = /^(start|open|select|selecteer|continue|next|volgende|verder|doorgaan|klik|click|take|go|bekijk|kies|accept|accepteren|close|sluiten|ok|ja|nee|yes|no|submit|verstuur)$/i;

  function resolveQuestionContext(el, label, role, isPointerClickable) {
    const fieldset = findClosestCrossShadow(el, 'fieldset');
    if (fieldset) {
      const legend = fieldset.querySelector('legend');
      if (legend && clean(legend.innerText)) return trunc(legend.innerText, 140);
    }
    const qContainer = findClosestCrossShadow(
      el,
      '[data-question], .question, .survey-question, [class*="question-container" i], [class*="question-block" i], [class*="question-wrapper" i], [class*="cf-question" i], [class*="QuestionOuter" i], [role="group"], [role="radiogroup"]'
    );
    if (qContainer) {
      const aria = qContainer.getAttribute('aria-label');
      if (aria) return trunc(aria, 140);
      const headingsInContainer = qContainer.querySelectorAll(
        'h1,h2,h3,h4,h5,h6,legend,[role="heading"],[class*="question-title" i],[class*="question-text" i],[class*="questiontext" i],[class*="qtext" i],[class*="q-text" i],[class*="q-title" i],[class*="q-prompt" i],[class*="question__text" i],[class*="question__title" i],[data-question-text],p'
      );
      for (const h of headingsInContainer) {
        if (
          h === el ||
          el.contains(h) ||
          h.contains(el) ||
          h.hasAttribute('data-kora-candidate') ||
          h.hasAttribute('data-kora-id') ||
          !isVisible(h)
        ) {
          continue;
        }
        const hTxt = clean(h.innerText || '');
        if (hTxt) return trunc(hTxt, 140);
      }
    }

    const tag = el.tagName.toLowerCase();
    const isAction =
      tag === 'button' ||
      tag === 'a' ||
      role === 'button' ||
      role === 'link' ||
      isPointerClickable ||
      (tag === 'input' && (el.type === 'submit' || el.type === 'button'));

    if (isAction && GENERIC_ACTION_REGEX.test(clean(label))) {
      const container = findClosestCrossShadow(
        el,
        'article, tr, [role="dialog"], [aria-modal="true"], dialog, [class*="card"], [class*="survey"], [class*="item"], section'
      );
      if (container && container !== el) {
        const titleEls = container.querySelectorAll(
          'h1, h2, h3, h4, h5, [class*="title"], [class*="heading"], strong, td:first-child, th:first-child, p'
        );
        for (const tEl of titleEls) {
          if (tEl === el || el.contains(tEl) || tEl.contains(el)) continue;
          const txt = clean(tEl.innerText || '');
          if (txt && txt.length >= 2 && txt !== clean(label)) {
            return trunc(txt, 80);
          }
        }
        const aria = clean(container.getAttribute('aria-label') || '');
        if (aria && aria !== clean(label)) {
          return trunc(aria, 80);
        }
      }
    }
    return undefined;
  }

  function classifyInteractive(el) {
    if (!el.matches || !isVisible(el)) return null;
    if (el.matches(standardSelector)) {
      return {
        mode: 'standard',
        hiddenInput: el.tagName !== 'INPUT' ? findHiddenInputInside(el) : null
      };
    }
    const hiddenInput = findHiddenLabelInput(el);
    if (hiddenInput) return { mode: 'hidden-label', hiddenInput };

    const tag = el.tagName;
    if (
      tag === 'DIV' ||
      tag === 'SPAN' ||
      tag === 'LI' ||
      tag === 'TD' ||
      tag === 'LABEL' ||
      tag === 'ARTICLE' ||
      tag === 'SECTION' ||
      tag === 'P' ||
      tag === 'A'
    ) {
      const win = getDocWin(el);
      const style = win.getComputedStyle(el);
      if (style.cursor !== 'pointer') return null;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 12 || r.width > window.innerWidth * 0.96 || r.height > 380) {
        return null;
      }
      if (hasTaggedAncestor(el)) return null;
      const hasVisibleInteractiveChild = Array.from(
        el.querySelectorAll('a,button,input:not([type="hidden"]),select,textarea,[role="button"],[role="radio"],[role="checkbox"]')
      ).some(isVisible);
      if (hasVisibleInteractiveChild) {
        return null;
      }
      const txt = clean(el.innerText || el.getAttribute('aria-label') || '');
      if (!txt || txt.length > 140) return null;
      const wrappedHidden = findHiddenInputInside(el);
      if (wrappedHidden) {
        return { mode: 'hidden-label', hiddenInput: wrappedHidden };
      }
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
    const roleAttr = entry.node.getAttribute('role') || '';
    const region = resolveRegion(entry.node);
    const isFormOrAction =
      tag === 'input' ||
      tag === 'select' ||
      tag === 'textarea' ||
      tag === 'button' ||
      roleAttr === 'button' ||
      kind.mode === 'hidden-label' ||
      Boolean(kind.hiddenInput);
    const priority =
      (region === 'dialog' ? 4 : 0) +
      (isFormOrAction ? 2 : 0) +
      (inViewport ? 1 : 0) +
      (region === 'nav' || region === 'footer' ? -1 : 0);

    rawCandidates.push({
      ...entry,
      kind,
      region,
      priority,
    });
  }

  for (const c of rawCandidates) {
    c.node.removeAttribute('data-kora-candidate');
  }

  // Cap at 160 elements while prioritizing dialogs, forms & viewport controls over nav/footer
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
    const questionContext = resolveQuestionContext(
      node,
      label,
      role,
      item.kind.mode === 'pointer-clickable'
    );

    let value = undefined;
    let checked = undefined;
    let options = undefined;

    if (item.kind.hiddenInput) {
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

    const cls = typeof node.className === 'string' ? node.className : '';
    const hasSelectedClass =
      item.region !== 'nav' &&
      item.region !== 'header' &&
      item.region !== 'footer' &&
      /\\b(is-selected|selected|is-checked|checked|answer-selected|option-selected|active-answer)\\b/i.test(cls);

    const selected =
      node.getAttribute('aria-selected') === 'true' ||
      node.getAttribute('aria-pressed') === 'true' ||
      node.getAttribute('data-selected') === 'true' ||
      node.getAttribute('aria-current') === 'true' ||
      node.getAttribute('aria-current') === 'page' ||
      hasSelectedClass ||
      undefined;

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
      selected,
      region: item.region,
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

  // Detect matrix/Likert tables across document, shadow DOM, and same-origin iframes
  const matrixGroups = [];
  const matrixTables = new WeakSet();
  for (const entry of allEntries) {
    const table = entry.node;
    if (table.tagName !== 'TABLE' || !isVisible(table)) continue;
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
      matrixTables.add(table);
      const cap = table.querySelector('caption')?.innerText || table.getAttribute('aria-label') || 'Matrix';
      matrixGroups.push({
        title: trunc(cap, 80),
        columns: headerCells.slice(1).filter(Boolean),
        rows: matrixRows
      });
    }
  }

  // Headings across document, shadow DOM, and same-origin iframes
  const headings = [];
  const seenHeadings = new Set();
  for (const entry of allEntries) {
    const h = entry.node;
    if (!h.matches || !h.matches('h1,h2,h3,h4,h5,h6,legend,[role="heading"]') || !isVisible(h)) continue;
    const t = trunc(h.innerText || h.textContent || '', 200);
    if (t && !seenHeadings.has(t)) {
      seenHeadings.add(t);
      headings.push(t);
      if (headings.length >= 16) break;
    }
  }

  // Alerts / errors across document, shadow DOM, and same-origin iframes
  const alerts = [];
  const seenAlerts = new Set();
  for (const entry of allEntries) {
    const a = entry.node;
    if (
      !a.matches ||
      !a.matches('[role="alert"], .error, .alert, .invalid-feedback, [aria-invalid="true"], [class*="error-msg" i], [class*="validation" i]') ||
      !isVisible(a)
    ) {
      continue;
    }
    const t = trunc(a.innerText || a.getAttribute('aria-errormessage') || '', 180);
    if (t && !seenAlerts.has(t)) {
      seenAlerts.add(t);
      alerts.push(t);
      if (alerts.length >= 8) break;
    }
  }

  // Universal visible prompt/question text walker (catches DIV/SPAN/TD prompts in any survey engine)
  const textBlocks = [];
  const seenText = new Set([...headings, ...alerts]);
  const SKIP_TEXT_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME',
    'HEAD', 'META', 'LINK', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION',
    'BUTTON', 'IMG', 'VIDEO', 'AUDIO', 'OBJECT', 'EMBED'
  ]);
  const BLOCK_DISPLAY = new Set([
    'block', 'flex', 'grid', 'table', 'table-row', 'table-cell',
    'table-caption', 'list-item', 'flow-root'
  ]);
  const isChrome = (el) => {
    if (!el || !el.matches) return false;
    if (el.matches('nav,footer,[role="navigation"],[role="contentinfo"]')) return true;
    if (el.matches('header,[role="banner"]') && !el.closest('main,form,article,section,[role="main"],[role="dialog"]')) {
      return true;
    }
    return false;
  };
  let segParts = [];
  const flushSegment = () => {
    if (segParts.length === 0) return;
    const rawSeg = segParts.join('');
    segParts = [];
    const t = trunc(rawSeg, 320);
    if (t && t.length >= 4 && !seenText.has(t) && textBlocks.length < 30) {
      seenText.add(t);
      textBlocks.push(t);
    }
  };
  const walkTextBlocks = (node) => {
    if (!node || textBlocks.length >= 30) return;
    if (node.nodeType === 3) {
      const val = node.nodeValue || '';
      if (/\\S/.test(val)) segParts.push(val);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName;
    if (tag === 'BR') {
      flushSegment();
      return;
    }
    if (node.id === '__kora_cursor_root' || node.id === '__kora_som_overlay') return;
    if (tag === 'IFRAME') {
      if (isVisible(node)) {
        flushSegment();
        try {
          const iBody = node.contentDocument && (node.contentDocument.body || node.contentDocument.documentElement);
          if (iBody) walkTextBlocks(iBody);
        } catch {}
        flushSegment();
      }
      return;
    }
    if (SKIP_TEXT_TAGS.has(tag)) {
      flushSegment();
      return;
    }
    if (!isVisible(node) || isChrome(node)) return;
    if (matrixTables.has(node)) {
      const cap = node.querySelector(':scope > caption');
      if (cap && isVisible(cap)) walkTextBlocks(cap);
      flushSegment();
      return;
    }
    if (tag === 'LABEL') {
      if (node.hasAttribute('data-kora-id') || node.querySelector('[data-kora-id]')) {
        flushSegment();
        return;
      }
      const forId = node.getAttribute('for');
      if (forId) {
        const doc = node.ownerDocument || document;
        const targetCtrl = doc.getElementById(forId);
        if (targetCtrl && targetCtrl.hasAttribute && targetCtrl.hasAttribute('data-kora-id')) {
          flushSegment();
          return;
        }
      }
    }
    if (node.hasAttribute('data-kora-id') && !node.querySelector('[data-kora-id]')) {
      flushSegment();
      return;
    }

    const win = getDocWin(node);
    const disp = win.getComputedStyle(node).display;
    const isBlock =
      BLOCK_DISPLAY.has(disp) ||
      /^(P|DIV|LI|TR|TD|TH|H[1-6]|LEGEND|BLOCKQUOTE|DT|DD|FIGCAPTION|SECTION|ARTICLE|MAIN|FORM|FIELDSET)$/.test(tag);

    if (isBlock) flushSegment();
    if (node.shadowRoot) {
      for (const ch of node.shadowRoot.childNodes) {
        if (textBlocks.length >= 30) break;
        walkTextBlocks(ch);
      }
    }
    for (const ch of node.childNodes) {
      if (textBlocks.length >= 30) break;
      walkTextBlocks(ch);
    }
    if (isBlock) flushSegment();
  };
  walkTextBlocks(document.body || document.documentElement);
  flushSegment();

  // Tightened Login form signal for Vault prompting (avoids footer newsletter false-positives)
  const hasPasswordInput = elements.some((e) => e.tag === 'input' && e.type === 'password');
  const isLoginEmailNode = (node) => {
    if (!node || node.tagName !== 'INPUT') return false;
    const t = (node.getAttribute('type') || 'text').toLowerCase();
    const meta = (
      (node.getAttribute('aria-label') || '') +
      ' ' +
      (node.getAttribute('placeholder') || '') +
      ' ' +
      (node.getAttribute('name') || '')
    ).toLowerCase();
    return t === 'email' || ((t === 'text' || t === 'tel') && /e-?mail|user(name)?|gebruikersnaam|inlog/.test(meta));
  };
  const hasLoginUrl = /login|signin|sign-in|inlog|auth/i.test(location.pathname);
  let hasScopedEmailAndLoginBtn = false;
  for (const c of selectedCandidates) {
    if (!isLoginEmailNode(c.node)) continue;
    if (hasLoginUrl) {
      hasScopedEmailAndLoginBtn = true;
      break;
    }
    const scope = findClosestCrossShadow(c.node, 'form, [role="dialog"], [aria-modal="true"], dialog');
    if (scope) {
      const btn = Array.from(scope.querySelectorAll('button, input[type="submit"], [role="button"]')).find((b) =>
        /log\\s*in|sign\\s*in|inloggen|aanmelden|volgende|continue|next/i.test(
          clean(b.innerText || b.value || b.getAttribute('aria-label') || '')
        )
      );
      if (btn) {
        hasScopedEmailAndLoginBtn = true;
        break;
      }
    }
  }
  const hasLoginForm = hasPasswordInput || hasScopedEmailAndLoginBtn;

  // Tightened Blocker heuristics (ignore invisible badges & long FAQ/footer mentions)
  const bodyText = (document.body?.innerText || '').toLowerCase();
  const headingAndTitleText = (document.title + ' ' + headings.join(' ')).toLowerCase();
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
  ).filter((el) => {
    if (!isVisible(el) || isInvisibleRecaptcha(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 60 && r.height >= 36;
  });

  const strictCaptchaRegex = /verify you are human|ik ben geen robot|bevestig dat u een mens bent|solve.*captcha|checking your browser|just a moment|attention required|beveiligingscontrole/i;
  if (captchaCandidates.length > 0) {
    captchaDetected = true;
    reasons.push('Zichtbare CAPTCHA widget gedetecteerd');
  } else if (
    strictCaptchaRegex.test(headingAndTitleText) ||
    (bodyText.length < 2200 && strictCaptchaRegex.test(bodyText))
  ) {
    captchaDetected = true;
    reasons.push('Menselijke verificatie / CAPTCHA tekst gedetecteerd');
  }

  const twoFaRegex = /two-factor|2fa|tweestapsverificatie|authenticatiecode|verification code|one-time password|sms-code|otp/i;
  if (twoFaRegex.test(bodyText)) {
    const codeElObj = elements.find(
      (e) => e.tag === 'input' && /code|otp|token|pin/i.test((e.label || '') + (e.placeholder || ''))
    );
    if (codeElObj) {
      const codeNode = selectedCandidates.find((c) => nodeToId.get(c.node) === codeElObj.id)?.node;
      const localSectionText = clean(
        findClosestCrossShadow(codeNode, 'form, [role="dialog"], section, main')?.innerText || ''
      ).toLowerCase();
      if (
        twoFaRegex.test(headingAndTitleText) ||
        bodyText.length < 2500 ||
        twoFaRegex.test(localSectionText)
      ) {
        twoFactorDetected = true;
        reasons.push('2FA / verificatiecode invoer gedetecteerd');
      }
    }
  }

  const paymentIframes = Array.from(
    document.querySelectorAll('iframe[src*="stripe"], iframe[src*="adyen"]')
  ).filter((el) => {
    if (!isVisible(el)) return false;
    const src = (el.getAttribute('src') || '').toLowerCase();
    if (src.includes('m.stripe.network') || src.includes('controller') || src.includes('metrics')) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width >= 100 && r.height >= 24;
  });
  const cardInput = document.querySelector('input[autocomplete="cc-number"]');
  if (paymentIframes.length > 0 || (cardInput && isVisible(cardInput))) {
    paymentFormDetected = true;
    reasons.push('Betaalformulier gedetecteerd');
  }

  // Full-page fingerprint including scroll, selection, headings, textBlocks, and ALL elements
  const fingerprintParts = [
    location.href,
    String(Math.round(window.scrollY / 50)),
    headings.slice(0, 10).join('|'),
    alerts.join('|'),
    textBlocks.slice(0, 14).join('|'),
    elements
      .map((e) => e.id + ':' + e.tag + ':' + e.label + ':' + (e.value || '') + ':' + (e.checked ?? '') + ':' + (e.selected ?? '') + ':' + (e.disabled ?? ''))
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

  function annotateRoot(docOrShadow, ox, oy) {
    const tagged = docOrShadow.querySelectorAll ? docOrShadow.querySelectorAll('[data-kora-id]') : [];
    tagged.forEach((el) => {
      const id = el.getAttribute('data-kora-id');
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const left = ox + r.left;
      const top = oy + r.top;
      const bottom = oy + r.bottom;
      if (bottom < 0 || top > window.innerHeight) return;

      const outline = document.createElement('div');
      outline.style.cssText =
        'position:fixed;' +
        'left:' + Math.round(left) + 'px;' +
        'top:' + Math.round(top) + 'px;' +
        'width:' + Math.round(r.width) + 'px;' +
        'height:' + Math.round(r.height) + 'px;' +
        'border:1px dashed rgba(255,255,255,0.65);' +
        'box-shadow:0 0 0 1px rgba(0,0,0,0.4);' +
        'border-radius:4px;';
      root.appendChild(outline);

      const tag = document.createElement('div');
      tag.textContent = id;
      tag.style.cssText =
        'position:fixed;' +
        'left:' + Math.max(0, Math.round(left)) + 'px;' +
        'top:' + Math.max(0, Math.round(top)) + 'px;' +
        'background:#111113;color:#ffffff;font:700 11px/1 ui-monospace,monospace;' +
        'padding:2px 5px;border-radius:4px;border:1px solid #ffffff;' +
        'box-shadow:0 2px 6px rgba(0,0,0,0.55);opacity:0.95;';
      root.appendChild(tag);
    });

    const all = docOrShadow.querySelectorAll ? docOrShadow.querySelectorAll('*') : [];
    for (const node of all) {
      if (node.shadowRoot) annotateRoot(node.shadowRoot, ox, oy);
      if (node.tagName === 'IFRAME') {
        try {
          if (node.contentDocument) {
            const ir = node.getBoundingClientRect();
            annotateRoot(node.contentDocument, ox + ir.left, oy + ir.top);
          }
        } catch {}
      }
    }
  }

  annotateRoot(document, 0, 0);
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
  if (el.selected) {
    parts.push('(selected)');
  }
  if (el.region === 'dialog' || el.region === 'nav' || el.region === 'footer') {
    parts.push(`(${el.region})`);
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

  const maxTextBlocks = mode === 'full_text' ? snapshot.textBlocks.length : 14;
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
    `${e.tag}|${e.type ?? ''}|${e.role ?? ''}|${e.label}|${e.questionContext ?? ''}|${e.region ?? ''}`;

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
      old.selected !== e.selected ||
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

  const headingsChanged = JSON.stringify(prev.headings) !== JSON.stringify(next.headings);
  const textChanged = JSON.stringify(prev.textBlocks) !== JSON.stringify(next.textBlocks);
  const alertsChanged = JSON.stringify(prev.alerts) !== JSON.stringify(next.alerts);

  const lines: string[] = [];
  lines.push(
    `[PAGE DIFF] ${next.url} | scroll ${next.viewport.scrollY}/${next.viewport.scrollHeight} (${unchanged} elementen ongewijzigd)`
  );

  if (next.blockers.captchaDetected || next.blockers.twoFactorDetected || next.blockers.paymentFormDetected) {
    lines.push(`[BLOCKER] ${next.blockers.reasons.join('; ')}`);
  }

  if (headingsChanged && next.headings.length > 0) {
    lines.push(`[HEADINGS] ${next.headings.join(' > ')}`);
  }

  if (alertsChanged && next.alerts.length > 0) {
    lines.push(`[ALERTS] ${next.alerts.join(' | ')}`);
  }

  if (textChanged && next.textBlocks.length > 0) {
    lines.push(`[TEXT] ${next.textBlocks.slice(0, 14).join(' / ')}`);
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
  if (changed.length === 0 && added.length === 0 && removed.length === 0 && !headingsChanged && !textChanged && !alertsChanged) {
    lines.push('(geen DOM-wijzigingen ten opzichte van vorige stap)');
  }

  return { isDiff: true, text: lines.join('\n') };
}
