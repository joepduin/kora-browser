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
  required?: boolean;
  groupName?: string;
  hasMedia?: boolean;
  inViewport?: boolean;
  viewportPos?: 'above' | 'visible' | 'below';
  questionContext?: string;
  inMatrix?: boolean;
  isAccordionRow?: boolean;
  expanded?: boolean;
  answeredValue?: string;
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

export interface CrossOriginIframeRect {
  src: string;
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DomSnapshot {
  url: string;
  title: string;
  viewport: {
    width: number;
    height: number;
    scrollY: number;
    scrollHeight: number;
    clientHeight?: number;
    remainingBelowPx?: number;
    remainingAbovePx?: number;
    hasInnerScrollContainer?: boolean;
  };
  progress?: string;
  headings: string[];
  alerts: string[];
  textBlocks: string[];
  matrixGroups: MatrixGroup[];
  elements: DistilledElement[];
  hasLoginForm: boolean;
  belowFoldInteractiveCount?: number;
  hasVisualChoices?: boolean;
  hasImageOnlyChoices?: boolean;
  unansweredGroups?: string[];
  unansweredMatrixRows?: string[];
  unansweredRequiredFields?: string[];
  blockers: BlockerSignals;
  crossOriginIframes?: CrossOriginIframeRect[];
  fingerprint: string;
  capturedAt: number;
}

export function buildDistillFrameScript(opts?: {
  startId?: number;
  runId?: string;
  offsetX?: number;
  offsetY?: number;
  maxElements?: number;
}): string {
  const startId = Math.max(1, opts?.startId ?? 1);
  const runId = opts?.runId ?? '';
  const offsetX = Math.round(opts?.offsetX ?? 0);
  const offsetY = Math.round(opts?.offsetY ?? 0);
  const maxElements = Math.max(10, opts?.maxElements ?? 160);

  return `(() => {
  const RUN_ID = ${JSON.stringify(runId)};
  const START_ID = ${startId};
  const BASE_OX = ${offsetX};
  const BASE_OY = ${offsetY};
  const MAX_ELS = ${maxElements};

  if (RUN_ID && window.__koraDistillRunId === RUN_ID) {
    return { alreadyCrawled: true };
  }
  if (RUN_ID) {
    window.__koraDistillRunId = RUN_ID;
  }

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

  const crossOriginIframes = [];

  // Collect elements across main document, open shadow roots, and same-origin iframes
  function collectAllEntries(root, offsetX = BASE_OX, offsetY = BASE_OY, out = []) {
    const walker = (root.ownerDocument || document).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      out.push({ node, offsetX, offsetY });
      if (node.shadowRoot) {
        collectAllEntries(node.shadowRoot, offsetX, offsetY, out);
      }
      if (node.tagName === 'IFRAME' && isVisible(node)) {
        const ir = node.getBoundingClientRect();
        let sameOriginCrawled = false;
        try {
          const iDoc = node.contentDocument;
          if (iDoc && iDoc.documentElement) {
            if (RUN_ID && node.contentWindow) {
              try { node.contentWindow.__koraDistillRunId = RUN_ID; } catch {}
            }
            collectAllEntries(iDoc.documentElement, offsetX + ir.left, offsetY + ir.top, out);
            sameOriginCrawled = true;
          }
        } catch {
          // Cross-origin iframe
        }
        if (!sameOriginCrawled && ir.width >= 40 && ir.height >= 40) {
          crossOriginIframes.push({
            src: node.getAttribute('src') || node.src || '',
            name: node.getAttribute('name') || node.name || '',
            left: Math.round(offsetX + ir.left),
            top: Math.round(offsetY + ir.top),
            width: Math.round(ir.width),
            height: Math.round(ir.height),
          });
        }
      }
      node = walker.nextNode();
    }
    return out;
  }

  const allEntries = collectAllEntries(document.documentElement);
  for (const entry of allEntries) {
    if (entry.node.hasAttribute) {
      if (entry.node.hasAttribute('data-kora-id')) entry.node.removeAttribute('data-kora-id');
      if (entry.node.hasAttribute('data-kora-scroll-root')) entry.node.removeAttribute('data-kora-scroll-root');
    }
  }

  // Detect dominant scroll root (document vs inner overflow-y:auto/scroll container)
  const docScrollEl = document.scrollingElement || document.documentElement;
  const docScrollHeight = Math.round(docScrollEl ? docScrollEl.scrollHeight : document.documentElement.scrollHeight);
  const docClientHeight = window.innerHeight;
  const docCanScroll = docScrollHeight > docClientHeight + 24;
  let activeScrollRoot = null;
  let bestInnerScore = -1;
  for (const entry of allEntries) {
    const node = entry.node;
    if (!node || node.nodeType !== 1) continue;
    const tag = node.tagName;
    if (tag === 'HTML' || tag === 'BODY') continue;
    if (node.id === '__kora_cursor_root' || node.id === '__kora_som_overlay') continue;
    if (!isVisible(node)) continue;
    const win = getDocWin(node);
    const st = win.getComputedStyle(node);
    const ovY = st.overflowY || '';
    if (ovY !== 'auto' && ovY !== 'scroll' && ovY !== 'overlay') continue;
    const ch = node.clientHeight || 0;
    const sh = node.scrollHeight || 0;
    if (ch < window.innerHeight * 0.32 || sh <= ch + 24) continue;
    const hasInteractive = Boolean(
      node.querySelector &&
        node.querySelector('input,select,textarea,button,[role="radio"],[role="checkbox"],[role="button"],[role="slider"]')
    );
    const scrollableDelta = sh - ch;
    const score = (hasInteractive ? 100000 : 0) + scrollableDelta;
    if (score > bestInnerScore) {
      bestInnerScore = score;
      activeScrollRoot = node;
    }
  }
  if (activeScrollRoot) {
    const innerDelta = activeScrollRoot.scrollHeight - activeScrollRoot.clientHeight;
    const docDelta = Math.max(0, docScrollHeight - docClientHeight);
    if (!docCanScroll || innerDelta > docDelta) {
      activeScrollRoot.setAttribute('data-kora-scroll-root', '1');
    } else {
      activeScrollRoot = null;
    }
  }

  const activeScrollY = activeScrollRoot ? Math.round(activeScrollRoot.scrollTop) : Math.round(window.scrollY);
  const activeScrollHeight = activeScrollRoot ? Math.round(activeScrollRoot.scrollHeight) : docScrollHeight;
  const activeClientHeight = activeScrollRoot ? Math.round(activeScrollRoot.clientHeight) : docClientHeight;
  const remainingBelowPx = Math.max(0, activeScrollHeight - (activeScrollY + activeClientHeight));
  const remainingAbovePx = Math.max(0, activeScrollY);
  const hasInnerScrollContainer = Boolean(activeScrollRoot);
  const scrollRootRect = activeScrollRoot ? activeScrollRoot.getBoundingClientRect() : null;
  const visibleTop = scrollRootRect ? Math.max(0, scrollRootRect.top) : 0;
  const visibleBottom = scrollRootRect ? Math.min(window.innerHeight, scrollRootRect.bottom) : window.innerHeight;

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
    if (
      findClosestCrossShadow(
        el,
        '[role="dialog"], [aria-modal="true"], dialog, [id*="onetrust" i], [id*="cookiebot" i], [class*="cookie-banner" i], [class*="consent-banner" i]'
      )
    ) {
      return 'dialog';
    }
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
    const isStarOnly = /^[★☆⭐\\s]+$/.test(inner);
    if (inner && !isStarOnly) return trunc(inner, 100);
    if (el.title) return trunc(el.title, 80);
    const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt');
    if (imgAlt) return trunc(imgAlt, 80);
    const svgTitle = clean(el.querySelector('svg title')?.textContent || '');
    if (svgTitle) return trunc(svgTitle, 80);
    const ratingVal = clean(el.getAttribute('data-rating') || el.getAttribute('data-value') || el.getAttribute('data-score') || '');
    if (ratingVal) return trunc(isStarOnly ? ratingVal + ' sterren' : ratingVal, 80);
    if (isStarOnly) return trunc(inner.replace(/\\s+/g, '').length + ' sterren', 80);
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
      roleAttr === 'slider' ||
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

  // Cap at MAX_ELS elements while prioritizing dialogs, forms & viewport controls over nav/footer
  let selectedCandidates = rawCandidates;
  if (rawCandidates.length > MAX_ELS) {
    const sortedByPrio = [...rawCandidates].sort((a, b) => b.priority - a.priority);
    const keepSet = new Set(sortedByPrio.slice(0, MAX_ELS));
    selectedCandidates = rawCandidates.filter((c) => keepSet.has(c));
  }

  const elements = [];
  const nodeToId = new WeakMap();
  let nextId = START_ID;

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
    } else if (role === 'slider') {
      const ariaVal = node.getAttribute('aria-valuenow') || node.getAttribute('aria-valuetext');
      if (ariaVal) value = trunc(ariaVal, 40);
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

    const required =
      Boolean(node.required || node.getAttribute('aria-required') === 'true') || undefined;
    const groupName = node.getAttribute('name') || undefined;

    let hasMedia = undefined;
    const mediaEl =
      node.tagName === 'IMG' || node.tagName === 'CANVAS' || node.tagName === 'SVG'
        ? node
        : node.querySelector
          ? node.querySelector('img, canvas, svg')
          : null;
    if (mediaEl && isVisible(mediaEl)) {
      const mr = mediaEl.getBoundingClientRect();
      if (mr.width >= 24 && mr.height >= 24) {
        hasMedia = true;
      }
    }

    let isAccordionRow = undefined;
    let expanded = undefined;
    let answeredValue = undefined;
    const ariaExpanded = node.getAttribute('aria-expanded');
    if (ariaExpanded === 'true' || ariaExpanded === 'false') {
      expanded = ariaExpanded === 'true';
    } else if (tag === 'summary' && node.parentElement && node.parentElement.tagName === 'DETAILS') {
      expanded = Boolean(node.parentElement.open);
    }
    if (
      typeof expanded === 'boolean' &&
      item.region !== 'nav' &&
      item.region !== 'header' &&
      item.region !== 'footer'
    ) {
      isAccordionRow = true;
      const ctrlId = node.getAttribute('aria-controls');
      let panel = null;
      if (ctrlId) {
        try {
          const rootNode = node.getRootNode ? node.getRootNode() : document;
          if (rootNode && typeof rootNode.getElementById === 'function') {
            panel = rootNode.getElementById(ctrlId);
          }
        } catch {}
      }
      let accordionContainer = null;
      if (!panel) {
        const candParent = node.closest('[class*="accordion" i], [class*="ChoiceRow" i], [class*="Matrix" i], details, tr, li');
        if (candParent && candParent.querySelectorAll('[aria-expanded], summary').length <= 1) {
          panel = candParent;
          accordionContainer = candParent;
        } else if (node.nextElementSibling && !node.nextElementSibling.matches('[aria-expanded]')) {
          panel = node.nextElementSibling;
        } else if (node.parentElement && node.parentElement.nextElementSibling && !node.parentElement.nextElementSibling.querySelector('[aria-expanded]')) {
          panel = node.parentElement.nextElementSibling;
        }
      }
      if (panel && panel.querySelectorAll) {
        const selInputs = panel.querySelectorAll(
          'input[type="radio"]:checked, input[type="checkbox"]:checked, [aria-checked="true"], [aria-selected="true"], [aria-pressed="true"], .q-checked, .is-selected'
        );
        const picked = [];
        for (const sEl of selInputs) {
          if (sEl === node) continue;
          const rawLbl = resolveLabel(sEl) || (typeof sEl.value === 'string' ? sEl.value : '');
          const sLbl = trunc(rawLbl, 40);
          if (sLbl && !picked.includes(sLbl)) picked.push(sLbl);
        }
        if (picked.length > 0) {
          answeredValue = trunc(picked.join(', '), 60);
        }
      }
      if (!answeredValue && node.querySelector) {
        const valBadge = node.querySelector(
          '[class*="selected-answer" i], [class*="answered" i], [class*="selection" i], [class*="SelectedCount" i], [class*="count" i], .badge'
        );
        if (valBadge) {
          const bt = trunc((valBadge.textContent || '').replace(/\\s+/g, ' ').trim(), 40);
          if (bt && bt !== label && bt !== '0' && !/^0\\s*\\//.test(bt)) {
            answeredValue = /^[1-9]\\d*(?:\\s*\\/\\s*\\d+)?$/.test(bt) ? 'ingevuld (' + bt + ')' : bt;
          }
        }
      }
      if (!answeredValue) {
        const hostEl = accordionContainer || node.closest('[data-answered]') || node.parentElement;
        const clsCheck = (node.className || '') + ' ' + ((hostEl && hostEl.className) || '');
        if (
          node.getAttribute('data-answered') === 'true' ||
          (hostEl && hostEl.getAttribute && hostEl.getAttribute('data-answered') === 'true') ||
          /\\b(answered|completed|has-answer|q-answered)\\b/i.test(clsCheck)
        ) {
          answeredValue = 'ingevuld';
        } else if (node.lastElementChild && node.lastElementChild !== node) {
          const tailTxt = (node.lastElementChild.textContent || '').trim();
          if (/^[1-9]\\d*$/.test(tailTxt) && tailTxt !== label) {
            answeredValue = 'ingevuld (' + tailTxt + ')';
          }
        }
      }
    }

    const viewportPos =
      rect.bottom < visibleTop + 2
        ? 'above'
        : rect.top > visibleBottom - 2
          ? 'below'
          : 'visible';
    const inViewport = viewportPos === 'visible';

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
      min: node.getAttribute('min') || node.getAttribute('aria-valuemin') || undefined,
      max: node.getAttribute('max') || node.getAttribute('aria-valuemax') || undefined,
      step: node.getAttribute('step') || undefined,
      draggable,
      disabled: Boolean(node.disabled || node.getAttribute('aria-disabled') === 'true') || undefined,
      required,
      groupName,
      hasMedia,
      inViewport,
      viewportPos,
      questionContext: questionContext && questionContext !== label ? questionContext : undefined,
      isAccordionRow,
      expanded,
      answeredValue,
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

  // Detect modern Flexbox/Grid/ARIA non-table matrix & Likert groups
  const nonTableMatrixRoots = new Set();
  for (const entry of allEntries) {
    const container = entry.node;
    if (!container.matches || matrixTables.has(container) || container.closest('table') || !isVisible(container)) continue;
    if (!container.matches('[role="grid"], [class*="matrix" i], [class*="likert" i], [class*="grid-question" i]')) continue;
    if (Array.from(nonTableMatrixRoots).some((r) => r.contains(container))) continue;

    const rowCandidates = Array.from(
      container.querySelectorAll('[role="row"], [role="radiogroup"], [class*="matrix-row" i], [class*="grid-row" i], [class*="statement" i]')
    ).filter((r) => isVisible(r) && !matrixTables.has(r));
    const leafRows = rowCandidates.filter((r) => !rowCandidates.some((other) => other !== r && r.contains(other)));
    if (leafRows.length < 2) continue;

    const headerNodes = Array.from(
      container.querySelectorAll('[role="columnheader"], [class*="matrix-header" i] > *, [class*="col-header" i]')
    ).filter((h) => isVisible(h) && !leafRows.some((r) => r.contains(h)));
    let columns = headerNodes.map((h) => trunc(h.innerText || h.textContent || '', 30)).filter(Boolean);

    const matrixRows = [];
    for (const r of leafRows) {
      const ctrlNodes = Array.from(
        r.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [data-kora-id]')
      ).filter((c) => {
        const oid = nodeToId.get(c);
        if (!oid) return false;
        const meta = elements.find((e) => e.id === oid);
        if (!meta) return false;
        return (
          meta.type === 'radio' ||
          meta.type === 'checkbox' ||
          meta.role === 'radio' ||
          meta.role === 'checkbox'
        );
      });
      if (ctrlNodes.length >= 2) {
        const optionIds = ctrlNodes.map((c) => nodeToId.get(c)).filter(Boolean);
        if (optionIds.length >= 2) {
          const rClone = r.cloneNode(true);
          rClone.querySelectorAll('[data-kora-id], input, [role="radio"], [role="checkbox"], button').forEach((x) => x.remove());
          const rowLabel = trunc(rClone.textContent || r.getAttribute('aria-label') || 'Rij', 70) || 'Rij';
          matrixRows.push({ label: rowLabel, optionIds });
          for (const oid of optionIds) {
            const elObj = elements.find((e) => e.id === oid);
            if (elObj) elObj.inMatrix = true;
          }
        }
      }
    }
    if (matrixRows.length >= 2) {
      nonTableMatrixRoots.add(container);
      if (columns.length === 0) {
        columns = matrixRows[0].optionIds
          .map((oid) => trunc(elements.find((e) => e.id === oid)?.label || '', 30))
          .filter(Boolean);
      }
      const titleEl = container.querySelector('legend, h1, h2, h3, h4, [class*="question-title" i], [class*="question-text" i], [role="heading"]');
      const title = trunc(
        (titleEl && !leafRows.some((r) => r.contains(titleEl)) ? titleEl.innerText : '') ||
          container.getAttribute('aria-label') ||
          'Matrix',
        80
      );
      matrixGroups.push({ title, columns, rows: matrixRows });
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
    if (t && t.length >= 4 && !seenText.has(t) && textBlocks.length < 45) {
      seenText.add(t);
      textBlocks.push(t);
    }
  };
  const walkTextBlocks = (node) => {
    if (!node || textBlocks.length >= 45) return;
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
        if (textBlocks.length >= 45) break;
        walkTextBlocks(ch);
      }
    }
    for (const ch of node.childNodes) {
      if (textBlocks.length >= 45) break;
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

  // Survey progress bar / step counter detection
  let progress = undefined;
  const pb = document.querySelector('[role="progressbar"]');
  if (pb && isVisible(pb)) {
    const nowVal = pb.getAttribute('aria-valuenow');
    const maxVal = pb.getAttribute('aria-valuemax');
    if (nowVal && maxVal && parseFloat(maxVal) > 0 && parseFloat(maxVal) !== 100) {
      progress = Math.round((parseFloat(nowVal) / parseFloat(maxVal)) * 100) + '%';
    } else if (nowVal && !isNaN(parseFloat(nowVal))) {
      progress = Math.round(parseFloat(nowVal)) + '%';
    } else if (pb.getAttribute('aria-valuetext')) {
      progress = trunc(pb.getAttribute('aria-valuetext'), 30);
    }
  }
  if (!progress) {
    const progEl = document.querySelector('progress');
    if (progEl && isVisible(progEl)) {
      const v = parseFloat(progEl.getAttribute('value') || '0');
      const m = parseFloat(progEl.getAttribute('max') || '100') || 100;
      if (!isNaN(v) && m > 0) {
        progress = Math.round((v / m) * 100) + '%';
      }
    }
  }
  if (!progress) {
    for (const entry of allEntries) {
      const n = entry.node;
      if (!isVisible(n) || (n.children && n.children.length > 2)) continue;
      const t = clean(n.innerText || '');
      if (!t || t.length > 32) continue;
      if (/^\\d{1,3}\\s*%$/.test(t) || /^(vraag|question|stap|step)\\s+\\d+\\s*(van|of|\\/)\\s*\\d+$/i.test(t)) {
        progress = t;
        break;
      }
    }
  }

  // Unanswered tracking, below-fold count & visual choice detection
  const belowFoldInteractiveCount = elements.filter(
    (e) => e.viewportPos === 'below' && e.region !== 'nav' && e.region !== 'footer' && !e.disabled
  ).length;

  const elementById = new Map();
  for (const e of elements) elementById.set(e.id, e);

  const unansweredMatrixRows = [];
  for (const mg of matrixGroups) {
    for (const row of mg.rows) {
      const anyAnswered = row.optionIds.some((oid) => {
        const meta = elementById.get(oid);
        return Boolean(meta && (meta.checked || meta.selected));
      });
      if (!anyAnswered && unansweredMatrixRows.length < 25) {
        unansweredMatrixRows.push(row.label);
      }
    }
  }

  const unansweredGroups = [];
  const radioGroups = new Map();
  for (const e of elements) {
    if (e.inMatrix || e.disabled || e.region === 'nav' || e.region === 'footer' || e.region === 'header') continue;
    if (e.type === 'radio' || e.role === 'radio') {
      const key = e.groupName || e.questionContext || '';
      if (!key) continue;
      const arr = radioGroups.get(key) || [];
      arr.push(e);
      radioGroups.set(key, arr);
    }
  }
  for (const [key, opts] of radioGroups.entries()) {
    if (opts.length >= 2 && !opts.some((o) => o.checked || o.selected)) {
      if (unansweredGroups.length < 15) {
        unansweredGroups.push(opts[0].questionContext || key);
      }
    }
  }

  const unansweredRequiredFields = [];
  for (const e of elements) {
    if (!e.required || e.disabled || e.region === 'nav' || e.region === 'footer') continue;
    if (e.tag === 'select') {
      const v = (e.value || '').trim();
      if (!v || /^(kies|select|maak een keuze|--|\\s*)$/i.test(v)) {
        unansweredRequiredFields.push(e.questionContext || e.label || 'Select');
      }
    } else if (e.type === 'checkbox') {
      if (!e.checked) {
        unansweredRequiredFields.push(e.questionContext || e.label || 'Checkbox');
      }
    } else if (e.type !== 'radio' && e.role !== 'radio') {
      if (!e.value || !String(e.value).trim()) {
        unansweredRequiredFields.push(e.questionContext || e.label || 'Invoerveld');
      }
    }
  }

  let visualChoicesCount = 0;
  let labeledChoiceCount = 0;
  for (const e of elements) {
    if (e.region === 'nav' || e.region === 'header' || e.region === 'footer') continue;
    const lbl = (e.label || '').trim();
    if (
      lbl.length > 2 &&
      !/^(div|span|button|label|li|a|radio|checkbox|afbeelding|image|next|volgende|continue|doorgaan)$/i.test(lbl) &&
      (e.type === 'radio' ||
        e.type === 'checkbox' ||
        e.role === 'radio' ||
        e.role === 'checkbox' ||
        e.tag === 'select' ||
        e.tag === 'button')
    ) {
      labeledChoiceCount++;
    }
    if (!e.hasMedia) continue;
    if (!lbl || lbl.length <= 3 || /^(div|span|button|label|li|a|radio|checkbox|afbeelding|image)$/i.test(lbl)) {
      visualChoicesCount++;
    }
  }
  const hasImageOnlyChoices = visualChoicesCount >= 2;
  const promptText = headings.concat(textBlocks).join(' ');
  const visualPromptMentioned = /\\b(plaatje|afbeelding|foto|illustratie|logo|verpakking|advertentie|reclame|grafiek|diagram|tabel|image|picture|photo|packaging|advertisement|chart)\\b/i.test(
    promptText
  );
  let hasQuestionImage = false;
  if (labeledChoiceCount < 2 || visualPromptMentioned) {
    const qImgs = Array.from(
      document.querySelectorAll('main img, form img, [role="main"] img, [data-question] img, .question img, [class*="question" i] img')
    );
    for (const img of qImgs) {
      if (!isVisible(img) || img.closest('nav, header, footer')) continue;
      const r = img.getBoundingClientRect();
      if (r.width >= 80 && r.height >= 60) {
        const meta = ((img.getAttribute('alt') || '') + ' ' + (img.className || '') + ' ' + (img.getAttribute('src') || '')).toLowerCase();
        if (!/logo|powered|brand|badge|icon|favicon|banner|hero|theme|background|header|footer/.test(meta)) {
          hasQuestionImage = true;
          break;
        }
      }
    }
  }
  const hasVisualChoices = hasImageOnlyChoices || hasQuestionImage;

  // Full-page fingerprint including active scroll container position, selection, headings, textBlocks, progress, and ALL elements
  const fingerprintParts = [
    location.href,
    String(Math.round(activeScrollY / 50)),
    progress || '',
    headings.slice(0, 10).join('|'),
    alerts.join('|'),
    textBlocks.slice(0, 14).join('|'),
    elements
      .map((e) => e.id + ':' + e.tag + ':' + e.label + ':' + (e.value || '') + ':' + (e.checked ?? '') + ':' + (e.selected ?? '') + ':' + (e.disabled ?? '') + ':' + (e.expanded ?? '') + ':' + (e.answeredValue || ''))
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
      scrollY: activeScrollY,
      scrollHeight: activeScrollHeight,
      clientHeight: activeClientHeight,
      remainingBelowPx,
      remainingAbovePx,
      hasInnerScrollContainer
    },
    progress,
    headings,
    alerts,
    textBlocks,
    matrixGroups,
    elements,
    hasLoginForm,
    belowFoldInteractiveCount,
    hasVisualChoices: hasVisualChoices || undefined,
    hasImageOnlyChoices: hasImageOnlyChoices || undefined,
    unansweredGroups: unansweredGroups.length > 0 ? unansweredGroups : undefined,
    unansweredMatrixRows: unansweredMatrixRows.length > 0 ? unansweredMatrixRows : undefined,
    unansweredRequiredFields: unansweredRequiredFields.length > 0 ? unansweredRequiredFields : undefined,
    blockers: {
      captchaDetected,
      twoFactorDetected,
      paymentFormDetected,
      reasons
    },
    crossOriginIframes: crossOriginIframes.length > 0 ? crossOriginIframes : undefined,
    fingerprint: String(hash),
    capturedAt: Date.now()
  };
})()`;
}

export const DISTILL_PAGE_SCRIPT = buildDistillFrameScript();

function computeFingerprintFromSnapshot(s: Pick<DomSnapshot, 'url' | 'viewport' | 'progress' | 'headings' | 'alerts' | 'textBlocks' | 'elements'>): string {
  const fpStr = [
    s.url,
    String(Math.round((s.viewport?.scrollY ?? 0) / 50)),
    s.progress || '',
    s.headings.slice(0, 10).join('|'),
    s.alerts.join('|'),
    s.textBlocks.slice(0, 14).join('|'),
    s.elements
      .map(
        (e) =>
          `${e.id}:${e.tag}:${e.label}:${e.value || ''}:${e.checked ?? ''}:${e.selected ?? ''}:${e.disabled ?? ''}:${e.expanded ?? ''}:${e.answeredValue || ''}`
      )
      .join(';'),
  ].join('||');

  let hash = 0;
  for (let i = 0; i < fpStr.length; i++) {
    hash = ((hash << 5) - hash + fpStr.charCodeAt(i)) | 0;
  }
  return String(hash);
}

export function mergeCrossOriginFrameSnapshots(
  mainSnap: DomSnapshot,
  childSnaps: DomSnapshot[]
): DomSnapshot {
  if (childSnaps.length === 0) return mainSnap;

  const dedupeStrings = (lists: string[][], cap: number): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const list of lists) {
      for (const item of list) {
        if (!item || seen.has(item)) continue;
        seen.add(item);
        out.push(item);
        if (out.length >= cap) return out;
      }
    }
    return out;
  };

  const headings = dedupeStrings(
    [mainSnap.headings, ...childSnaps.map((c) => c.headings)],
    20
  );
  const alerts = dedupeStrings(
    [mainSnap.alerts, ...childSnaps.map((c) => c.alerts)],
    10
  );
  const textBlocks = dedupeStrings(
    [mainSnap.textBlocks, ...childSnaps.map((c) => c.textBlocks)],
    45
  );
  const matrixGroups = [
    ...mainSnap.matrixGroups,
    ...childSnaps.flatMap((c) => c.matrixGroups),
  ];

  const elements: DistilledElement[] = [...mainSnap.elements];
  const seenIds = new Set(elements.map((e) => e.id));
  for (const child of childSnaps) {
    for (const el of child.elements) {
      if (elements.length >= 180) break;
      if (seenIds.has(el.id)) continue;
      seenIds.add(el.id);
      elements.push(el);
    }
  }

  const reasons = dedupeStrings(
    [mainSnap.blockers.reasons, ...childSnaps.map((c) => c.blockers.reasons)],
    10
  );
  const progress = mainSnap.progress || childSnaps.find((c) => Boolean(c.progress))?.progress;

  const unansweredGroups = dedupeStrings(
    [mainSnap.unansweredGroups ?? [], ...childSnaps.map((c) => c.unansweredGroups ?? [])],
    20
  );
  const unansweredMatrixRows = dedupeStrings(
    [mainSnap.unansweredMatrixRows ?? [], ...childSnaps.map((c) => c.unansweredMatrixRows ?? [])],
    25
  );
  const unansweredRequiredFields = dedupeStrings(
    [mainSnap.unansweredRequiredFields ?? [], ...childSnaps.map((c) => c.unansweredRequiredFields ?? [])],
    20
  );

  const mainRem = mainSnap.viewport.remainingBelowPx ?? 0;
  const maxChildRem = Math.max(0, ...childSnaps.map((c) => c.viewport.remainingBelowPx ?? 0));
  const bestChildWithScroll = childSnaps.find((c) => (c.viewport.remainingBelowPx ?? 0) === maxChildRem);
  const mergedViewport =
    maxChildRem > mainRem && bestChildWithScroll
      ? {
          ...mainSnap.viewport,
          scrollY: bestChildWithScroll.viewport.scrollY,
          scrollHeight: Math.max(mainSnap.viewport.scrollHeight, bestChildWithScroll.viewport.scrollHeight),
          clientHeight: bestChildWithScroll.viewport.clientHeight ?? mainSnap.viewport.clientHeight,
          remainingBelowPx: maxChildRem,
          remainingAbovePx: bestChildWithScroll.viewport.remainingAbovePx ?? mainSnap.viewport.remainingAbovePx,
          hasInnerScrollContainer: true,
        }
      : mainSnap.viewport;

  const belowFoldInteractiveCount =
    (mainSnap.belowFoldInteractiveCount ?? 0) +
    childSnaps.reduce((acc, c) => acc + (c.belowFoldInteractiveCount ?? 0), 0);

  const hasVisualChoices =
    Boolean(mainSnap.hasVisualChoices) || childSnaps.some((c) => Boolean(c.hasVisualChoices));
  const hasImageOnlyChoices =
    Boolean(mainSnap.hasImageOnlyChoices) || childSnaps.some((c) => Boolean(c.hasImageOnlyChoices));

  const merged: DomSnapshot = {
    url: mainSnap.url,
    title: mainSnap.title || childSnaps.find((c) => Boolean(c.title))?.title || '',
    viewport: mergedViewport,
    progress,
    headings,
    alerts,
    textBlocks,
    matrixGroups,
    elements,
    hasLoginForm: mainSnap.hasLoginForm || childSnaps.some((c) => c.hasLoginForm),
    belowFoldInteractiveCount: belowFoldInteractiveCount > 0 ? belowFoldInteractiveCount : undefined,
    hasVisualChoices: hasVisualChoices || undefined,
    hasImageOnlyChoices: hasImageOnlyChoices || undefined,
    unansweredGroups: unansweredGroups.length > 0 ? unansweredGroups : undefined,
    unansweredMatrixRows: unansweredMatrixRows.length > 0 ? unansweredMatrixRows : undefined,
    unansweredRequiredFields: unansweredRequiredFields.length > 0 ? unansweredRequiredFields : undefined,
    blockers: {
      captchaDetected:
        mainSnap.blockers.captchaDetected || childSnaps.some((c) => c.blockers.captchaDetected),
      twoFactorDetected:
        mainSnap.blockers.twoFactorDetected || childSnaps.some((c) => c.blockers.twoFactorDetected),
      paymentFormDetected:
        mainSnap.blockers.paymentFormDetected ||
        childSnaps.some((c) => c.blockers.paymentFormDetected),
      reasons,
    },
    crossOriginIframes: mainSnap.crossOriginIframes,
    fingerprint: '',
    capturedAt: Math.max(mainSnap.capturedAt, ...childSnaps.map((c) => c.capturedAt)),
  };
  merged.fingerprint = computeFingerprintFromSnapshot(merged);
  return merged;
}

