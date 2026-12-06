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
  UserCog,
  X,
} from 'lucide-react';
import type {
  AgentBrainData,
  AgentProfile,
  AgentStatus,
  BrowserBounds,
  LearnedLessonCategory,
  ProviderConfig,
  TabInfo,
} from '../../shared/types';
import { AgentBrainPanel } from './AgentBrainPanel';
import { AgentProfileEditor } from './AgentProfileEditor';

interface BrowserPaneProps {
  widthPx: number;
  rightTab: 'browser' | 'profile' | 'brain';
  onChangeRightTab: (tab: 'browser' | 'profile' | 'brain') => void;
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

export const BrowserPane: React.FC<BrowserPaneProps> = ({
  widthPx,
  rightTab,
  onChangeRightTab,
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
            <span>Brein</span>
            {brain.lessons.length > 0 && (
              <span className="pill-badge tabular-nums" style={{ marginLeft: 2 }}>
                {brain.lessons.length}
              </span>
            )}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="header-chip"
            onClick={onToggleSpeed}
            title="Schakel tussen Snel en Natuurlijk tempo"
          >
            <Gauge size={13} />
            <span>{profile.speedMode === 'fast' ? 'Snel' : 'Natuurlijk'}</span>
          </button>

          {agentStatus === 'running' && (
            <button
              type="button"
              className="header-chip active"
              onClick={onPauseAgent}
              title="Pauzeer agent en neem browser over"
            >
              <Pause size={12} />
              <span>Overnemen</span>
            </button>
          )}
          {(agentStatus === 'paused' || agentStatus === 'waiting_for_user') && (
            <button
              type="button"
              className="btn-primary"
              style={{ height: 28, fontSize: 12, padding: '0 10px' }}
              onClick={onResumeAgent}
            >
              <Play size={12} />
              <span>Hervat</span>
            </button>
          )}
        </div>
      </div>

      {rightTab === 'browser' ? (
        <>
          <div className="browser-tabstrip">
            {tabs.map((tab) => (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                className={`browser-tab ${tab.id === activeTab?.id ? 'active' : ''}`}
                onClick={() => onSwitchTab(tab.id)}
              >
                <span className="browser-tab-title">
                  {tab.loading ? 'Laden… ' : ''}
                  {tab.title || 'Nieuw tabblad'}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 18, height: 18 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title="Tabblad sluiten"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              onClick={onOpenTab}
              title="Nieuw tabblad openen"
            >
              <Plus size={14} />
            </button>
          </div>

          <div className="browser-navbar">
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
              <RotateCw size={13} />
            </button>

            <form
              style={{ flex: 1, display: 'flex' }}
              onSubmit={(e) => {
                e.preventDefault();
                if (urlInput.trim()) onNavigate(urlInput.trim());
              }}
            >
              <input
                className="url-input"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Typ een URL (bijv. https://...) en druk Enter"
              />
            </form>
          </div>

          <div
            id="browser-viewport-host"
            ref={hostRef}
            className="browser-viewport-host"
          />
        </>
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
