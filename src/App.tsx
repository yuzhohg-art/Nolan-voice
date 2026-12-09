import {
  BookOpen,
  Captions,
  FolderKanban,
  Home,
  Loader2,
  LogOut,
  Menu,
  Settings as SettingsIcon,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GlossaryView } from './components/GlossaryView';
import { HomeView, type NavTab } from './components/HomeView';
import { LoginScreen } from './components/LoginScreen';
import { ProjectsView } from './components/ProjectsView';
import { SettingsView } from './components/SettingsView';
import { SubtitlesView } from './components/SubtitlesView';
import { UploadView } from './components/UploadView';
import {
  auth,
  onAuthStateChanged,
  signOutStudio,
  type User,
} from './firebase';
import {
  fetchGlossary,
  fetchMediaTokenSession,
  fetchProject,
  fetchProjects,
  fetchSettings,
  repairProject,
  replaceGlossaryEntries,
  restoreProjectToServer,
  setAuthTokenProvider,
  setMediaToken,
  updateSettings,
} from './lib/api';
import {
  clearUserProjectsFromFirestore,
  deleteGlossaryEntryFromFirestore,
  deleteProjectFromFirestore,
  ensureUserProfileAndLoadSettings,
  loadUserGlossaryFromFirestore,
  loadUserProjectsFromFirestore,
  saveUserSettingsToFirestore,
  syncGlossaryEntryToFirestore,
  syncProjectToFirestore,
} from './lib/studioSync';
import type {
  AppSettings,
  GlossaryEntry,
  VideoProject,
} from './types';

setAuthTokenProvider(() =>
  auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve(null)
);

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'upload', label: 'Upload Video', icon: Upload },
  { id: 'subtitles', label: 'Subtitles', icon: Captions },
  { id: 'glossary', label: 'Glossary', icon: BookOpen },
  { id: 'projects', label: 'My Projects', icon: FolderKanban },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

const APP_LOGO_URL = '/assets/aistudio/4153f332a6d6433971df7ba6962e9a60_f4ca65db.jpg';

const DEFAULT_SETTINGS: AppSettings = {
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
};

