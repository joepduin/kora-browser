import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Gauge,
  Globe,
  Pause,
  Play,
  Plus,
  RotateCw,
  ShieldCheck,
  Smartphone,
  UserCog,
  X,
  Zap,
} from 'lucide-react';
import type {
  AgentBrainData,
  AgentProfile,
  AgentSpeedMode,
  AgentStatus,
  AndroidPhoneStatus,
  BrowserBounds,
  LearnedLessonCategory,
  ProviderConfig,
  TabInfo,
} from '../../shared/types';
import { AgentBrainPanel } from './AgentBrainPanel';
import { AgentProfileEditor } from './AgentProfileEditor';
import { AndroidPhonePane } from './AndroidPhonePane';

interface BrowserPaneProps {
  widthPx: number;
  rightTab: 'browser' | 'phone' | 'profile' | 'brain';
  onChangeRightTab: (tab: 'browser' | 'phone' | 'profile' | 'brain') => void;
  androidStatus?: AndroidPhoneStatus | null;
  onAndroidStatusChange?: (status: AndroidPhoneStatus) => void;
  profile: AgentProfile;
  infoMarkdown: string;
  brain: AgentBrainData;
  providers: ProviderConfig[];
  canDeleteAgent: boolean;
  agentStatus: AgentStatus;
  tabs: TabInfo[];
  activeTabId: string | null;
  onViewportBoundsChange: (bounds: BrowserBounds) => void;
  onOpenTab: () => void;
  onSwitchTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNavigate: (url: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onToggleSpeed: () => void;
  onPauseAgent: () => void;
  onResumeAgent: () => void;
  onSaveProfile: (patch: Partial<AgentProfile>) => Promise<void>;
  onSaveInfo: (markdown: string) => Promise<void>;
  onDeleteAgent: () => Promise<void>;
  onAddLesson: (input: { domain: string; category: LearnedLessonCategory; lesson: string }) => Promise<void>;
  onDeleteLesson: (lessonId: string) => Promise<void>;
}

const SPEED_BADGE: Record<AgentSpeedMode, { label: string; title: string }> = {
  balanced: {
    label: 'Anti-speeder',
    title: 'Klik om tempo te wisselen (Anti-speeder → Snel → Natuurlijk)',
  },
  fast: {
    label: 'Snel',
    title: 'Klik om tempo te wisselen (Snel → Natuurlijk → Anti-speeder)',
  },
  natural: {
    label: 'Natuurlijk',
    title: 'Klik om tempo te wisselen (Natuurlijk → Anti-speeder → Snel)',
  },
};

export const BrowserPane: React.FC<BrowserPaneProps> = ({
  widthPx,
  rightTab,
  onChangeRightTab,
  androidStatus,
  onAndroidStatusChange,
  profile,
  infoMarkdown,
  brain,
  providers,
  canDeleteAgent,
  agentStatus,
  tabs,
  activeTabId,
  onViewportBoundsChange,
  onOpenTab,
  onSwitchTab,
  onCloseTab,
  onNavigate,
  onGoBack,
  onGoForward,
  onReload,
  onToggleSpeed,
  onPauseAgent,
  onResumeAgent,
  onSaveProfile,
  onSaveInfo,
  onDeleteAgent,
  onAddLesson,
  onDeleteLesson,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const [urlInput, setUrlInput] = useState(activeTab?.url ?? 'about:blank');

  useEffect(() => {
    setUrlInput(activeTab?.url ?? 'about:blank');
  }, [activeTab?.id, activeTab?.url]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || rightTab !== 'browser') return;

    const emit = () => {
      const r = el.getBoundingClientRect();
      onViewportBoundsChange({
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
    };

    emit();
    const ro = new ResizeObserver(emit);
    ro.observe(el);
    window.addEventListener('resize', emit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', emit);
    };
  }, [rightTab, widthPx, profile.id, onViewportBoundsChange]);

  const speedInfo = SPEED_BADGE[profile.speedMode] ?? SPEED_BADGE.balanced;

  return (
    <aside className="right-pane" style={{ width: widthPx }}>
      <div className="right-pane-header">
        <div className="pane-tabs">
          <button
            type="button"
            className={`pane-tab ${rightTab === 'browser' ? 'active' : ''}`}
            onClick={() => onChangeRightTab('browser')}
          >
            <Globe size={13} />
            <span>Browser</span>
          </button>
          <button
            type="button"
            className={`pane-tab ${rightTab === 'phone' ? 'active' : ''}`}
            onClick={() => onChangeRightTab('phone')}
            title="Gedeelde Android telefoon (Google Play Store)"
          >
            <Smartphone size={13} />
            <span>Telefoon</span>
            {androidStatus?.running && (
              <span className="status-dot running" style={{ width: 6, height: 6 }} />
            )}
          </button>
          <button
            type="button"
            className={`pane-tab ${rightTab === 'profile' ? 'active' : ''}`}
            onClick={() => onChangeRightTab('profile')}
          >
            <UserCog size={13} />
            <span>Profiel</span>
          </button>
          <button
            type="button"
            className={`pane-tab ${rightTab === 'brain' ? 'active' : ''}`}
            onClick={() => onChangeRightTab('brain')}
          >
            <Brain size={13} />
            <span>Brein ({brain.lessons.length})</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="header-chip"
            title={speedInfo.title}
            onClick={onToggleSpeed}
          >
            {profile.speedMode === 'fast' ? (
              <Zap size={12} />
            ) : profile.speedMode === 'natural' ? (
              <Gauge size={12} />
            ) : (
              <ShieldCheck size={12} />
            )}
            <span>{speedInfo.label}</span>
          </button>

          {agentStatus === 'running' ? (
            <button
              type="button"
              className="header-chip"
              title="Pauzeer AI en bedien browser zelf"
              onClick={onPauseAgent}
            >
              <Pause size={12} />
              <span>Overnemen</span>
            </button>
          ) : agentStatus === 'paused' || agentStatus === 'waiting_for_user' ? (
            <button
              type="button"
              className="btn-primary"
              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              onClick={onResumeAgent}
            >
              <Play size={12} />
              <span>Hervat</span>
            </button>
          ) : null}
        </div>
      </div>

      {rightTab === 'browser' ? (
        <>
          <div className="browser-tab-strip">
            {tabs.map((tab) => (
              <div
                key={tab.id}
                className={`browser-tab-pill ${tab.id === activeTab?.id ? 'active' : ''}`}
                onClick={() => onSwitchTab(tab.id)}
              >
                <span className="browser-tab-title">
                  {tab.loading ? 'Laden…' : tab.title || 'Nieuw tabblad'}
                </span>
                {tabs.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 16, height: 16 }}
                    title="Tab sluiten"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              title="Nieuw tabblad"
              onClick={onOpenTab}
            >
              <Plus size={13} />
            </button>
          </div>

          <form
            className="browser-navbar"
            onSubmit={(e) => {
              e.preventDefault();
              onNavigate(urlInput);
            }}
          >
            <button
              type="button"
              className="icon-btn"
              disabled={!activeTab?.canGoBack}
              onClick={onGoBack}
              title="Terug"
            >
              <ArrowLeft size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!activeTab?.canGoForward}
              onClick={onGoForward}
              title="Vooruit"
            >
              <ArrowRight size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onReload}
              title="Vernieuwen"
            >
              <RotateCw size={14} />
            </button>
            <input
              className="url-input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Typ een URL (bijv. https://…)"
            />
          </form>

          <div className="browser-viewport-host" ref={hostRef}>
            {(!activeTab || activeTab.url === 'about:blank') && (
              <div className="browser-placeholder">
                <Globe size={28} />
                <strong style={{ color: 'var(--text-primary)', fontSize: 14 }}>
                  Geïsoleerde sessie · {profile.name}
                </strong>
                <span style={{ fontSize: 12.5, maxWidth: 320 }}>
                  Typ hierboven een URL of geef de agent een opdracht in de chat om een survey te starten.
                </span>
              </div>
            )}
          </div>
        </>
      ) : rightTab === 'phone' ? (
        <AndroidPhonePane
          status={androidStatus ?? null}
          active={rightTab === 'phone'}
          onStatusChange={onAndroidStatusChange}
        />
      ) : rightTab === 'profile' ? (
        <AgentProfileEditor
          profile={profile}
          infoMarkdown={infoMarkdown}
          providers={providers}
          canDelete={canDeleteAgent}
          onSaveProfile={onSaveProfile}
          onSaveInfo={onSaveInfo}
          onDeleteAgent={onDeleteAgent}
        />
      ) : (
        <AgentBrainPanel
          agentName={profile.name}
          brain={brain}
          onAddLesson={onAddLesson}
          onDeleteLesson={onDeleteLesson}
        />
      )}
    </aside>
  );
};
