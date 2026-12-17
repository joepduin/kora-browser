import crypto from 'node:crypto';

export type AndroidElementRole =
  | 'button'
  | 'input'
  | 'password'
  | 'checkbox'
  | 'radio'
  | 'switch'
  | 'slider';

export interface AndroidUiBounds {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export interface AndroidUiElement {
  id: number;
  role: AndroidElementRole;
  label: string;
  text: string;
  contentDesc: string;
  resourceId: string;
  className: string;
  packageName: string;
  bounds: AndroidUiBounds;
  clickable: boolean;
  longClickable?: boolean;
  checked: boolean;
  focused: boolean;
  scrollable: boolean;
  isPassword: boolean;
  enabled: boolean;
}

export interface AndroidUiSnapshot {
  packageName: string;
  activityName?: string;
  screenWidth: number;
  screenHeight: number;
  elements: AndroidUiElement[];
  textBlocks: string[];
  hasScrollable: boolean;
  hasWebView: boolean;
  visualOnly: boolean;
  fingerprint: string;
  capturedAt: number;
}

interface RawXmlNode {
  attrs: Record<string, string>;
  bounds: AndroidUiBounds | null;
  children: RawXmlNode[];
  parent: RawXmlNode | null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrString)) !== null) {
    const key = match[1];
    const val = match[2] !== undefined ? match[2] : (match[3] ?? '');
    attrs[key] = decodeXmlEntities(val);
  }
  return attrs;
}

function parseBounds(raw?: string): AndroidUiBounds | null {
  if (!raw) return null;
  const m = raw.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  if (!m) return null;
  const x1 = Number.parseInt(m[1], 10);
  const y1 = Number.parseInt(m[2], 10);
  const x2 = Number.parseInt(m[3], 10);
  const y2 = Number.parseInt(m[4], 10);
  const w = x2 - x1;
  const h = y2 - y1;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return null;
  }
  return {
    x: x1,
    y: y1,
    w,
    h,
    cx: Math.round(x1 + w / 2),
    cy: Math.round(y1 + h / 2),
  };
}

function isTrue(val?: string): boolean {
  return val === 'true';
}

function cleanText(raw?: string): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim();
}

function shortResourceId(raw?: string): string {
  if (!raw) return '';
  const slashIdx = raw.lastIndexOf('/');
  return slashIdx >= 0 ? raw.slice(slashIdx + 1) : raw;
}

function isNodeInteractive(node: RawXmlNode): boolean {
  const a = node.attrs;
  const enabled = a.enabled !== 'false';
  if (!enabled || !node.bounds) return false;
  const cls = a.class ?? '';
  if (
    isTrue(a.clickable) ||
    isTrue(a['long-clickable']) ||
    isTrue(a.checkable) ||
    /EditText|AutoCompleteTextView|SeekBar/i.test(cls)
  ) {
    return true;
  }
  // Editable WebView / custom focused input
  if (isTrue(a.focusable) && /EditText|Spinner/i.test(cls)) {
    return true;
  }
  return false;
}

function collectNonInteractiveDescendantLabels(
  node: RawXmlNode,
  out: string[],
  maxItems = 5
): void {
  if (out.length >= maxItems) return;
  for (const child of node.children) {
    if (out.length >= maxItems) break;
    // Do not absorb text from nested separately clickable child controls (e.g. Install button inside a row card)
    if (isNodeInteractive(child)) continue;
    const t = cleanText(child.attrs.text);
    const d = cleanText(child.attrs['content-desc']);
    const chosen = t || d;
    if (chosen && !out.includes(chosen)) {
      out.push(chosen);
    }
    collectNonInteractiveDescendantLabels(child, out, maxItems);
  }
}

function classifyRole(node: RawXmlNode): AndroidElementRole {
  const a = node.attrs;
  const cls = a.class ?? '';
  if (isTrue(a.password)) return 'password';
  if (/EditText|AutoCompleteTextView/i.test(cls)) return 'input';
  if (/SeekBar|Slider/i.test(cls)) return 'slider';

  const parentCls = node.parent?.attrs.class ?? '';
  if (/Switch|ToggleButton/i.test(cls)) return 'switch';
  if (/RadioButton/i.test(cls) || /RadioGroup/i.test(parentCls)) return 'radio';
  if (/CheckBox|CheckedTextView/i.test(cls)) return 'checkbox';
  if (isTrue(a.checkable)) return 'checkbox';
  return 'button';
}

