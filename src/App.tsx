import {
  BookOpen,
  Captions,
  FolderKanban,
  Home,
  Loader2,
  Menu,
  Settings as SettingsIcon,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { GlossaryView } from './components/GlossaryView';
import { HomeView, type NavTab } from './components/HomeView';
import { ProjectsView } from './components/ProjectsView';
import { SettingsView } from './components/SettingsView';
import { SubtitlesView } from './components/SubtitlesView';
import { UploadView } from './components/UploadView';
import {
  fetchProject,
  fetchProjects,
  fetchSettings,
  repairProject,
} from './lib/api';
import type {
  AppSettings,
  GlossaryEntry,
  VideoProject,
} from './types';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'upload', label: 'Upload Video', icon: Upload },
  { id: 'subtitles', label: 'Subtitles', icon: Captions },
  { id: 'glossary', label: 'Glossary', icon: BookOpen },
  { id: 'projects', label: 'My Projects', icon: FolderKanban },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

const APP_LOGO_URL = '/assets/aistudio/4153f332a6d6433971df7ba6962e9a60_f4ca65db.jpg';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [logoError, setLogoError] = useState(false);

  const [projects, setProjects] = useState<VideoProject[]>([]);
  const [activeProject, setActiveProject] = useState<VideoProject | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    defaultDialect: 'standard',
    defaultVoiceId: 'somali-male',
    defaultVoiceProvider: 'gemini-tts',
    defaultQuality: '1080p',
    defaultSubtitleStyle: {
      fontFamily: 'Plus Jakarta Sans',
      fontSize: 28,
      textColor: '#FFFFFF',
      backgroundOpacity: 0.72,
      position: 'bottom',
      subtitlePlacement: 'below-video',
      bold: true,
      outline: true,
      showOriginalText: true,
      wordHighlight: true,
    },
    glossary: [],
  });
  const [glossary, setGlossary] = useState<GlossaryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [repairingActive, setRepairingActive] = useState(false);
  const [repairBannerMsg, setRepairBannerMsg] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    async function init() {
      try {
        const [projList, appSettings] = await Promise.all([
          fetchProjects(),
          fetchSettings(),
        ]);
        if (!mounted) return;
        setProjects(projList);
        const requestedId =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('project')
            : null;
        const matched = requestedId
          ? projList.find((p) => p.id === requestedId)
          : undefined;
        if (matched) {
          setActiveProject(matched);
          if (matched.segments.length > 0 || matched.status === 'completed') {
            setActiveTab('subtitles');
          }
        } else if (projList.length > 0) {
          setActiveProject(projList[0]);
        }
        setSettings(appSettings);
        setGlossary(appSettings.glossary ?? []);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    void init();
    return () => {
      mounted = false;
    };
  }, []);

  const handleProjectCreated = (project: VideoProject) => {
    setProjects((prev) => [project, ...prev.filter((p) => p.id !== project.id)]);
    setActiveProject(project);
  };

  const handleProjectUpdated = (updated: VideoProject) => {
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    setActiveProject((cur) => (cur?.id === updated.id ? updated : cur));
  };

  // Global polling for active processing jobs; auto-opens Subtitles Studio on completion
  useEffect(() => {
    if (
      !activeProject ||
      (activeProject.status !== 'queued' && activeProject.status !== 'processing')
    ) {
      return;
    }

    const activeId = activeProject.id;
    const timer = window.setInterval(async () => {
      try {
        const fresh = await fetchProject(activeId);
        handleProjectUpdated(fresh);
        if (fresh.status === 'completed') {
          window.clearInterval(timer);
          setActiveTab('subtitles');
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [activeProject?.id, activeProject?.status]);

  const handleSelectProject = (project: VideoProject, targetTab?: NavTab) => {
    setActiveProject(project);
    if (targetTab) {
      setActiveTab(targetTab);
    }
    setMobileMenuOpen(false);
  };

  const handleProjectDeleted = (id: string) => {
    setProjects((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (activeProject?.id === id) {
        setActiveProject(next[0] ?? null);
      }
      return next;
    });
  };

  const handleAllProjectsCleared = () => {
    setProjects([]);
    setActiveProject(null);
  };

  const handleProjectsRefreshed = (freshList: VideoProject[]) => {
    setProjects(freshList);
    setActiveProject((cur) => {
      if (!cur) return freshList[0] ?? null;
      return freshList.find((p) => p.id === cur.id) ?? freshList[0] ?? null;
    });
  };

  const activeHasIssue = Boolean(
    activeProject &&
      (activeProject.status === 'failed' ||
        (activeProject.status === 'completed' && activeProject.segments.length === 0))
  );

  const handleAutoRepairActive = async () => {
    if (!activeProject || repairingActive) return;
    setRepairingActive(true);
    setRepairBannerMsg(null);
    try {
      const res = await repairProject(activeProject.id);
      handleProjectUpdated(res.project);
      setRepairBannerMsg(
        res.action === 'reprocessed'
          ? 'Ciladda waa la hagaajiyay — AI pipeline-ka ayaa dib u bilaabmay.'
          : 'Qoraalka iyo waqtiga subtitle-ka waa la hagaajiyay.'
      );
      window.setTimeout(() => setRepairBannerMsg(null), 5000);
    } catch (err) {
      setRepairBannerMsg(
        err instanceof Error ? err.message : 'Auto-repair could not complete.'
      );
    } finally {
      setRepairingActive(false);
    }
  };

  const currentNavLabel =
    NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Home';

  return (
    <div className="min-h-screen bg-[#090A0F] text-[#F1F3F9] flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:fixed lg:inset-y-0 border-r border-white/10 bg-[#0D0E14]">
        <div className="h-16 px-5 flex items-center border-b border-white/10">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 font-display"
          >
            {!logoError && (
              <img
                src={APP_LOGO_URL}
                alt="NOLAN VOICE"
                referrerPolicy="no-referrer"
                onError={() => setLogoError(true)}
                className="w-8 h-8 rounded-lg object-cover ring-1 ring-white/15 shrink-0"
              />
            )}
            <span>NOLAN VOICE</span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#7C5CFF]/15 text-white'
                    : 'text-[#8D95B0] hover:text-white hover:bg-white/[0.04]'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-[#7C5CFF]' : 'text-[#7C84A0]'
                  }`}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {activeProject && (
          <div className="p-4 border-t border-white/10 space-y-1">
            <div className="text-[11px] text-[#7D859E]">Active Project</div>
            <div className="text-xs font-medium text-white truncate">
              {activeProject.title}
            </div>
            <div className="text-[11px] text-[#8D95B0] font-mono tabular-nums">
              {activeProject.segments.length} lines · {activeProject.status}
            </div>
          </div>
        )}
      </aside>

      {/* Mobile Drawer Navigation */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-[#0D0E14] border-r border-white/10 flex flex-col z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-white/10">
              <div className="flex items-center gap-2.5 whitespace-nowrap">
                {!logoError && (
                  <img
                    src={APP_LOGO_URL}
                    alt="NOLAN VOICE"
                    referrerPolicy="no-referrer"
                    onError={() => setLogoError(true)}
                    className="w-7 h-7 rounded-lg object-cover ring-1 ring-white/15 shrink-0"
                  />
                )}
                <span className="text-base font-bold text-white font-display">
                  NOLAN VOICE
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[#9BA3BE]"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                      active
                        ? 'bg-[#7C5CFF]/15 text-white'
                        : 'text-[#8D95B0] hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-60 flex flex-col min-w-0">
        {/* Clean Top Header */}
        <header className="h-16 px-4 sm:px-6 lg:px-8 border-b border-white/10 bg-[#090A0F]/95 backdrop-blur-sm sticky top-0 z-30 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden w-9 h-9 rounded-lg border border-white/10 flex items-center justify-center text-white"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-[#7D859E] hidden sm:inline whitespace-nowrap">
                Studio
              </span>
              <span className="text-[#7D859E] hidden sm:inline">/</span>
              <span className="font-semibold text-white truncate">
                {currentNavLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('upload')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              New Video
            </button>
          </div>
        </header>

        {(activeHasIssue || repairBannerMsg) && (
          <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 sm:px-6 lg:px-8 py-2.5">
            <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-amber-100 min-w-0">
                <span className="font-semibold">
                  {repairBannerMsg ||
                    activeProject?.errorMessage ||
                    'Cilad ayaa ka dhacday mashruucan.'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {activeHasIssue && (
                  <button
                    type="button"
                    disabled={repairingActive}
                    onClick={handleAutoRepairActive}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60"
                  >
                    {repairingActive ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Wrench className="w-3.5 h-3.5" />
                    )}
                    {repairingActive
                      ? 'Hagaajinaya...'
                      : 'Hagaaji Ciladda (Auto-Repair)'}
                  </button>
                )}
                {repairBannerMsg && !activeHasIssue && (
                  <button
                    type="button"
                    onClick={() => setRepairBannerMsg(null)}
                    aria-label="Dismiss notice"
                    className="w-7 h-7 rounded-md flex items-center justify-center text-amber-200 hover:bg-white/10"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {loading ? (
            <div className="space-y-4">
              <div className="h-44 rounded-xl bg-white/[0.04] animate-pulse" />
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="h-28 rounded-xl bg-white/[0.04] animate-pulse" />
                <div className="h-28 rounded-xl bg-white/[0.04] animate-pulse" />
                <div className="h-28 rounded-xl bg-white/[0.04] animate-pulse" />
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'home' && (
                <HomeView
                  projects={projects}
                  onNavigate={setActiveTab}
                  onSelectProject={handleSelectProject}
                />
              )}
              {activeTab === 'upload' && (
                <UploadView
                  settings={settings}
                  activeProject={activeProject}
                  glossaryCount={glossary.length}
                  onProjectCreated={handleProjectCreated}
                  onProjectUpdated={handleProjectUpdated}
                  onNavigate={setActiveTab}
                />
              )}
              {activeTab === 'subtitles' && (
                <SubtitlesView
                  project={activeProject}
                  glossary={glossary}
                  onProjectUpdated={handleProjectUpdated}
                  onNavigate={setActiveTab}
                />
              )}
              {activeTab === 'glossary' && (
                <GlossaryView
                  glossary={glossary}
                  activeProject={activeProject}
                  onGlossaryUpdated={(next) => {
                    setGlossary(next);
                    setSettings((cur) => ({ ...cur, glossary: next }));
                  }}
                  onProjectUpdated={handleProjectUpdated}
                  onNavigate={setActiveTab}
                />
              )}
              {activeTab === 'projects' && (
                <ProjectsView
                  projects={projects}
                  activeProjectId={activeProject?.id}
                  onSelectProject={handleSelectProject}
                  onProjectDeleted={handleProjectDeleted}
                  onAllCleared={handleAllProjectsCleared}
                  onNavigate={setActiveTab}
                />
              )}
              {activeTab === 'settings' && (
                <SettingsView
                  settings={settings}
                  onSettingsSaved={setSettings}
                  onAllCleared={handleAllProjectsCleared}
                  onProjectsRefreshed={handleProjectsRefreshed}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