function sortByUpdatedDesc(list: VideoProject[]): VideoProject[] {
  return [...list].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [avatarError, setAvatarError] = useState(false);

  const [projects, setProjects] = useState<VideoProject[]>([]);
  const [activeProject, setActiveProject] = useState<VideoProject | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [glossary, setGlossary] = useState<GlossaryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [repairingActive, setRepairingActive] = useState(false);
  const [repairBannerMsg, setRepairBannerMsg] = useState<string | null>(null);

  const glossaryRef = useRef<GlossaryEntry[]>([]);
  useEffect(() => {
    glossaryRef.current = glossary;
  }, [glossary]);

  // Listen to Firebase authentication state and strictly reset studio state between accounts
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setProjects([]);
      setActiveProject(null);
      setSettings(DEFAULT_SETTINGS);
      setGlossary([]);
      setMediaToken(null);
      setAvatarError(false);
      setRepairBannerMsg(null);

      if (!fbUser) {
        setUser(null);
        setLoading(false);
        setAuthReady(true);
        return;
      }

      if (!fbUser.emailVerified) {
        setUser(null);
        setAuthNotice(
          'Akoonkaaga email-kiisu weli lama xaqiijin (verified). Fadlan isticmaal Google account la xaqiijiyay.'
        );
        void signOutStudio();
        setLoading(false);
        setAuthReady(true);
        return;
      }

      setAuthNotice(null);
      setUser(fbUser);
      setAuthReady(true);
    });

    return () => unsub();
  }, []);

  // Refresh HMAC media token periodically while signed in
  useEffect(() => {
    if (!user) return;
    const interval = window.setInterval(() => {
      void fetchMediaTokenSession().catch(() => {
        // Ignore transient refresh failure; next request will retry
      });
    }, 45 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [user]);

  // Load user-owned settings, glossary, and projects once signed in
  useEffect(() => {
    if (!authReady || !user) return;
    const currentUser = user;
    let mounted = true;

    async function initStudio() {
      setLoading(true);
      try {
        await fetchMediaTokenSession();

        const [
          fsSettingsRes,
          fsProjectsRes,
          fsGlossaryRes,
          srvProjectsRes,
          srvSettingsRes,
          srvGlossaryRes,
        ] = await Promise.allSettled([
          ensureUserProfileAndLoadSettings(currentUser, DEFAULT_SETTINGS),
          loadUserProjectsFromFirestore(currentUser.uid),
          loadUserGlossaryFromFirestore(currentUser.uid),
          fetchProjects(),
          fetchSettings(),
          fetchGlossary(),
        ]);

        if (!mounted) return;

        const fsSettings =
          fsSettingsRes.status === 'fulfilled' ? fsSettingsRes.value : DEFAULT_SETTINGS;
        const srvSettings =
          srvSettingsRes.status === 'fulfilled' ? srvSettingsRes.value : null;

        const resolvedSettings = fsSettings ?? srvSettings ?? DEFAULT_SETTINGS;
        if (fsSettingsRes.status === 'fulfilled') {
          void updateSettings(fsSettings).catch(() => {});
        }

        // Merge glossary from Firestore & server
        const fsGlossary =
          fsGlossaryRes.status === 'fulfilled' ? fsGlossaryRes.value : [];
        const srvGlossary =
          srvGlossaryRes.status === 'fulfilled' ? srvGlossaryRes.value : [];

        const glossaryMap = new Map<string, GlossaryEntry>();
        for (const item of fsGlossary) glossaryMap.set(item.id, item);
        for (const item of srvGlossary) {
          if (!glossaryMap.has(item.id)) {
            glossaryMap.set(item.id, item);
            void syncGlossaryEntryToFirestore(currentUser.uid, item).catch(() => {});
          }
        }
        const mergedGlossary = Array.from(glossaryMap.values());
        if (mergedGlossary.length > srvGlossary.length) {
          void replaceGlossaryEntries(mergedGlossary).catch(() => {});
        }

        // Merge projects from Firestore & server
        const fsProjects =
          fsProjectsRes.status === 'fulfilled' ? fsProjectsRes.value : [];
        const srvProjects =
          srvProjectsRes.status === 'fulfilled' ? srvProjectsRes.value : [];

        const srvMap = new Map(srvProjects.map((p) => [p.id, p]));
        const fsMap = new Map(fsProjects.map((p) => [p.id, p]));
        const mergedMap = new Map<string, VideoProject>();

        for (const srvProj of srvProjects) {
          mergedMap.set(srvProj.id, srvProj);
          const fsMatch = fsMap.get(srvProj.id);
          const isSteady =
            srvProj.status !== 'queued' && srvProj.status !== 'processing';
          if (
            isSteady &&
            (!fsMatch || srvProj.updatedAt > fsMatch.updatedAt)
          ) {
            void syncProjectToFirestore(currentUser.uid, srvProj).catch(() => {});
          }
        }

        for (const fsProj of fsProjects) {
          const srvMatch = srvMap.get(fsProj.id);
          if (!srvMatch) {
            mergedMap.set(fsProj.id, fsProj);
            void restoreProjectToServer(fsProj).catch(() => {});
          } else if (
            srvMatch.status !== 'queued' &&
            srvMatch.status !== 'processing' &&
            fsProj.updatedAt > srvMatch.updatedAt &&
            fsProj.segments.length >= srvMatch.segments.length
          ) {
            mergedMap.set(fsProj.id, fsProj);
            void restoreProjectToServer(fsProj).catch(() => {});
          }
        }

        const mergedProjects = sortByUpdatedDesc(Array.from(mergedMap.values()));

        if (!mounted) return;
        setSettings({ ...resolvedSettings, glossary: mergedGlossary });
        setGlossary(mergedGlossary);
        setProjects(mergedProjects);

        const requestedId =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('project')
            : null;
        const matched = requestedId
          ? mergedProjects.find((p) => p.id === requestedId)
          : undefined;
        if (matched) {
          setActiveProject(matched);
          if (matched.segments.length > 0 || matched.status === 'completed') {
            setActiveTab('subtitles');
          }
        } else if (mergedProjects.length > 0) {
          setActiveProject(mergedProjects[0]);
        }
      } catch (err) {
        console.error('Failed to initialize user studio:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    void initStudio();
    return () => {
      mounted = false;
    };
  }, [authReady, user]);

  const applyProjectState = useCallback((project: VideoProject, isNew = false) => {
    setProjects((prev) =>
      isNew
        ? [project, ...prev.filter((p) => p.id !== project.id)]
        : prev.map((p) => (p.id === project.id ? project : p))
    );
    setActiveProject((cur) => (isNew || cur?.id === project.id ? project : cur));
  }, []);

  const handleProjectCreated = (project: VideoProject) => {
    applyProjectState(project, true);
    if (user) {
      void syncProjectToFirestore(user.uid, project).catch((err) =>
        console.error('Failed to sync new project:', err)
      );
    }
  };

  const handleProjectUpdated = (updated: VideoProject) => {
    applyProjectState(updated, false);
    if (
      user &&
      updated.status !== 'queued' &&
      updated.status !== 'processing'
    ) {
      void syncProjectToFirestore(user.uid, updated).catch((err) =>
        console.error('Failed to sync updated project:', err)
      );
    }
  };

  // Global polling for active processing jobs; only syncs to Firestore on completion or failure
  useEffect(() => {
    if (
      !user ||
      !activeProject ||
      (activeProject.status !== 'queued' && activeProject.status !== 'processing')
    ) {
      return;
    }

    const activeId = activeProject.id;
    const ownerUid = user.uid;
    const timer = window.setInterval(async () => {
      try {
        const fresh = await fetchProject(activeId);
        applyProjectState(fresh, false);
        if (fresh.status === 'completed' || fresh.status === 'failed') {
          window.clearInterval(timer);
          void syncProjectToFirestore(ownerUid, fresh).catch((err) =>
            console.error('Failed to sync finished job:', err)
          );
          if (fresh.status === 'completed') {
            setActiveTab('subtitles');
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [user, activeProject?.id, activeProject?.status, applyProjectState]);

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
    if (user) {
      void deleteProjectFromFirestore(user.uid, id).catch((err) =>
        console.error('Failed to delete Firestore project:', err)
      );
    }
  };

  const handleAllProjectsCleared = () => {
    setProjects([]);
    setActiveProject(null);
    if (user) {
      void clearUserProjectsFromFirestore(user.uid).catch((err) =>
        console.error('Failed to clear Firestore projects:', err)
      );
    }
  };

  const handleProjectsRefreshed = (freshList: VideoProject[]) => {
    setProjects(freshList);
    setActiveProject((cur) => {
      if (!cur) return freshList[0] ?? null;
      return freshList.find((p) => p.id === cur.id) ?? freshList[0] ?? null;
    });
    if (user) {
      for (const proj of freshList) {
        if (proj.status !== 'queued' && proj.status !== 'processing') {
          void syncProjectToFirestore(user.uid, proj).catch(() => {});
        }
      }
    }
  };

  const handleGlossaryUpdated = (next: GlossaryEntry[]) => {
    const prev = glossaryRef.current;
    setGlossary(next);
    setSettings((cur) => ({ ...cur, glossary: next }));

    if (!user) return;
    const prevMap = new Map(prev.map((g) => [g.id, g]));
    const nextMap = new Map(next.map((g) => [g.id, g]));

    for (const entry of next) {
      const old = prevMap.get(entry.id);
      if (
        !old ||
        old.sourceTerm !== entry.sourceTerm ||
        old.somaliTerm !== entry.somaliTerm ||
        old.category !== entry.category ||
        old.notes !== entry.notes ||
        Boolean(old.caseSensitive) !== Boolean(entry.caseSensitive)
      ) {
        void syncGlossaryEntryToFirestore(user.uid, entry).catch((err) =>
          console.error('Failed to sync glossary entry:', err)
        );
      }
    }

    for (const old of prev) {
      if (!nextMap.has(old.id)) {
        void deleteGlossaryEntryFromFirestore(user.uid, old.id).catch((err) =>
          console.error('Failed to delete glossary entry:', err)
        );
      }
    }
  };

  const handleSettingsSaved = (nextSettings: AppSettings) => {
    setSettings(nextSettings);
    if (user) {
      void saveUserSettingsToFirestore(user.uid, nextSettings).catch((err) =>
        console.error('Failed to save settings to Firestore:', err)
      );
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOutStudio();
    } finally {
      setSigningOut(false);
    }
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

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#090A0F] text-[#F1F3F9] flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-[#7C5CFF]" />
        <div className="text-xs text-[#8D95B0]">Hubinta akoonkaaga Studio...</div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen externalError={authNotice} />;
  }

  const currentNavLabel =
    NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Home';
  const userInitial = (user.displayName || user.email || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  const renderUserAccountCard = () => (
    <div className="p-3.5 border-t border-white/10 space-y-2.5">
      <div className="flex items-center gap-2.5 min-w-0">
        {user.photoURL && !avatarError ? (
          <img
            src={user.photoURL}
            alt={user.displayName || 'Account'}
            referrerPolicy="no-referrer"
            onError={() => setAvatarError(true)}
            className="w-8 h-8 rounded-lg object-cover ring-1 ring-white/15 shrink-0"
          />
        ) : (
          <div className="w-8 h-8 rounded-lg bg-[#7C5CFF]/25 border border-[#7C5CFF]/40 flex items-center justify-center text-xs font-bold text-white shrink-0">
            {userInitial}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-white truncate">
            {user.displayName || 'Studio User'}
          </div>
          <div className="text-[11px] text-[#8D95B0] truncate">{user.email}</div>
        </div>
      </div>
      <button
        type="button"
        disabled={signingOut}
        onClick={handleSignOut}
        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 bg-[#151824] hover:bg-white/10 text-xs font-medium text-[#D7DCF0] transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
      >
        {signingOut ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <LogOut className="w-3.5 h-3.5" />
        )}
        Ka bax (Sign Out)
      </button>
    </div>
  );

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
          <div className="px-4 py-3 border-t border-white/10 space-y-1">
            <div className="text-[11px] text-[#7D859E]">Active Project</div>
            <div className="text-xs font-medium text-white truncate">
              {activeProject.title}
            </div>
            <div className="text-[11px] text-[#8D95B0] font-mono tabular-nums">
              {activeProject.segments.length} lines · {activeProject.status}
            </div>
          </div>
        )}

        {renderUserAccountCard()}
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
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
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
            {renderUserAccountCard()}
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
                  onGlossaryUpdated={handleGlossaryUpdated}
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
                  onSettingsSaved={handleSettingsSaved}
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