export function buildSomOverlayScript(
  extraBoxes: Array<{ id: number; left: number; top: number; width: number; height: number }> = []
): string {
  return `(() => {
  const existing = document.getElementById('__kora_som_overlay');
  if (existing) existing.remove();
  const root = document.createElement('div');
  root.id = '__kora_som_overlay';
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';

  function addBox(id, left, top, width, height) {
    if (width < 2 || height < 2) return;
    if (top + height < 0 || top > window.innerHeight) return;

    const outline = document.createElement('div');
    outline.style.cssText =
      'position:fixed;' +
      'left:' + Math.round(left) + 'px;' +
      'top:' + Math.round(top) + 'px;' +
      'width:' + Math.round(width) + 'px;' +
      'height:' + Math.round(height) + 'px;' +
      'border:1.5px dashed rgba(250,204,21,0.82);' +
      'box-shadow:0 0 0 1px rgba(0,0,0,0.55);' +
      'border-radius:4px;';
    root.appendChild(outline);

    const tag = document.createElement('div');
    tag.textContent = String(id);
    tag.style.cssText =
      'position:fixed;' +
      'left:' + Math.max(0, Math.min(window.innerWidth - 28, Math.round(left))) + 'px;' +
      'top:' + Math.max(0, Math.min(window.innerHeight - 18, Math.round(top))) + 'px;' +
      'background:#111113;color:#facc15;font:800 11px/1 ui-monospace,monospace;' +
      'padding:2px 5px;border-radius:4px;border:1px solid #facc15;' +
      'box-shadow:0 2px 6px rgba(0,0,0,0.65);opacity:0.96;';
    root.appendChild(tag);
  }

  function annotateRoot(docOrShadow, ox, oy) {
    const tagged = docOrShadow.querySelectorAll ? docOrShadow.querySelectorAll('[data-kora-id]') : [];
    tagged.forEach((el) => {
      const id = el.getAttribute('data-kora-id');
      const r = el.getBoundingClientRect();
      addBox(id, ox + r.left, oy + r.top, r.width, r.height);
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
  const extra = ${JSON.stringify(extraBoxes)};
  for (const b of extra) {
    addBox(b.id, b.left, b.top, b.width, b.height);
  }
  document.documentElement.appendChild(root);
})()`;
}