function parseXmlTree(xml: string): RawXmlNode[] {
  const roots: RawXmlNode[] = [];
  const stack: RawXmlNode[] = [];
  const tagRe = /<\/?([a-zA-Z0-9_.:-]+)([^>]*?)(\/?)>/g;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(xml)) !== null) {
    const full = match[0];
    const tagName = match[1];
    const attrPart = match[2] ?? '';
    const isSelfClosing = match[3] === '/';
    const isClosing = full.startsWith('</');

    if (tagName !== 'node') continue;

    if (isClosing) {
      stack.pop();
      continue;
    }

    const attrs = parseAttributes(attrPart);
    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    const node: RawXmlNode = {
      attrs,
      bounds: parseBounds(attrs.bounds),
      children: [],
      parent,
    };
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  return roots;
}

export function parseAndroidUiXml(
  xml: string,
  meta: {
    width: number;
    height: number;
    packageName?: string;
    activityName?: string;
  }
): AndroidUiSnapshot {
  const screenWidth = Math.max(100, meta.width || 1080);
  const screenHeight = Math.max(100, meta.height || 2400);
  const roots = parseXmlTree(xml);

  const elements: AndroidUiElement[] = [];
  const seenElKeys = new Set<string>();
  const textBlocks: string[] = [];
  const seenTexts = new Set<string>();
  const absorbedByClickable = new Set<string>();

  let detectedPackage = meta.packageName ?? '';
  let hasScrollable = false;
  let hasWebView = false;

  const visit = (node: RawXmlNode, insideClickableContainer: boolean) => {
    const a = node.attrs;
    const cls = a.class ?? '';
    const pkg = a.package ?? '';
    if (
      !detectedPackage &&
      pkg &&
      pkg !== 'com.android.systemui' &&
      pkg !== 'android'
    ) {
      detectedPackage = pkg;
    }
    if (/WebView/i.test(cls)) {
      hasWebView = true;
    }
    if (
      isTrue(a.scrollable) ||
      /ScrollView|RecyclerView|ListView|ViewPager/i.test(cls)
    ) {
      hasScrollable = true;
    }

    const b = node.bounds;
    const inViewport = Boolean(
      b &&
        b.cx >= 0 &&
        b.cy >= 0 &&
        b.cx <= screenWidth &&
        b.cy <= screenHeight &&
        b.w >= 4 &&
        b.h >= 4
    );

    const interactive = isNodeInteractive(node);

    if (interactive && inViewport && b && elements.length < 250) {
      const role = classifyRole(node);
      const rawText = cleanText(a.text);
      const rawDesc = cleanText(a['content-desc']);
      const rawHint = cleanText(a.hint);
      const resId = shortResourceId(a['resource-id']);

      const childLabels: string[] = [];
      collectNonInteractiveDescendantLabels(node, childLabels, 6);
      for (const lbl of childLabels) {
        absorbedByClickable.add(lbl.toLowerCase());
      }

      let label = rawText || rawDesc || childLabels.join(' · ') || rawHint || resId;
      if (role === 'password' && rawText && /^[•*]+$/.test(rawText)) {
        label = rawDesc || rawHint || resId || 'Wachtwoord';
      }
      label = cleanText(label).slice(0, 200);

      const dedupeKey = `${role}|${label.toLowerCase()}|${Math.round(b.cx / 10)}|${Math.round(b.cy / 10)}`;
      if ((label || role === 'input' || role === 'password' || role === 'slider') && !seenElKeys.has(dedupeKey)) {
        seenElKeys.add(dedupeKey);
        elements.push({
          id: elements.length + 1,
          role,
          label: label || (role === 'input' ? 'Tekstveld' : role),
          text: rawText,
          contentDesc: rawDesc,
          resourceId: resId,
          className: cls.split('.').pop() || cls,
          packageName: pkg || detectedPackage,
          bounds: b,
          clickable: isTrue(a.clickable),
          longClickable: isTrue(a['long-clickable']),
          checked: isTrue(a.checked),
          focused: isTrue(a.focused),
          scrollable: isTrue(a.scrollable),
          isPassword: isTrue(a.password),
          enabled: a.enabled !== 'false',
        });
      }
    } else if (!interactive && inViewport && !insideClickableContainer && textBlocks.length < 100) {
      const rawText = cleanText(a.text) || cleanText(a['content-desc']);
      if (
        rawText &&
        rawText.length >= 2 &&
        !/^[•*·|/_-]+$/.test(rawText) &&
        !absorbedByClickable.has(rawText.toLowerCase())
      ) {
        const clipped = rawText.slice(0, 320);
        const key = clipped.toLowerCase();
        if (!seenTexts.has(key)) {
          seenTexts.add(key);
          textBlocks.push(clipped);
        }
      }
    }

    const nextInsideClickable = insideClickableContainer || interactive;
    for (const child of node.children) {
      visit(child, nextInsideClickable);
    }
  };

  for (const root of roots) {
    visit(root, false);
  }

  const finalPackage = detectedPackage || meta.packageName || 'unknown';
  const visualOnly = elements.length <= 2 && textBlocks.length <= 1;
  const fpSource = [
    finalPackage,
    meta.activityName ?? '',
    textBlocks.slice(0, 12).join('|'),
    elements
      .slice(0, 50)
      .map((e) => `${e.role}:${e.label}:${e.checked ? 1 : 0}`)
      .join('|'),
  ].join('||');
  const fingerprint = crypto.createHash('sha1').update(fpSource).digest('hex').slice(0, 16);

  return {
    packageName: finalPackage,
    activityName: meta.activityName,
    screenWidth,
    screenHeight,
    elements,
    textBlocks,
    hasScrollable,
    hasWebView,
    visualOnly,
    fingerprint,
    capturedAt: Date.now(),
  };
}

