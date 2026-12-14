import {
  AlertTriangle,
  Bell,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Globe,
  Loader2,
  LogIn,
  LogOut,
  MapPin,
  Monitor,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  Wrench,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  adminRepairProject,
  adminRepairUser,
  formatDurationCompact,
} from '../lib/api';
import {
  resolveStudioAlertInFirestore,
  syncAdminProjectRepairToFirestore,
} from '../lib/studioSync';
import type {
  StudioAlertRecord,
  UserPresenceRecord,
  VideoProject,
} from '../types';

interface AdminViewProps {
  adminEmail: string;
  sessions: UserPresenceRecord[];
  serverSessions: UserPresenceRecord[];
  alerts: StudioAlertRecord[];
  serverProjects: VideoProject[];
  firestoreProjects: VideoProject[];
  loadingOverview: boolean;
  onRefreshOverview: () => Promise<void>;
  notificationPermission: NotificationPermission | 'unsupported';
  onRequestNotifications: () => Promise<void>;
}

type UserFilter = 'all' | 'online' | 'offline' | 'errors';
type AlertFilter = 'all' | 'unresolved-errors' | 'auth-events';

const ONLINE_STALE_MS = 3 * 60 * 1000;

function formatRelativeOrTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return `${Math.max(0, diffSec)}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isEffectivelyOnline(session: UserPresenceRecord): boolean {
  if (session.status !== 'online') return false;
  const seenMs = new Date(session.lastSeenAt).getTime();
  if (!Number.isFinite(seenMs)) return false;
  return Date.now() - seenMs <= ONLINE_STALE_MS;
}

function pickNewerIso(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

function locationPermText(perm: UserPresenceRecord['locationPermission']): string {
  if (perm === 'granted') return 'Location Granted';
  if (perm === 'denied') return 'Location Denied';
  if (perm === 'unavailable') return 'Location Unavailable';
  return 'Awaiting Prompt';
}

export function AdminView({
  adminEmail,
  sessions,
  serverSessions,
  alerts,
  serverProjects,
  firestoreProjects,
  loadingOverview,
  onRefreshOverview,
  notificationPermission,
  onRequestNotifications,
}: AdminViewProps) {
  const [userFilter, setUserFilter] = useState<UserFilter>('all');
  const [alertFilter, setAlertFilter] = useState<AlertFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedUid, setExpandedUid] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [resolveNotes, setResolveNotes] = useState<Record<string, string>>({});
  const [brokenAvatars, setBrokenAvatars] = useState<Record<string, boolean>>({});

  // Merge Firestore projects and Express server projects by ID so admin sees full diagnostics
  const mergedProjects = useMemo(() => {
    const map = new Map<string, VideoProject>();
    for (const p of firestoreProjects) {
      map.set(p.id, p);
    }
    for (const p of serverProjects) {
      const existing = map.get(p.id);
      if (!existing || p.updatedAt >= existing.updatedAt) {
        map.set(p.id, p);
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.updatedAt < b.updatedAt ? 1 : -1
    );
  }, [firestoreProjects, serverProjects]);

  const projectsByOwner = useMemo(() => {
    const map = new Map<string, VideoProject[]>();
    for (const p of mergedProjects) {
      const owner = p.ownerId || 'unknown';
      const list = map.get(owner) ?? [];
      list.push(p);
      map.set(owner, list);
    }
    return map;
  }, [mergedProjects]);

  // Merge Firestore userSessions and live Express heartbeats by uid
  const mergedSessions = useMemo(() => {
    const map = new Map<string, UserPresenceRecord>();
    for (const fsSession of sessions) {
      map.set(fsSession.uid, fsSession);
    }
    for (const srvSession of serverSessions) {
      const cur = map.get(srvSession.uid);
      if (!cur) {
        map.set(srvSession.uid, srvSession);
        continue;
      }
      const srvIsNewer = srvSession.lastSeenAt >= cur.lastSeenAt;
      map.set(srvSession.uid, {
        ...cur,
        ...(srvIsNewer ? srvSession : {}),
        photoUrl: srvSession.photoUrl || cur.photoUrl,
        locationLabel: srvSession.locationLabel || cur.locationLabel,
        latitude: srvSession.latitude ?? cur.latitude,
        longitude: srvSession.longitude ?? cur.longitude,
        timezone: srvSession.timezone || cur.timezone,
        deviceInfo: srvSession.deviceInfo || cur.deviceInfo,
        loginCount: Math.max(cur.loginCount || 1, srvSession.loginCount || 1),
        lastLoginAt: pickNewerIso(cur.lastLoginAt, srvSession.lastLoginAt) || cur.lastLoginAt,
        lastSeenAt: pickNewerIso(cur.lastSeenAt, srvSession.lastSeenAt) || cur.lastSeenAt,
        lastLogoutAt: pickNewerIso(cur.lastLogoutAt, srvSession.lastLogoutAt),
      });
    }
    return Array.from(map.values()).sort((a, b) =>
      a.lastSeenAt < b.lastSeenAt ? 1 : -1
    );
  }, [sessions, serverSessions]);

  const onlineCount = useMemo(
    () => mergedSessions.filter((s) => isEffectivelyOnline(s)).length,
    [mergedSessions]
  );

  const unresolvedErrorAlerts = useMemo(
    () => alerts.filter((a) => !a.resolved && a.type === 'error'),
    [alerts]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredSessions = useMemo(() => {
    return mergedSessions.filter((s) => {
      const online = isEffectivelyOnline(s);
      const userProjects = projectsByOwner.get(s.uid) ?? [];
      const userHasProjectError = userProjects.some(
        (p) =>
          p.status === 'failed' ||
          (p.status === 'completed' && p.segments.length === 0)
      );
      const hasErr = s.hasActiveError || userHasProjectError;

      if (userFilter === 'online' && !online) return false;
      if (userFilter === 'offline' && online) return false;
      if (userFilter === 'errors' && !hasErr) return false;

      if (!normalizedQuery) return true;
      const haystack = [
        s.displayName,
        s.email,
        s.locationLabel,
        s.currentActivity,
        s.currentTab,
        s.activeProjectTitle,
        s.lastErrorSummary,
        s.deviceInfo,
        s.timezone,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [mergedSessions, projectsByOwner, userFilter, normalizedQuery]);

  const filteredAlerts = useMemo(() => {
    return alerts.filter((a) => {
      if (alertFilter === 'unresolved-errors' && (a.resolved || a.type !== 'error')) {
        return false;
      }
      if (
        alertFilter === 'auth-events' &&
        a.type !== 'login' &&
        a.type !== 'logout'
      ) {
        return false;
      }
      if (!normalizedQuery) return true;
      const haystack = [
        a.displayName,
        a.email,
        a.message,
        a.locationLabel,
        a.projectTitle,
        a.type,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [alerts, alertFilter, normalizedQuery]);

  const handleRepairProject = async (projectId: string) => {
    setBusyKey(`proj:${projectId}`);
    setActionMsg(null);
    try {
      const res = await adminRepairProject(projectId);
      await syncAdminProjectRepairToFirestore(res.project).catch(() => {});
      await onRefreshOverview();
      setActionMsg({
        kind: 'ok',
        text:
          res.action === 'reprocessed'
            ? `Mashruuca "${res.project.title}" dib ayaa loo bilaabay.`
            : `Mashruuca "${res.project.title}" ciladdiisii waa la hagaajiyay.`,
      });
    } catch (err) {
      setActionMsg({
        kind: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Waa la awoodi waayay hagaajinta mashruucan.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRepairUser = async (uid: string, displayName: string) => {
    setBusyKey(`user:${uid}`);
    setActionMsg(null);
    try {
      const res = await adminRepairUser(uid);
      for (const proj of res.projects) {
        await syncAdminProjectRepairToFirestore(proj).catch(() => {});
      }
      await onRefreshOverview();
      setActionMsg({
        kind: 'ok',
        text: `${displayName}: ${res.repairedCount} mashruuc la hagaajiyay, ${res.cleanedArtifacts} fayl la nadiifiyay.`,
      });
    } catch (err) {
      setActionMsg({
        kind: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Hagaajinta akoonka isticmaalaha way fashilantay.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveAlert = async (alertId: string) => {
    setBusyKey(`alert:${alertId}`);
    setActionMsg(null);
    try {
      await resolveStudioAlertInFirestore(
        alertId,
        adminEmail,
        resolveNotes[alertId]
      );
      setResolveNotes((prev) => {
        const next = { ...prev };
        delete next[alertId];
        return next;
      });
      setActionMsg({
        kind: 'ok',
        text: 'Digniinta waxaa loo calaamadeeyay in la xaliyay.',
      });
    } catch (err) {
      setActionMsg({
        kind: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Khalad ayaa ka dhacay calaamadeynta digniinta.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Admin Notification Bar */}
      <section className="rounded-xl border border-white/10 bg-[#11131D] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-medium text-[#8B7BFF]">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Admin Operations Center · {adminEmail}</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">
            Live Users, Locations &amp; Troubleshooting
          </h1>
          <p className="text-xs text-[#8D95B0]">
            La soco dadka soo galaya, kuwa baxaya, hawlaha ay hayaan, goobta ay joogaan, iyo ciladaha si aad u xaliso.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {notificationPermission === 'granted' ? (
            <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs font-medium text-emerald-200 whitespace-nowrap shrink-0">
              <BellRing className="w-3.5 h-3.5 text-emerald-400" />
              Live Alerts Enabled
            </div>
          ) : notificationPermission === 'unsupported' ? (
            <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-white/10 bg-[#171A27] text-xs text-[#8D95B0] whitespace-nowrap shrink-0">
              <Bell className="w-3.5 h-3.5" />
              Browser Alerts Unsupported
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void onRequestNotifications()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              {notificationPermission === 'denied'
                ? 'Ogeysiisyada Browser-ka way xiran yihiin'
                : 'Fur Ogeysiisyada Tooska ah'}
            </button>
          )}

          <button
            type="button"
            disabled={loadingOverview}
            onClick={() => void onRefreshOverview()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-[#D7DCF0] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`}
            />
            Refresh Data
          </button>
        </div>
      </section>

      {actionMsg && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs flex items-center justify-between gap-3 ${
            actionMsg.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-100'
          }`}
        >
          <span>{actionMsg.text}</span>
          <button
            type="button"
            onClick={() => setActionMsg(null)}
            className="text-xs underline opacity-80 hover:opacity-100 whitespace-nowrap shrink-0"
          >
            Close
          </button>
        </div>
      )}

      {/* KPI Metrics Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Online Now</div>
          <div className="text-2xl font-semibold text-emerald-300 mt-1 font-mono tabular-nums">
            {onlineCount}
          </div>
          <div className="text-[11px] text-[#7D859E] mt-1">
            Active within last 3 mins
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Tracked Accounts</div>
          <div className="text-2xl font-semibold text-white mt-1 font-mono tabular-nums">
            {mergedSessions.length}
          </div>
          <div className="text-[11px] text-[#7D859E] mt-1">
            Signed in users across devices
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Unresolved Errors</div>
          <div
            className={`text-2xl font-semibold mt-1 font-mono tabular-nums ${
              unresolvedErrorAlerts.length > 0 ? 'text-amber-300' : 'text-white'
            }`}
          >
            {unresolvedErrorAlerts.length}
          </div>
          <div className="text-[11px] text-[#7D859E] mt-1">
            Pending troubleshooting alerts
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Total Studio Projects</div>
          <div className="text-2xl font-semibold text-white mt-1 font-mono tabular-nums">
            {mergedProjects.length}
          </div>
          <div className="text-[11px] text-[#7D859E] mt-1">
            Across all studio users
          </div>
        </div>
      </section>

      {/* Search Bar */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[#7D859E] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Raadi magac, email, magaalo, mashruuc, ama cilad..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-white/10 bg-[#11131D] text-xs text-white placeholder-[#7D859E] focus:outline-none focus:border-[#7C5CFF]"
          />
        </div>
      </section>

      {/* Active & Past User Sessions */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#7C5CFF]" />
            <h2 className="text-base font-semibold text-white">
              Users &amp; Live Activity ({filteredSessions.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'online', label: 'Online' },
                { id: 'offline', label: 'Offline' },
                { id: 'errors', label: 'Has Errors' },
              ] as Array<{ id: UserFilter; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setUserFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  userFilter === tab.id
                    ? 'bg-[#7C5CFF] text-white'
                    : 'border border-white/10 bg-[#11131D] text-[#9BA3BE] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {filteredSessions.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-[#11131D] p-8 text-center text-xs text-[#8D95B0]">
            Weli isticmaale la mid ah shaandhayntan lama helin.
          </div>
        ) : (
          <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-[#11131D]">
            {filteredSessions.map((session) => {
              const online = isEffectivelyOnline(session);
              const userProjects = projectsByOwner.get(session.uid) ?? [];
              const brokenCount = userProjects.filter(
                (p) =>
                  p.status === 'failed' ||
                  (p.status === 'completed' && p.segments.length === 0)
              ).length;
              const isExpanded = expandedUid === session.uid;
              const initial = (session.displayName || session.email || 'U')
                .trim()
                .charAt(0)
                .toUpperCase();

              return (
                <div key={session.uid} className="p-4 space-y-3">
                  <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                    {/* Identity & Status */}
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      {session.photoUrl && !brokenAvatars[session.uid] ? (
                        <img
                          src={session.photoUrl}
                          alt={session.displayName}
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenAvatars((prev) => ({
                              ...prev,
                              [session.uid]: true,
                            }))
                          }
                          className="w-10 h-10 rounded-lg object-cover ring-1 ring-white/15 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-lg bg-[#7C5CFF]/20 border border-[#7C5CFF]/35 flex items-center justify-center text-sm font-bold text-white shrink-0">
                          {initial}
                        </div>
                      )}

                      <div className="min-w-0 space-y-1 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white truncate">
                            {session.displayName}
                          </span>
                          <span
                            className={`text-xs font-medium ${
                              online ? 'text-emerald-400' : 'text-[#8D95B0]'
                            }`}
                          >
                            {online ? 'Online' : 'Offline'}
                          </span>
                          {(session.hasActiveError || brokenCount > 0) && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-300">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              {brokenCount > 0
                                ? `${brokenCount} issue(s)`
                                : 'Error reported'}
                            </span>
                          )}
                        </div>

                        <div className="text-xs text-[#9BA3BE] truncate">
                          {session.email}
                        </div>

                        {/* Unboxed Metadata Line */}
                        <div className="text-xs text-[#8D95B0] flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-[#D7DCF0]">
                            Tab: {session.currentTab}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{session.currentActivity}</span>
                          {session.activeProjectTitle && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#C7CEEA]">
                                Project: {session.activeProjectTitle}
                              </span>
                            </>
                          )}
                        </div>

                        {/* Location & Device Metadata Line */}
                        <div className="text-[11px] text-[#8D95B0] flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
                          <span className="inline-flex items-center gap-1 text-[#D7DCF0] font-sans">
                            <MapPin className="w-3 h-3 text-[#7C5CFF] shrink-0" />
                            {session.locationLabel ||
                              locationPermText(session.locationPermission)}
                          </span>
                          {typeof session.latitude === 'number' &&
                            typeof session.longitude === 'number' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {session.latitude.toFixed(3)},{' '}
                                  {session.longitude.toFixed(3)}
                                </span>
                              </>
                            )}
                          {session.timezone && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 font-sans">
                                <Globe className="w-3 h-3 shrink-0" />
                                {session.timezone}
                              </span>
                            </>
                          )}
                          {session.deviceInfo && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 font-sans">
                                <Monitor className="w-3 h-3 shrink-0" />
                                {session.deviceInfo}
                              </span>
                            </>
                          )}
                        </div>

                        <div className="text-[11px] text-[#7D859E] flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
                          <span>Logins: {session.loginCount}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Last login: {formatRelativeOrTime(session.lastLoginAt)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Last seen: {formatRelativeOrTime(session.lastSeenAt)}
                          </span>
                          {session.lastLogoutAt && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                Last logout:{' '}
                                {formatRelativeOrTime(session.lastLogoutAt)}
                              </span>
                            </>
                          )}
                        </div>

                        {session.lastErrorSummary && (
                          <div className="text-xs text-amber-200 pt-1">
                            Last error: {session.lastErrorSummary}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Controls */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {(brokenCount > 0 || session.hasActiveError) && (
                        <button
                          type="button"
                          disabled={busyKey === `user:${session.uid}`}
                          onClick={() =>
                            void handleRepairUser(
                              session.uid,
                              session.displayName
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                        >
                          {busyKey === `user:${session.uid}` ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Wrench className="w-3.5 h-3.5" />
                          )}
                          Repair User Issues
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedUid(isExpanded ? null : session.uid)
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-[#D7DCF0] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        Inspect ({userProjects.length})
                      </button>
                    </div>
                  </div>

                  {/* Expanded Full Profile & User Projects */}
                  {isExpanded && (
                    <div className="mt-3 pt-3 border-t border-white/10 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                        <div className="rounded-lg border border-white/10 bg-[#0D0E14] p-3">
                          <div className="text-[11px] text-[#7D859E]">User UID</div>
                          <div className="font-mono text-[#D7DCF0] mt-0.5 truncate">
                            {session.uid}
                          </div>
                        </div>
                        <div className="rounded-lg border border-white/10 bg-[#0D0E14] p-3">
                          <div className="text-[11px] text-[#7D859E]">
                            Location Status
                          </div>
                          <div className="text-[#D7DCF0] mt-0.5">
                            {locationPermText(session.locationPermission)}
                          </div>
                        </div>
                        <div className="rounded-lg border border-white/10 bg-[#0D0E14] p-3">
                          <div className="text-[11px] text-[#7D859E]">
                            Coordinates / City
                          </div>
                          <div className="text-[#D7DCF0] mt-0.5 truncate">
                            {session.locationLabel || 'Not shared yet'}
                          </div>
                        </div>
                        <div className="rounded-lg border border-white/10 bg-[#0D0E14] p-3">
                          <div className="text-[11px] text-[#7D859E]">
                            Device &amp; Timezone
                          </div>
                          <div className="text-[#D7DCF0] mt-0.5 truncate">
                            {[session.deviceInfo, session.timezone]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </div>
                        </div>
                      </div>

                      {userProjects.length === 0 ? (
                        <div className="text-xs text-[#8D95B0] py-2">
                          Isticmaalahan weli mashruuc ma lahayn.
                        </div>
                      ) : (
                        <div className="divide-y divide-white/10 rounded-lg border border-white/10 bg-[#0D0E14]">
                          {userProjects.map((proj) => {
                            const projHasErr =
                              proj.status === 'failed' ||
                              (proj.status === 'completed' &&
                                proj.segments.length === 0);
                            return (
                              <div
                                key={proj.id}
                                className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="text-xs font-semibold text-white truncate">
                                    {proj.title}
                                  </div>
                                  <div className="text-[11px] text-[#8D95B0] font-mono tabular-nums flex flex-wrap items-center gap-2">
                                    <span className="capitalize">
                                      {proj.status}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>{proj.segments.length} lines</span>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {formatDurationCompact(proj.durationSec)}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>{proj.dialect}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      Updated:{' '}
                                      {formatRelativeOrTime(proj.updatedAt)}
                                    </span>
                                  </div>
                                  {proj.errorMessage && (
                                    <div className="text-[11px] text-amber-200">
                                      Error: {proj.errorMessage}
                                    </div>
                                  )}
                                </div>

                                {projHasErr && (
                                  <button
                                    type="button"
                                    disabled={busyKey === `proj:${proj.id}`}
                                    onClick={() =>
                                      void handleRepairProject(proj.id)
                                    }
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                                  >
                                    {busyKey === `proj:${proj.id}` ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Wrench className="w-3.5 h-3.5" />
                                    )}
                                    Auto-Repair Project
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Real-Time Alerts & Troubleshooting Feed */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#7C5CFF]" />
            <h2 className="text-base font-semibold text-white">
              Live Activity &amp; Error Alerts ({filteredAlerts.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All Events' },
                { id: 'unresolved-errors', label: 'Unresolved Errors' },
                { id: 'auth-events', label: 'Logins & Logouts' },
              ] as Array<{ id: AlertFilter; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAlertFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  alertFilter === tab.id
                    ? 'bg-[#7C5CFF] text-white'
                    : 'border border-white/10 bg-[#11131D] text-[#9BA3BE] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {filteredAlerts.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-[#11131D] p-8 text-center text-xs text-[#8D95B0]">
            Weli dhacdooyin lama diiwaan gelin.
          </div>
        ) : (
          <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-[#11131D]">
            {filteredAlerts.map((alert) => {
              const Icon =
                alert.type === 'error'
                  ? AlertTriangle
                  : alert.type === 'logout'
                  ? LogOut
                  : alert.type === 'location'
                  ? MapPin
                  : LogIn;
              const iconColor =
                alert.type === 'error'
                  ? alert.resolved
                    ? 'text-emerald-400'
                    : 'text-amber-300'
                  : alert.type === 'logout'
                  ? 'text-[#8D95B0]'
                  : alert.type === 'location'
                  ? 'text-sky-400'
                  : 'text-emerald-400';

              return (
                <div
                  key={alert.id}
                  className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
                    <div className="min-w-0 space-y-1 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-white">
                          {alert.displayName}
                        </span>
                        <span className="text-[#8D95B0]">{alert.email}</span>
                        <span aria-hidden="true">·</span>
                        <span className="uppercase font-mono text-[11px] text-[#A5ACC4]">
                          {alert.type}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] text-[#7D859E] tabular-nums">
                          {formatRelativeOrTime(alert.createdAt)}
                        </span>
                        {alert.resolved && (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Resolved
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-[#E4E8F5]">
                        {alert.message}
                      </div>

                      <div className="text-[11px] text-[#8D95B0] flex flex-wrap items-center gap-2">
                        {alert.locationLabel && (
                          <span>Location: {alert.locationLabel}</span>
                        )}
                        {alert.projectTitle && (
                          <span>Project: {alert.projectTitle}</span>
                        )}
                        {alert.resolvedNote && (
                          <span className="text-emerald-300">
                            Note: {alert.resolvedNote}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {!alert.resolved && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {alert.type === 'error' && alert.projectId && (
                        <button
                          type="button"
                          disabled={busyKey === `proj:${alert.projectId}`}
                          onClick={() =>
                            void handleRepairProject(alert.projectId!)
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                        >
                          {busyKey === `proj:${alert.projectId}` ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Wrench className="w-3.5 h-3.5 text-[#7C5CFF]" />
                          )}
                          Auto-Repair
                        </button>
                      )}

                      {alert.type === 'error' && (
                        <input
                          type="text"
                          value={resolveNotes[alert.id] ?? ''}
                          onChange={(e) =>
                            setResolveNotes((prev) => ({
                              ...prev,
                              [alert.id]: e.target.value,
                            }))
                          }
                          placeholder="Qoraal xalinta..."
                          className="w-40 px-2.5 py-1.5 rounded-lg border border-white/10 bg-[#0D0E14] text-xs text-white placeholder-[#7D859E] focus:outline-none focus:border-[#7C5CFF]"
                        />
                      )}

                      <button
                        type="button"
                        disabled={busyKey === `alert:${alert.id}`}
                        onClick={() => void handleResolveAlert(alert.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                      >
                        {busyKey === `alert:${alert.id}` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                        Mark Resolved
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
