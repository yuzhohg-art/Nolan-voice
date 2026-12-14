import {
  Bell,
  BookOpen,
  Captions,
  FolderKanban,
  Home,
  Loader2,
  LogOut,
  MapPin,
  Menu,
  Settings as SettingsIcon,
  ShieldCheck,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminView } from './components/AdminView';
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
  fetchAdminOverview,
  fetchGlossary,
  fetchMediaTokenSession,
  fetchProject,
  fetchProjects,
  fetchSettings,
  repairProject,
  replaceGlossaryEntries,
  resolveGeoCoordinates,
  restoreProjectToServer,
  sendPresenceHeartbeat,
  sendPresenceOffline,
  setAuthTokenProvider,
  setMediaToken,
  updateSettings,
} from './lib/api';
import {
  ADMIN_EMAIL,
  clearUserProjectsFromFirestore,
  deleteGlossaryEntryFromFirestore,
  deleteProjectFromFirestore,
  emitStudioAlert,
  ensureUserProfileAndLoadSettings,
  isStudioAdminEmail,
  loadAllProjectsForAdmin,
  loadUserGlossaryFromFirestore,
  loadUserProjectsFromFirestore,
  markUserSessionOfflineInFirestore,
  saveUserSettingsToFirestore,
  subscribeAdminAlerts,
  subscribeAdminSessions,
  syncGlossaryEntryToFirestore,
  syncProjectToFirestore,
  upsertUserSessionInFirestore,
} from './lib/studioSync';
import type {
  AdminOverviewResponse,
  AppSettings,
  GlossaryEntry,
  LocationPermissionState,
  StudioAlertRecord,
  StudioTab,
  UserPresenceRecord,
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

interface LocationState {
  permission: LocationPermissionState;
  label?: string;
  latitude?: number;
  longitude?: number;
}

function sortByUpdatedDesc(list: VideoProject[]): VideoProject[] {
  return [...list].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

function detectDeviceInfo(): string {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent || '';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
    ? 'iOS'
    : /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X/i.test(ua)
    ? 'macOS'
    : /Linux/i.test(ua)
    ? 'Linux'
    : 'Device';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
    ? 'Chrome'
    : /Firefox\//i.test(ua)
    ? 'Firefox'
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
    ? 'Safari'
    : 'Browser';
  return `${browser} · ${os}`;
}

function detectTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function describeActivity(tab: StudioTab, project: VideoProject | null): string {
  if (project && (project.status === 'queued' || project.status === 'processing')) {
    return `Processing video (${project.processing.progress}%)`;
  }
  switch (tab) {
    case 'upload':
      return 'Preparing or uploading video';
    case 'subtitles':
      return project ? `Editing Somali subtitles (${project.segments.length} lines)` : 'Viewing Subtitle Studio';
    case 'glossary':
      return 'Managing Somali glossary';
    case 'projects':
      return 'Managing project library';
    case 'settings':
      return 'Configuring studio settings';
    case 'admin':
      return 'Monitoring live users & troubleshooting';
    default:
      return 'Browsing Studio Home';
  }
}

function readNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const [activeTab, setActiveTab] = useState<StudioTab>('home');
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

  // Location & Notification permission state
  const [locationState, setLocationState] = useState<LocationState>(() => ({
    permission:
      typeof navigator !== 'undefined' && 'geolocation' in navigator
        ? 'prompt'
        : 'unavailable',
  }));
  const [requestingPermissions, setRequestingPermissions] = useState(false);
  const [consentDismissed, setConsentDismissed] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(readNotificationPermission);

  // Admin state (only populated for yuzhohg@gmail.com)
  const [adminSessions, setAdminSessions] = useState<UserPresenceRecord[]>([]);
  const [adminAlerts, setAdminAlerts] = useState<StudioAlertRecord[]>([]);
  const [adminOverview, setAdminOverview] = useState<AdminOverviewResponse>({
    serverSessions: [],
    projects: [],
  });
  const [adminFsProjects, setAdminFsProjects] = useState<VideoProject[]>([]);
  const [loadingAdminOverview, setLoadingAdminOverview] = useState(false);
  const [liveAdminToast, setLiveAdminToast] = useState<string | null>(null);

  const isAdmin = useMemo(
    () => Boolean(user && user.emailVerified && isStudioAdminEmail(user.email)),
    [user]
  );

  const glossaryRef = useRef<GlossaryEntry[]>([]);
  useEffect(() => {
    glossaryRef.current = glossary;
  }, [glossary]);

  const loginRecordedUidRef = useRef<string | null>(null);
  const locationPromptedUidRef = useRef<string | null>(null);
  const emittedErrorKeysRef = useRef<Set<string>>(new Set());
  const seenAlertIdsRef = useRef<Set<string>>(new Set());
  const initialAlertsLoadedRef = useRef(false);
  const locationAlertSentRef = useRef(false);

  const deviceInfo = useMemo(() => detectDeviceInfo(), []);
  const timezone = useMemo(() => detectTimezone(), []);

  // Latest presence snapshot ref for 45s periodic server heartbeat & debounced Firestore sync
  const presencePayloadRef = useRef({
    currentTab: activeTab,
    currentActivity: describeActivity(activeTab, activeProject),
    activeProjectId: activeProject?.id,
    activeProjectTitle: activeProject?.title,
    hasActiveError: false,
    lastErrorSummary: undefined as string | undefined,
    locationState,
  });

  const activeIssueText = useMemo(() => {
    if (!activeProject) return undefined;
    if (activeProject.status === 'failed') {
      return activeProject.errorMessage || 'Processing failed on active project.';
    }
    if (activeProject.status === 'completed' && activeProject.segments.length === 0) {
      return 'No subtitle segments detected in completed project.';
    }
    return undefined;
  }, [activeProject]);

  presencePayloadRef.current = {
    currentTab: activeTab,
    currentActivity: describeActivity(activeTab, activeProject),
    activeProjectId: activeProject?.id,
    activeProjectTitle: activeProject?.title,
    hasActiveError: Boolean(activeIssueText),
    lastErrorSummary: activeIssueText,
    locationState,
  };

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
      setAdminSessions([]);
      setAdminAlerts([]);
      setAdminOverview({ serverSessions: [], projects: [] });
      setAdminFsProjects([]);
      setLiveAdminToast(null);
      setConsentDismissed(false);
      loginRecordedUidRef.current = null;
      locationPromptedUidRef.current = null;
      emittedErrorKeysRef.current.clear();
      seenAlertIdsRef.current.clear();
      initialAlertsLoadedRef.current = false;
      locationAlertSentRef.current = false;

      if (!fbUser) {
        setUser(null);
        setActiveTab('home');
        setLoading(false);
        setAuthReady(true);
        return;
      }

      if (!fbUser.emailVerified) {
        setUser(null);
        setActiveTab('home');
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

  // Ensure non-admins cannot remain on the admin tab
  useEffect(() => {
    if (activeTab === 'admin' && !isAdmin) {
      setActiveTab('home');
    }
  }, [activeTab, isAdmin]);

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

  const requestLocationAccess = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setLocationState({ permission: 'unavailable' });
      return;
    }

    await new Promise<void>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = pos.coords.latitude;
          const lon = pos.coords.longitude;
          let label = `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
          try {
            const resolved = await resolveGeoCoordinates(lat, lon);
            if (resolved.label) label = resolved.label;
          } catch {
            // Keep formatted coordinates when reverse geocode fails
          }
          setLocationState({
            permission: 'granted',
            label,
            latitude: lat,
            longitude: lon,
          });
          if (user && !locationAlertSentRef.current) {
            locationAlertSentRef.current = true;
            void emitStudioAlert(user, {
              type: 'location',
              message: `Goobta la xaqiijiyay: ${label}`,
              locationLabel: label,
            }).catch(() => {});
          }
          resolve();
        },
        (err) => {
          setLocationState((prev) => ({
            ...prev,
            permission: err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable',
          }));
          resolve();
        },
        {
          enableHighAccuracy: false,
          timeout: 8000,
          maximumAge: 5 * 60 * 1000,
        }
      );
    });
  }, [user]);

  const requestNotificationsAccess = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationPermission('unsupported');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
    } catch {
      setNotificationPermission(readNotificationPermission());
    }
  }, []);

  const handleAllowLocationAndNotifications = async () => {
    setRequestingPermissions(true);
    try {
      await Promise.allSettled([
        requestLocationAccess(),
        requestNotificationsAccess(),
      ]);
      setConsentDismissed(true);
    } finally {
      setRequestingPermissions(false);
    }
  };

  // Auto-trigger geolocation check/prompt cleanly when user signs in
  useEffect(() => {
    if (!authReady || !user) return;
    if (locationPromptedUidRef.current === user.uid) return;
    locationPromptedUidRef.current = user.uid;

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setLocationState({ permission: 'unavailable' });
      return;
    }

    if ('permissions' in navigator && typeof navigator.permissions.query === 'function') {
      void navigator.permissions
        .query({ name: 'geolocation' })
        .then((status) => {
          if (status.state === 'denied') {
            setLocationState({ permission: 'denied' });
          } else {
            void requestLocationAccess();
          }
        })
        .catch(() => {
          void requestLocationAccess();
        });
    } else {
      void requestLocationAccess();
    }
  }, [authReady, user, requestLocationAccess]);

  // Initial login presence + alert & 45s Express server heartbeat
  useEffect(() => {
    if (!authReady || !user) return;
    const currentUser = user;

    if (loginRecordedUidRef.current !== currentUser.uid) {
      loginRecordedUidRef.current = currentUser.uid;
      const snap = presencePayloadRef.current;

      void upsertUserSessionInFirestore(currentUser, {
        isLoginEvent: true,
        status: 'online',
        currentTab: snap.currentTab,
        currentActivity: snap.currentActivity,
        activeProjectId: snap.activeProjectId,
        activeProjectTitle: snap.activeProjectTitle,
        hasActiveError: snap.hasActiveError,
        lastErrorSummary: snap.lastErrorSummary,
        locationPermission: snap.locationState.permission,
        locationLabel: snap.locationState.label,
        latitude: snap.locationState.latitude,
        longitude: snap.locationState.longitude,
        timezone,
        deviceInfo,
      }).catch(() => {});

      void sendPresenceHeartbeat({
        status: 'online',
        currentTab: snap.currentTab,
        currentActivity: snap.currentActivity,
        activeProjectId: snap.activeProjectId,
        activeProjectTitle: snap.activeProjectTitle,
        hasActiveError: snap.hasActiveError,
        lastErrorSummary: snap.lastErrorSummary,
        locationPermission: snap.locationState.permission,
        locationLabel: snap.locationState.label,
        latitude: snap.locationState.latitude,
        longitude: snap.locationState.longitude,
        timezone,
        deviceInfo,
      }).catch(() => {});

      void emitStudioAlert(currentUser, {
        type: 'login',
        message: `Soo galay Studio (${deviceInfo})`,
        locationLabel: snap.locationState.label,
      }).catch(() => {});
    }

    const heartbeatTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const snap = presencePayloadRef.current;
      void sendPresenceHeartbeat({
        status: 'online',
        currentTab: snap.currentTab,
        currentActivity: snap.currentActivity,
        activeProjectId: snap.activeProjectId,
        activeProjectTitle: snap.activeProjectTitle,
        hasActiveError: snap.hasActiveError,
        lastErrorSummary: snap.lastErrorSummary,
        locationPermission: snap.locationState.permission,
        locationLabel: snap.locationState.label,
        latitude: snap.locationState.latitude,
        longitude: snap.locationState.longitude,
        timezone,
        deviceInfo,
      }).catch(() => {});
    }, 60_000);

    const handlePageHide = () => {
      void sendPresenceOffline();
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.clearInterval(heartbeatTimer);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [authReady, user, deviceInfo, timezone]);

  // Sync tab, active project, location, and error transitions to Express & Firestore (debounced to keep server & quota fast)
  useEffect(() => {
    if (!authReady || !user) return;
    const currentUser = user;
    const currentActivity = describeActivity(activeTab, activeProject);

    const expressTimer = window.setTimeout(() => {
      void sendPresenceHeartbeat({
        status: 'online',
        currentTab: activeTab,
        currentActivity,
        activeProjectId: activeProject?.id,
        activeProjectTitle: activeProject?.title,
        hasActiveError: Boolean(activeIssueText),
        lastErrorSummary: activeIssueText,
        locationPermission: locationState.permission,
        locationLabel: locationState.label,
        latitude: locationState.latitude,
        longitude: locationState.longitude,
        timezone,
        deviceInfo,
      }).catch(() => {});
    }, 1200);

    const firestoreTimer = window.setTimeout(() => {
      void upsertUserSessionInFirestore(currentUser, {
        status: 'online',
        currentTab: activeTab,
        currentActivity,
        activeProjectId: activeProject?.id,
        activeProjectTitle: activeProject?.title,
        hasActiveError: Boolean(activeIssueText),
        lastErrorSummary: activeIssueText,
        locationPermission: locationState.permission,
        locationLabel: locationState.label,
        latitude: locationState.latitude,
        longitude: locationState.longitude,
        timezone,
        deviceInfo,
      }).catch(() => {});
    }, 4000);

    return () => {
      window.clearTimeout(expressTimer);
      window.clearTimeout(firestoreTimer);
    };
  }, [
    authReady,
    user,
    activeTab,
    activeProject?.id,
    activeProject?.title,
    activeProject?.status,
    activeIssueText,
    locationState.permission,
    locationState.label,
    locationState.latitude,
    locationState.longitude,
    timezone,
    deviceInfo,
  ]);

  // Emit error alerts automatically when active project hits a failure or 0-line issue
  useEffect(() => {
    if (!user || !activeProject || !activeIssueText) return;
    const dedupeKey = `${activeProject.id}:${activeIssueText}`;
    if (emittedErrorKeysRef.current.has(dedupeKey)) return;
    emittedErrorKeysRef.current.add(dedupeKey);

    void emitStudioAlert(user, {
      type: 'error',
      message: activeIssueText,
      locationLabel: locationState.label,
      projectId: activeProject.id,
      projectTitle: activeProject.title,
    }).catch(() => {});
  }, [user, activeProject?.id, activeProject?.title, activeIssueText, locationState.label]);

  const refreshAdminOverview = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingAdminOverview(true);
    try {
      const [overviewRes, fsProjectsRes] = await Promise.allSettled([
        fetchAdminOverview(),
        loadAllProjectsForAdmin(),
      ]);
      if (overviewRes.status === 'fulfilled') {
        setAdminOverview(overviewRes.value);
      }
      if (fsProjectsRes.status === 'fulfilled') {
        setAdminFsProjects(fsProjectsRes.value);
      }
    } finally {
      setLoadingAdminOverview(false);
    }
  }, [isAdmin]);

  // Real-time Firestore listeners & browser notifications strictly for Admin (yuzhohg@gmail.com)
  useEffect(() => {
    if (!authReady || !user || !isAdmin) return;

    void refreshAdminOverview();

    const unsubSessions = subscribeAdminSessions(
      (list) => setAdminSessions(list),
      (err) => console.error('Admin sessions listener error:', err)
    );

    const unsubAlerts = subscribeAdminAlerts(
      (list) => {
        setAdminAlerts(list);

        if (!initialAlertsLoadedRef.current) {
          for (const item of list) {
            seenAlertIdsRef.current.add(item.id);
          }
          initialAlertsLoadedRef.current = true;
          return;
        }

        const freshAlerts = list.filter((item) => !seenAlertIdsRef.current.has(item.id));
        for (const item of freshAlerts) {
          seenAlertIdsRef.current.add(item.id);
          if (item.uid === user.uid && item.type !== 'error') continue;

          const title =
            item.type === 'error'
              ? `Cilad: ${item.displayName}`
              : item.type === 'logout'
              ? `Ka baxay: ${item.displayName}`
              : item.type === 'location'
              ? `Goobta: ${item.displayName}`
              : `Soo galay: ${item.displayName}`;

          setLiveAdminToast(`${title} — ${item.message}`);
          window.setTimeout(() => {
            setLiveAdminToast((cur) => (cur === `${title} — ${item.message}` ? null : cur));
          }, 7000);

          if (
            typeof window !== 'undefined' &&
            'Notification' in window &&
            Notification.permission === 'granted'
          ) {
            try {
              new Notification(`NOLAN VOICE · ${title}`, {
                body: item.locationLabel
                  ? `${item.message} (${item.locationLabel})`
                  : item.message,
                icon: APP_LOGO_URL,
              });
            } catch {
              // Ignore browser Notification constructor errors on restricted mobile browsers
            }
          }
        }
      },
      (err) => console.error('Admin alerts listener error:', err)
    );

    return () => {
      unsubSessions();
      unsubAlerts();
    };
  }, [authReady, user, isAdmin, refreshAdminOverview]);

  // Refresh server overview when switching into Admin tab
  useEffect(() => {
    if (isAdmin && activeTab === 'admin') {
      void refreshAdminOverview();
    }
  }, [isAdmin, activeTab, refreshAdminOverview]);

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
            void syncProjectToFirestore(currentUser.uid, srvProj, {
              isNew: !fsMatch,
            }).catch(() => {});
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

  const applyProjectState = useCallback(
    (project: VideoProject | null | undefined, isNew = false) => {
      if (!project || typeof project.id !== 'string') return;
      setProjects((prev) => {
        const cleanPrev = prev.filter((p): p is VideoProject =>
          Boolean(p && typeof p.id === 'string')
        );
        if (isNew) {
          return [project, ...cleanPrev.filter((p) => p.id !== project.id)];
        }
        const exists = cleanPrev.some((p) => p.id === project.id);
        return exists
          ? cleanPrev.map((p) => (p.id === project.id ? project : p))
          : [project, ...cleanPrev];
      });
      setActiveProject((cur) => (isNew || !cur || cur.id === project.id ? project : cur));
    },
    []
  );

  const handleProjectCreated = (project: VideoProject) => {
    if (!project || typeof project.id !== 'string') return;
    applyProjectState(project, true);
    if (user) {
      void syncProjectToFirestore(user.uid, project, { isNew: true }).catch((err) =>
        console.error('Failed to sync new project:', err)
      );
    }
  };

  const handleProjectUpdated = (updated: VideoProject) => {
    if (!updated || typeof updated.id !== 'string') return;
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
    let inFlight = false;
    let stopped = false;

    const pollOnce = async () => {
      if (stopped || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const fresh = await fetchProject(activeId);
        if (!fresh || typeof fresh.id !== 'string') return;
        applyProjectState(fresh, false);
        if (fresh.status === 'completed' || fresh.status === 'failed') {
          stopped = true;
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
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void pollOnce();
    }, 1500);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pollOnce();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, activeProject?.id, activeProject?.status, applyProjectState]);

  const handleNavigate = (tab: NavTab) => {
    setActiveTab(tab);
  };

  const handleSelectProject = (project: VideoProject, targetTab?: NavTab) => {
    setActiveProject(project);
    if (targetTab) {
      setActiveTab(targetTab);
    }
    setMobileMenuOpen(false);
  };

  const handleProjectDeleted = (id: string) => {
    setProjects((prev) => {
      const next = prev.filter((p) => Boolean(p && p.id !== id));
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
    const cleanList = (freshList ?? []).filter((p): p is VideoProject =>
      Boolean(p && typeof p.id === 'string')
    );
    setProjects(cleanList);
    setActiveProject((cur) => {
      if (!cur) return cleanList[0] ?? null;
      return cleanList.find((p) => p.id === cur.id) ?? cleanList[0] ?? null;
    });
    if (user) {
      for (const proj of cleanList) {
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
      if (user) {
        await Promise.allSettled([
          emitStudioAlert(user, {
            type: 'logout',
            message: 'Ka baxay Studio (Signed out)',
            locationLabel: locationState.label,
          }),
          markUserSessionOfflineInFirestore(user.uid),
          sendPresenceOffline(),
        ]);
      }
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

  const unresolvedErrorCount = useMemo(
    () => adminAlerts.filter((a) => !a.resolved && a.type === 'error').length,
    [adminAlerts]
  );

  const showConsentStrip =
    !consentDismissed &&
    (locationState.permission === 'prompt' ||
      (isAdmin && notificationPermission === 'default'));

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
    activeTab === 'admin'
      ? 'Admin Monitor'
      : NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Home';
  const userInitial = (user.displayName || user.email || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  const renderNavLinks = (closeDrawer = false) => (
    <>
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setActiveTab(item.id);
              if (closeDrawer) setMobileMenuOpen(false);
            }}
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

      {isAdmin && (
        <button
          type="button"
          onClick={() => {
            setActiveTab('admin');
            if (closeDrawer) setMobileMenuOpen(false);
          }}
          className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap mt-2 border-t border-white/10 pt-3 ${
            activeTab === 'admin'
              ? 'bg-[#7C5CFF]/15 text-white'
              : 'text-[#8D95B0] hover:text-white hover:bg-white/[0.04]'
          }`}
        >
          <span className="flex items-center gap-3">
            <ShieldCheck
              className={`w-4 h-4 shrink-0 ${
                activeTab === 'admin' ? 'text-[#7C5CFF]' : 'text-[#8B7BFF]'
              }`}
            />
            <span>Admin Monitor</span>
          </span>
          {unresolvedErrorCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10px] font-mono tabular-nums">
              {unresolvedErrorCount}
            </span>
          )}
        </button>
      )}
    </>
  );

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
      {locationState.label && (
        <div className="flex items-center gap-1.5 text-[11px] text-[#8D95B0] truncate">
          <MapPin className="w-3 h-3 text-[#7C5CFF] shrink-0" />
          <span className="truncate">{locationState.label}</span>
        </div>
      )}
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
          {renderNavLinks(false)}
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
              {renderNavLinks(true)}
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
            {isAdmin && activeTab !== 'admin' && (
              <button
                type="button"
                onClick={() => setActiveTab('admin')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 bg-[#151824] hover:bg-white/10 text-xs font-medium text-[#D7DCF0] transition-colors whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#7C5CFF]" />
                Admin
                {unresolvedErrorCount > 0 && (
                  <span className="text-amber-300 font-mono tabular-nums">
                    ({unresolvedErrorCount})
                  </span>
                )}
              </button>
            )}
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

        {/* Non-blocking Location & Notification Permission Prompt Strip */}
        {showConsentStrip && (
          <div className="border-b border-[#7C5CFF]/25 bg-[#141728] px-4 sm:px-6 lg:px-8 py-2.5">
            <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#D7DCF0] min-w-0">
                <MapPin className="w-4 h-4 text-[#7C5CFF] shrink-0" />
                <span>
                  Si Studio-ga &amp; Admin-ka kuu caawiyaan haddii cilad timaado, fadlan oggolow Location-kaaga iyo Ogeysiisyada.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={requestingPermissions}
                  onClick={() => void handleAllowLocationAndNotifications()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                >
                  {requestingPermissions ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Bell className="w-3.5 h-3.5" />
                  )}
                  Oggolow Location &amp; Ogeysiisyada
                </button>
                <button
                  type="button"
                  onClick={() => setConsentDismissed(true)}
                  aria-label="Dismiss location prompt"
                  className="w-7 h-7 rounded-md flex items-center justify-center text-[#8D95B0] hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Live Admin Toast Banner when another user signs in/out or encounters an error */}
        {isAdmin && liveAdminToast && (
          <div className="border-b border-sky-500/30 bg-sky-500/10 px-4 sm:px-6 lg:px-8 py-2.5">
            <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-sky-100 min-w-0">
                <Bell className="w-4 h-4 text-sky-300 shrink-0" />
                <span className="font-medium">{liveAdminToast}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {activeTab !== 'admin' && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('admin')}
                    className="px-3 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-xs font-medium text-white whitespace-nowrap"
                  >
                    Open Admin Monitor
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLiveAdminToast(null)}
                  aria-label="Dismiss alert"
                  className="w-7 h-7 rounded-md flex items-center justify-center text-sky-200 hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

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
                  onNavigate={handleNavigate}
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
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'subtitles' && (
                <SubtitlesView
                  project={activeProject}
                  glossary={glossary}
                  onProjectUpdated={handleProjectUpdated}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'glossary' && (
                <GlossaryView
                  glossary={glossary}
                  activeProject={activeProject}
                  onGlossaryUpdated={handleGlossaryUpdated}
                  onProjectUpdated={handleProjectUpdated}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'projects' && (
                <ProjectsView
                  projects={projects}
                  activeProjectId={activeProject?.id}
                  onSelectProject={handleSelectProject}
                  onProjectDeleted={handleProjectDeleted}
                  onAllCleared={handleAllProjectsCleared}
                  onNavigate={handleNavigate}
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
              {activeTab === 'admin' && isAdmin && (
                <AdminView
                  adminEmail={ADMIN_EMAIL}
                  sessions={adminSessions}
                  serverSessions={adminOverview.serverSessions}
                  alerts={adminAlerts}
                  serverProjects={adminOverview.projects}
                  firestoreProjects={adminFsProjects}
                  loadingOverview={loadingAdminOverview}
                  onRefreshOverview={refreshAdminOverview}
                  notificationPermission={notificationPermission}
                  onRequestNotifications={requestNotificationsAccess}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