export const SOM_OVERLAY_SCRIPT = buildSomOverlayScript();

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
  if (typeof el.expanded === 'boolean') {
    parts.push(el.expanded ? '(expanded)' : '(collapsed)');
  }
  if (el.answeredValue) {
    parts.push(`(beantwoord: "${el.answeredValue}")`);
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
  if (el.viewportPos === 'below') {
    parts.push('(lager)');
  }
  if (el.disabled) {
    parts.push('(disabled)');
  }
  return parts.join(' ');
}

function isSurveyFormSnapshot(snapshot: DomSnapshot): boolean {
  if (snapshot.matrixGroups.length > 0) return true;
  const surveyControlCount = snapshot.elements.filter(
    (e) =>
      e.region !== 'nav' &&
      e.region !== 'footer' &&
      (e.type === 'radio' ||
        e.type === 'checkbox' ||
        e.type === 'range' ||
        e.role === 'slider' ||
        e.role === 'radio' ||
        e.role === 'checkbox' ||
        e.tag === 'select' ||
        e.tag === 'textarea' ||
        e.draggable === true)
  ).length;
  return surveyControlCount >= 2;
}

export function formatDomSnapshot(
  snapshot: DomSnapshot,
  mode: 'compact' | 'full_text' = 'compact'
): string {
  const lines: string[] = [];
  const progressPart = snapshot.progress ? ` | progress ${snapshot.progress}` : '';
  const clientH = snapshot.viewport.clientHeight ?? snapshot.viewport.height;
  const remBelow =
    snapshot.viewport.remainingBelowPx ??
    Math.max(0, snapshot.viewport.scrollHeight - (snapshot.viewport.scrollY + clientH));
  const belowPart =
    remBelow > 80
      ? ` | ${remBelow}px onder de vouw${
          (snapshot.belowFoldInteractiveCount ?? 0) > 0
            ? `, ${snapshot.belowFoldInteractiveCount} elementen lager`
            : ''
        }`
      : '';

  lines.push(
    `[PAGE] ${snapshot.title || '(geen titel)'} | ${snapshot.url}${progressPart} | scroll ${snapshot.viewport.scrollY}/${snapshot.viewport.scrollHeight} (vp ${snapshot.viewport.width}x${snapshot.viewport.height})${belowPart}`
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

  const maxTextBlocks = mode === 'full_text' ? snapshot.textBlocks.length : 18;
  if (snapshot.textBlocks.length > 0 && maxTextBlocks > 0) {
    lines.push(`[TEXT] ${snapshot.textBlocks.slice(0, maxTextBlocks).join(' / ')}`);
  }

  const openItems: string[] = [];
  if (snapshot.unansweredMatrixRows && snapshot.unansweredMatrixRows.length > 0) {
    openItems.push(`Matrix-rijen: ${snapshot.unansweredMatrixRows.slice(0, 6).join(', ')}`);
  }
  if (snapshot.unansweredGroups && snapshot.unansweredGroups.length > 0) {
    openItems.push(`Keuzevragen: ${snapshot.unansweredGroups.slice(0, 4).join(', ')}`);
  }
  if (snapshot.unansweredRequiredFields && snapshot.unansweredRequiredFields.length > 0) {
    openItems.push(`Verplichte velden: ${snapshot.unansweredRequiredFields.slice(0, 4).join(', ')}`);
  }
  if (openItems.length > 0) {
    lines.push(`[OPENSTAAND] ${openItems.join(' | ')}`);
  }

  const accordionRows = snapshot.elements.filter((e) => e.isAccordionRow);
  if (accordionRows.length >= 2) {
    const unansweredAccordion = accordionRows.filter((e) => !e.answeredValue);
    lines.push(
      `[ACCORDION-RIJEN] (${accordionRows.length - unansweredAccordion.length}/${accordionRows.length} beantwoord):`
    );
    for (const row of accordionRows.slice(0, 30)) {
      const stateText = row.answeredValue
        ? `beantwoord: "${row.answeredValue}"`
        : 'ONBEANTWOORD';
      const openMark = row.expanded ? ' [OPEN]' : '';
      lines.push(`  - [${row.id}] "${row.label}" -> ${stateText}${openMark}`);
    }
  }

  for (const matrix of snapshot.matrixGroups) {
    lines.push(`[MATRIX: ${matrix.title}] cols: ${matrix.columns.join(' | ')}`);
    for (const row of matrix.rows) {
      lines.push(`  - ${row.label}: [${row.optionIds.join(', ')}]`);
    }
  }

  lines.push('[ELEMENTS]');
  const allFlat = snapshot.elements.filter((el) => !el.inMatrix);
  const navFooterNoiseCount = allFlat.filter(
    (el) =>
      (el.region === 'nav' || el.region === 'footer') &&
      !(el.tag === 'button' && /volgende|next|verstuur|submit|verder|continue/i.test(el.label))
  ).length;
  const stripChrome = mode === 'compact' && isSurveyFormSnapshot(snapshot) && navFooterNoiseCount >= 4;
  const filtered = stripChrome
    ? allFlat.filter(
        (el) =>
          (el.region !== 'nav' && el.region !== 'footer') ||
          (el.tag === 'button' && /volgende|next|verstuur|submit|verder|continue/i.test(el.label))
      )
    : allFlat;
  const flatElements = filtered.length > 0 ? filtered : allFlat;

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

  const scrollChanged = Math.abs((prev.viewport?.scrollY ?? 0) - (next.viewport?.scrollY ?? 0)) >= 40;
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
      old.expanded !== e.expanded ||
      old.answeredValue !== e.answeredValue ||
      old.id !== e.id ||
      (scrollChanged && old.viewportPos !== e.viewportPos && e.viewportPos === 'visible')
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
  const progressPart = next.progress ? ` | progress ${next.progress}` : '';
  const clientH = next.viewport.clientHeight ?? next.viewport.height;
  const remBelow =
    next.viewport.remainingBelowPx ??
    Math.max(0, next.viewport.scrollHeight - (next.viewport.scrollY + clientH));
  const belowPart = remBelow > 80 ? ` | ${remBelow}px onder de vouw` : '';

  lines.push(
    `[PAGE DIFF] ${next.url}${progressPart} | scroll ${next.viewport.scrollY}/${next.viewport.scrollHeight}${belowPart} (${unchanged} elementen ongewijzigd)`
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
    lines.push(`[TEXT] ${next.textBlocks.slice(0, 18).join(' / ')}`);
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
  if (changed.length === 0 && added.length === 0 && removed.length === 0 && !headingsChanged && !textChanged && !alertsChanged && !scrollChanged) {
    lines.push('(geen DOM-wijzigingen ten opzichte van vorige stap)');
  }

  return { isDiff: true, text: lines.join('\n') };
}