export function isAndroidScreenVisualOnly(snap: AndroidUiSnapshot | null): boolean {
  if (!snap) return true;
  return snap.visualOnly;
}

export function findAndroidNodeByText(
  snap: AndroidUiSnapshot,
  query: string
): AndroidUiElement | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const candidates = (el: AndroidUiElement) =>
    [el.label, el.text, el.contentDesc, el.resourceId]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

  for (const el of snap.elements) {
    if (candidates(el).some((c) => c === q)) return el;
  }
  for (const el of snap.elements) {
    if (candidates(el).some((c) => c.startsWith(q))) return el;
  }
  for (const el of snap.elements) {
    if (candidates(el).some((c) => c.includes(q))) return el;
  }
  return null;
}

export function formatAndroidSnapshot(snap: AndroidUiSnapshot): string {
  const lines: string[] = [
    `[ANDROID TELEFOON] app=${snap.packageName}${snap.activityName ? ` (${snap.activityName})` : ''} | scherm=${snap.screenWidth}x${snap.screenHeight}${snap.hasScrollable ? ' | scrollbaar' : ''}${snap.hasWebView ? ' | WebView' : ''}`,
  ];

  if (snap.textBlocks.length > 0) {
    lines.push('[TEKST OP SCHERM]');
    for (const txt of snap.textBlocks.slice(0, 80)) {
      lines.push(`- ${txt}`);
    }
  }

  if (snap.elements.length > 0) {
    lines.push(`[ELEMENTEN (${snap.elements.length})]`);
    for (const el of snap.elements) {
      const flags: string[] = [];
      if (el.checked) flags.push('gekozen');
      if (el.focused) flags.push('focus');
      if (el.longClickable && !el.clickable) flags.push('long-click');
      if (el.scrollable) flags.push('scroll');
      const flagStr = flags.length ? ` [${flags.join(', ')}]` : '';
      lines.push(`[${el.id}] ${el.role} "${el.label}" (${el.bounds.cx}, ${el.bounds.cy})${flagStr}`);
    }
  } else {
    lines.push(
      '[ELEMENTEN (0)] Geen directe UI-elementen uit Android-boom leesbaar; bekijk de telefoonschermafbeelding of open eerst Play Store / de gewenste app.'
    );
  }

  return lines.join('\n');
}
