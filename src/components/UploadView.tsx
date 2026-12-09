import {
  AlertCircle,
  CheckCircle2,
  Film,
  Link2,
  Loader2,
  Play,
  Upload,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DIALECT_OPTIONS,
  formatBytes,
  formatDurationCompact,
  importYouTubeProject,
  repairProject,
  startProjectProcessing,
  uploadVideoWithProgress,
  withMediaToken,
} from '../lib/api';
import type {
  AppSettings,
  SomaliDialect,
  VideoProject,
} from '../types';
import type { NavTab } from './HomeView';

interface UploadViewProps {
  settings: AppSettings;
  activeProject: VideoProject | null;
  glossaryCount?: number;
  onProjectCreated: (project: VideoProject) => void;
  onProjectUpdated: (project: VideoProject) => void;
  onNavigate: (tab: NavTab) => void;
}

const MAX_MOVIE_SECONDS = 3 * 3600 + 60; // 3 hours + 1 minute tolerance

const WORKFLOW_LABELS = [
  'Upload video or YouTube link',
  'Extract vocal-clarity speech audio',
  'Transcribe dialogue & detect speakers',
  'Translate into Somali dialect & glossary',
  'Auto-sync timing & split long lines',
  'Ready in Subtitle Studio for export',
];

function extractClientYouTubeId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    let id: string | null = null;
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      id = u.pathname.split('/').filter(Boolean)[0] ?? null;
    } else if (
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com'
    ) {
      id = u.searchParams.get('v');
      if (!id) {
        const parts = u.pathname.split('/').filter(Boolean);
        if (
          parts.length >= 2 &&
          (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed')
        ) {
          id = parts[1];
        }
      }
    }
    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function UploadView({
  settings,
  activeProject,
  glossaryCount = 0,
  onProjectCreated,
  onProjectUpdated,
  onNavigate,
}: UploadViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [sourceMode, setSourceMode] = useState<'file' | 'youtube'>('file');
  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [localMeta, setLocalMeta] = useState<{
    duration: number;
    width: number;
    height: number;
  } | null>(null);

  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [importingYouTube, setImportingYouTube] = useState(false);

  const [title, setTitle] = useState('');
  const [dialect, setDialect] = useState<SomaliDialect>(settings.defaultDialect);

  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [repairing, setRepairing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedYouTubeId = useMemo(
    () => extractClientYouTubeId(youtubeUrl),
    [youtubeUrl]
  );

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  const handleFileChosen = (file: File) => {
    setError(null);
    setSelectedFile(file);
    const baseName = file.name.replace(/\.[^.]+$/, '');
    setTitle(baseName);

    if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    const url = URL.createObjectURL(file);
    setLocalPreviewUrl(url);
    setLocalMeta(null);
  };

  const handleUploadAndStart = async () => {
    if (!selectedFile) return;
    if (localMeta && localMeta.duration > MAX_MOVIE_SECONDS) {
      setError('This film exceeds the 3-hour (180-minute) maximum duration.');
      return;
    }

    setUploading(true);
    setUploadPct(0);
    setError(null);
    try {
      const uploaded = await uploadVideoWithProgress({
        file: selectedFile,
        title: title.trim() || selectedFile.name,
        dialect,
        processingMode: 'subtitles-only',
        onProgress: setUploadPct,
      });
      onProjectCreated(uploaded);
      setUploading(false);

      const started = await startProjectProcessing(uploaded.id, {
        dialect,
        processingMode: 'subtitles-only',
      });
      onProjectUpdated(started);
      setSelectedFile(null);
    } catch (err) {
      setUploading(false);
      setError(err instanceof Error ? err.message : 'Upload failed.');
    }
  };

  const handleImportYouTubeAndStart = async () => {
    if (!parsedYouTubeId) {
      setError('Please enter a valid YouTube link (youtube.com or youtu.be).');
      return;
    }

    setImportingYouTube(true);
    setError(null);
    try {
      const created = await importYouTubeProject({
        url: youtubeUrl.trim(),
        title: title.trim() || undefined,
        dialect,
        processingMode: 'subtitles-only',
      });
      onProjectCreated(created);
      setImportingYouTube(false);

      const started = await startProjectProcessing(created.id, {
        dialect,
        processingMode: 'subtitles-only',
      });
      onProjectUpdated(started);
      setYoutubeUrl('');
    } catch (err) {
      setImportingYouTube(false);
      setError(err instanceof Error ? err.message : 'Could not import YouTube link.');
    }
  };

  const handleStartExisting = async () => {
    if (!activeProject) return;
    setError(null);
    try {
      const started = await startProjectProcessing(activeProject.id, {
        dialect,
        processingMode: 'subtitles-only',
      });
      onProjectUpdated(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start subtitle pipeline.');
    }
  };

  const handleAutoRepair = async () => {
    if (!activeProject || repairing) return;
    setRepairing(true);
    setError(null);
    try {
      const res = await repairProject(activeProject.id);
      onProjectUpdated(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-repair failed.');
    } finally {
      setRepairing(false);
    }
  };

  const isRunning =
    activeProject?.status === 'queued' || activeProject?.status === 'processing';
  const fileTooLong = Boolean(localMeta && localMeta.duration > MAX_MOVIE_SECONDS);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Source Selector (Full Movie File up to 3h OR YouTube Link) + Preview */}
        <div className="xl:col-span-7 space-y-4">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#11131D] border border-white/10">
            <button
              type="button"
              onClick={() => {
                setSourceMode('file');
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                sourceMode === 'file'
                  ? 'bg-[#7C5CFF] text-white'
                  : 'text-[#8D95B0] hover:text-white'
              }`}
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              Upload Movie / Video (Up to 3h)
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('youtube');
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                sourceMode === 'youtube'
                  ? 'bg-[#3B82F6] text-white'
                  : 'text-[#8D95B0] hover:text-white'
              }`}
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              YouTube Video Link
            </button>
          </div>

          {sourceMode === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file) handleFileChosen(file);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition-colors ${
                dragging
                  ? 'border-[#7C5CFF] bg-[#7C5CFF]/10'
                  : 'border-white/15 bg-[#11131D] hover:border-white/30'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="video/*,.mp4,.mov,.mkv,.webm,.avi,.m4v"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileChosen(file);
                }}
              />
              <div className="w-12 h-12 rounded-xl bg-[#181B29] border border-white/10 flex items-center justify-center mx-auto mb-3">
                <Upload className="w-5 h-5 text-[#7C5CFF]" />
              </div>
              <div className="text-sm font-semibold text-white">
                Drop a full movie or video here, or browse from your device
              </div>
              <p className="text-xs text-[#8D95B0] mt-1">
                Supports MP4, MOV, MKV, WEBM, AVI, M4V up to 3 hours &amp; 10 GB · Fast Somali Subtitle AI
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-white/10 bg-[#11131D] p-5 space-y-3">
              <label className="block text-xs font-semibold text-white">
                Paste YouTube Video or Movie Link (up to 3 hours)
              </label>
              <div className="relative">
                <Link2 className="w-4 h-4 text-[#7D859E] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="url"
                  value={youtubeUrl}
                  onChange={(e) => {
                    setYoutubeUrl(e.target.value);
                    setError(null);
                  }}
                  placeholder="https://www.youtube.com/watch?v=... or https://youtu.be/..."
                  className="w-full pl-10 pr-3 py-2.5 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white placeholder-[#5F6680] focus:outline-none focus:border-[#3B82F6]"
                />
              </div>
              <p className="text-[11px] text-[#8D95B0]">
                Public YouTube videos, lectures, Quran recitations, and full films up to 3 hours are supported for Somali subtitles.
              </p>
            </div>
          )}

          {/* Preview Card */}
          {sourceMode === 'youtube' && parsedYouTubeId ? (
            <div className="rounded-xl border border-white/10 bg-[#11131D] overflow-hidden">
              <div className="aspect-video bg-black">
                <iframe
                  src={`https://www.youtube.com/embed/${parsedYouTubeId}?rel=0`}
                  title="YouTube video preview"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  className="w-full h-full border-0"
                />
              </div>
              <div className="px-4 py-3 border-t border-white/10 flex items-center justify-between gap-3 text-xs">
                <span className="text-white font-medium truncate">YouTube Link Ready</span>
                <span className="font-mono text-[#9BA3BE]">{parsedYouTubeId}</span>
              </div>
            </div>
          ) : (localPreviewUrl || activeProject?.videoUrl) && (
            <div className="rounded-xl border border-white/10 bg-[#11131D] overflow-hidden">
              <div className="aspect-video bg-black">
                {!localPreviewUrl && activeProject?.sourceType === 'youtube' && activeProject.youtubeId ? (
                  <iframe
                    src={`https://www.youtube.com/embed/${activeProject.youtubeId}?rel=0`}
                    title={activeProject.title}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    className="w-full h-full border-0"
                  />
                ) : (
                  <video
                    src={localPreviewUrl || withMediaToken(activeProject?.videoUrl)}
                    controls
                    onLoadedMetadata={(e) => {
                      if (localPreviewUrl) {
                        setLocalMeta({
                          duration: e.currentTarget.duration || 0,
                          width: e.currentTarget.videoWidth || 0,
                          height: e.currentTarget.videoHeight || 0,
                        });
                      }
                    }}
                    className="w-full h-full object-contain"
                  />
                )}
              </div>

              <div className="px-4 py-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="font-medium text-white truncate max-w-xs">
                  {selectedFile ? selectedFile.name : activeProject?.title}
                </div>
                <div className="font-mono tabular-nums text-[#9BA3BE] flex items-center gap-2">
                  {selectedFile ? (
                    <>
                      <span>
                        {localMeta && localMeta.width > 0
                          ? `${localMeta.width}x${localMeta.height}`
                          : 'Inspecting...'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className={fileTooLong ? 'text-red-400' : undefined}>
                        {localMeta
                          ? formatDurationCompact(localMeta.duration)
                          : '--:--'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(selectedFile.size)}</span>
                    </>
                  ) : activeProject ? (
                    <>
                      <span>{activeProject.width}x{activeProject.height}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDurationCompact(activeProject.durationSec)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {activeProject.sourceType === 'youtube'
                          ? 'YouTube'
                          : formatBytes(activeProject.fileSizeBytes)}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right: Configuration & Real Pipeline Progress */}
        <div className="xl:col-span-5 space-y-4">
          <div className="rounded-xl border border-white/10 bg-[#11131D] p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-white">
                Somali Subtitle Setup
              </h2>
              <p className="text-xs text-[#8D95B0] mt-0.5">
                Fast speech-to-subtitle pipeline with vocal clarity isolation, speaker tracking, and automatic timing optimization.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#B5BDD6]">
                Project Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  sourceMode === 'youtube'
                    ? 'Optional (auto-detected from YouTube)'
                    : activeProject?.title || 'Enter project name'
                }
                className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white placeholder-[#5F6680] focus:outline-none focus:border-[#7C5CFF]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#B5BDD6]">
                Somali Dialect
              </label>
              <select
                value={dialect}
                onChange={(e) => setDialect(e.target.value as SomaliDialect)}
                className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white focus:outline-none focus:border-[#7C5CFF]"
              >
                {DIALECT_OPTIONS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-white/10 bg-[#090A0F] text-xs">
              <span className="text-[#9BA3BE]">
                Custom Glossary:{' '}
                <span className="text-white font-mono tabular-nums">
                  {glossaryCount} term{glossaryCount === 1 ? '' : 's'}
                </span>
              </span>
              <button
                type="button"
                onClick={() => onNavigate('glossary')}
                className="text-[#8B7BFF] hover:text-white font-medium whitespace-nowrap"
              >
                Manage Dictionary
              </button>
            </div>

            {uploading && (
              <div className="space-y-1.5 pt-1">
                <div className="flex justify-between text-xs text-[#B5BDD6] font-mono tabular-nums">
                  <span>Uploading movie to studio server...</span>
                  <span>{uploadPct}%</span>
                </div>
                <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-[#3B82F6] transition-all duration-150"
                    style={{ width: `${uploadPct}%` }}
                  />
                </div>
              </div>
            )}

            {fileTooLong && (
              <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                <span>
                  This video exceeds the 3-hour (180-minute) maximum movie limit.
                </span>
              </div>
            )}

            {error && (
              <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                <span>{error}</span>
              </div>
            )}

            <div className="pt-1 flex flex-wrap gap-2">
              {sourceMode === 'youtube' ? (
                <button
                  type="button"
                  disabled={importingYouTube || !parsedYouTubeId}
                  onClick={handleImportYouTubeAndStart}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#3B82F6] hover:bg-[#2563EB] text-white text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  {importingYouTube ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Inspecting YouTube Link...
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4" />
                      Import YouTube &amp; Generate Somali Subtitles
                    </>
                  )}
                </button>
              ) : selectedFile ? (
                <button
                  type="button"
                  disabled={uploading || fileTooLong}
                  onClick={handleUploadAndStart}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-white text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Uploading ({uploadPct}%)...
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4" />
                      Upload &amp; Generate Somali Subtitles
                    </>
                  )}
                </button>
              ) : activeProject ? (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={handleStartExisting}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-white text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  {isRunning ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Processing Step {activeProject.processing.step}/6...
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4" />
                      {activeProject.status === 'completed'
                        ? 'Re-generate Somali Subtitles'
                        : activeProject.status === 'failed'
                        ? 'Retry Subtitle Pipeline'
                        : 'Generate Somali Subtitles'}
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-white/15 bg-[#171A27] hover:bg-white/10 text-white text-sm font-medium transition-colors"
                >
                  <Film className="w-4 h-4" />
                  Select Movie / Video File First
                </button>
              )}
            </div>
          </div>

          {/* Live 6-Step Subtitle Pipeline Tracker */}
          {activeProject && (
            <div className="rounded-xl border border-white/10 bg-[#11131D] p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">
                    {activeProject.processing.label}
                  </div>
                  <div className="text-xs text-[#8D95B0] mt-0.5">
                    {activeProject.processing.detail}
                  </div>
                </div>
                <span className="font-mono text-xs text-[#8B7BFF] tabular-nums shrink-0">
                  {activeProject.processing.progress}%
                </span>
              </div>

              <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    activeProject.status === 'failed'
                      ? 'bg-red-500'
                      : 'bg-gradient-to-r from-[#7C5CFF] to-[#3B82F6]'
                  }`}
                  style={{ width: `${activeProject.processing.progress}%` }}
                />
              </div>

              {activeProject.errorMessage && (
                <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200 flex flex-wrap items-center justify-between gap-2">
                  <span>{activeProject.errorMessage}</span>
                  <button
                    type="button"
                    disabled={isRunning || repairing}
                    onClick={handleAutoRepair}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60"
                  >
                    {repairing ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Wrench className="w-3 h-3" />
                    )}
                    {repairing ? 'Hagaajinaya...' : 'Hagaaji Ciladda (Auto-Repair)'}
                  </button>
                </div>
              )}

              <div className="space-y-2">
                {WORKFLOW_LABELS.map((label, idx) => {
                  const stepNum = idx + 1;
                  const currentStep = activeProject.processing.step;
                  const done =
                    activeProject.status === 'completed' || stepNum < currentStep;
                  const current =
                    (activeProject.status === 'queued' ||
                      activeProject.status === 'processing') &&
                    stepNum === currentStep;

                  return (
                    <div
                      key={label}
                      className="flex items-center justify-between text-xs py-1"
                    >
                      <div className="flex items-center gap-2.5">
                        {done ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : current ? (
                          <Loader2 className="w-3.5 h-3.5 text-[#7C5CFF] animate-spin shrink-0" />
                        ) : (
                          <span className="w-3.5 h-3.5 rounded-full border border-white/20 shrink-0 inline-block" />
                        )}
                        <span
                          className={
                            done
                              ? 'text-[#D7DCF0]'
                              : current
                              ? 'text-white font-medium'
                              : 'text-[#6A718B]'
                          }
                        >
                          {stepNum}. {label}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {activeProject.status === 'completed' && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('subtitles')}
                    className="w-full px-4 py-2.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white"
                  >
                    Open Subtitles Studio
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
