import { describe, expect, it } from 'vitest';
import {
  escapeAdbInputText,
  parseNotificationsDump,
  resolveAndroidAppPackage,
} from '../src/main/android/AndroidDriver';
import {
  getTemurinJreUrl,
  parseRepositoryCmdlineToolsUrl,
  patchAvdConfigIni,
  resolveAndroidAbi,
} from '../src/main/android/AndroidProvisioner';
import {
  findAndroidNodeByText,
  formatAndroidSnapshot,
  isAndroidScreenVisualOnly,
  parseAndroidUiXml,
} from '../src/main/android/AndroidUiDistiller';

describe('AndroidUiDistiller & helpers', () => {
  it('parses clickable containers, decodes XML entities, detects passwords, and computes center bounds', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <node package="com.iproyal.android" class="android.widget.FrameLayout" bounds="[0,0][1080,2400]" clickable="false">
    <node package="com.iproyal.android" class="android.widget.TextView" text="Pawns.app &amp; Survey Portal" bounds="[48,120][1032,200]" clickable="false" />
    <node package="com.iproyal.android" class="android.widget.EditText" resource-id="com.iproyal.android:id/emailInput" text="" content-desc="E-mail &quot;adres&quot;" bounds="[48,240][1032,360]" clickable="true" focusable="true" focused="true" />
    <node package="com.iproyal.android" class="android.widget.EditText" resource-id="com.iproyal.android:id/pwInput" text="••••••" bounds="[48,390][1032,510]" clickable="true" password="true" />
    <node package="com.iproyal.android" class="android.view.ViewGroup" resource-id="com.iproyal.android:id/surveyCard1" bounds="[48,560][1032,760]" clickable="true">
      <node package="com.iproyal.android" class="android.widget.TextView" text="Dagelijkse voorkeur &apos;26" bounds="[80,590][900,640]" clickable="false" />
      <node package="com.iproyal.android" class="android.widget.TextView" text="Verdien €0,85" bounds="[80,650][500,700]" clickable="false" />
    </node>
    <node package="com.iproyal.android" class="android.widget.CheckBox" text="Akkoord met voorwaarden" bounds="[48,800][1032,880]" clickable="true" checkable="true" checked="true" />
    <node package="com.iproyal.android" class="android.widget.ScrollView" bounds="[0,520][1080,2100]" scrollable="true" />
  </node>
</hierarchy>`;

    const snap = parseAndroidUiXml(xml, {
      width: 1080,
      height: 2400,
      activityName: 'MainActivity',
    });

    expect(snap.packageName).toBe('com.iproyal.android');
    expect(snap.activityName).toBe('MainActivity');
    expect(snap.hasScrollable).toBe(true);
    expect(snap.hasWebView).toBe(false);
    expect(isAndroidScreenVisualOnly(snap)).toBe(false);
    expect(snap.textBlocks).toContain('Pawns.app & Survey Portal');

    const emailEl = findAndroidNodeByText(snap, 'E-mail "adres"');
    expect(emailEl).not.toBeNull();
    expect(emailEl?.role).toBe('input');
    expect(emailEl?.bounds.cx).toBe(540);
    expect(emailEl?.bounds.cy).toBe(300);
    expect(emailEl?.focused).toBe(true);

    const pwEl = snap.elements.find((e) => e.isPassword);
    expect(pwEl).toBeDefined();
    expect(pwEl?.role).toBe('password');
    expect(pwEl?.label).toBe('pwInput');

    const card = findAndroidNodeByText(snap, "Dagelijkse voorkeur '26");
    expect(card).not.toBeNull();
    expect(card?.role).toBe('button');
    expect(card?.label).toContain("Dagelijkse voorkeur '26");
    expect(card?.label).toContain('Verdien €0,85');
    expect(card?.bounds.cx).toBe(540);
    expect(card?.bounds.cy).toBe(660);

    const cb = findAndroidNodeByText(snap, 'Akkoord met');
    expect(cb?.role).toBe('checkbox');
    expect(cb?.checked).toBe(true);

    const formatted = formatAndroidSnapshot(snap);
    expect(formatted).toContain('[ANDROID TELEFOON] app=com.iproyal.android (MainActivity)');
    expect(formatted).toContain('scrollbaar');
    expect(formatted).toContain('Dagelijkse voorkeur');
  });

  it('flags empty or WebView-only screens without readable text as visualOnly', () => {
    const webViewXml = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <node package="com.iproyal.android" class="android.webkit.WebView" bounds="[0,80][1080,2300]" clickable="true" scrollable="true" />
</hierarchy>`;

    const snap = parseAndroidUiXml(webViewXml, { width: 1080, height: 2400 });
    expect(snap.hasWebView).toBe(true);
    expect(snap.hasScrollable).toBe(true);
    expect(isAndroidScreenVisualOnly(snap)).toBe(true);
    expect(isAndroidScreenVisualOnly(null)).toBe(true);
  });

  it('resolves Play Store, Pawns.app, WhatsApp, Instagram packages and escapes ADB input text', () => {
    expect(resolveAndroidAppPackage('Pawns.app')).toBe('com.iproyal.android');
    expect(resolveAndroidAppPackage('pawns app')).toBe('com.iproyal.android');
    expect(resolveAndroidAppPackage('WhatsApp')).toBe('com.whatsapp');
    expect(resolveAndroidAppPackage('Instagram')).toBe('com.instagram.android');
    expect(resolveAndroidAppPackage('Play Store')).toBe('com.android.vending');
    expect(resolveAndroidAppPackage('com.custom.app')).toBe('com.custom.app');

    expect(escapeAdbInputText('Hallo wereld!')).toBe('Hallo%swereld\\!');
    expect(escapeAdbInputText('café@test.nl')).toBe('cafe@test.nl');
    expect(escapeAdbInputText('a&b;c')).toBe('a\\&b\\;c');
  });

  it('parses Android notifications and excludes system packages', () => {
    const dump = `
NotificationRecord(0x1 pkg=com.android.systemui id=1)
  extras={android.title=String (System) android.text=String (Ignore)}
NotificationRecord(0x2 pkg=com.iproyal.android id=99)
  extras={android.title=String (Nieuwe enquête!) android.text=String (Verdien $1.20 in 5 min)}
NotificationRecord(0x3 pkg=com.whatsapp id=12)
  extras={android.title=String (Code) android.bigText=String (Je code is 482910)}
`;
    const list = parseNotificationsDump(dump);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      pkg: 'com.iproyal.android',
      title: 'Nieuwe enquête!',
      text: 'Verdien $1.20 in 5 min',
    });
    expect(list[1]).toEqual({
      pkg: 'com.whatsapp',
      title: 'Code',
      text: 'Je code is 482910',
    });
  });

  it('parses cmdline-tools XML URL, resolves Temurin/ABI, and patches AVD config.ini for Play Store', () => {
    const repoXml = `
<sdk:sdk-repository>
  <remotePackage path="cmdline-tools;latest">
    <archives>
      <archive><host-os>linux</host-os><complete><url>commandlinetools-linux-99999_latest.zip</url></complete></archive>
      <archive><host-os>windows</host-os><complete><url>commandlinetools-win-99999_latest.zip</url></complete></archive>
      <archive><host-os>macosx</host-os><complete><url>commandlinetools-mac-99999_latest.zip</url></complete></archive>
    </archives>
  </remotePackage>
</sdk:sdk-repository>`;

    expect(parseRepositoryCmdlineToolsUrl(repoXml, 'win32')).toBe(
      'https://dl.google.com/android/repository/commandlinetools-win-99999_latest.zip'
    );
    expect(parseRepositoryCmdlineToolsUrl(repoXml, 'linux')).toBe(
      'https://dl.google.com/android/repository/commandlinetools-linux-99999_latest.zip'
    );
    expect(parseRepositoryCmdlineToolsUrl(repoXml, 'darwin')).toBe(
      'https://dl.google.com/android/repository/commandlinetools-mac-99999_latest.zip'
    );

    expect(resolveAndroidAbi('win32', 'x64')).toBe('x86_64');
    expect(resolveAndroidAbi('darwin', 'arm64')).toBe('arm64-v8a');
    expect(getTemurinJreUrl('win32', 'x64')).toBe(
      'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jre/hotspot/normal/eclipse'
    );

    const patched = patchAvdConfigIni('PlayStore.enabled=false\nhw.ramSize=1536\n', {
      abi: 'x86_64',
      apiLevel: 34,
    });
    expect(patched).toContain('PlayStore.enabled=true');
    expect(patched).toContain('hw.ramSize=4096');
    expect(patched).toContain('image.sysdir.1=system-images/android-34/google_apis_playstore/x86_64/');
  });
});
