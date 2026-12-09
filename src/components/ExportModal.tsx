import { Captions, Download, FileCode, FileText, Film, Loader2, X } from 'lucide-react';
import { useState } from 'react';
import { exportProjectMedia, formatBytes, withMediaToken } from '../lib/api';
import type { ExportMode, ExportQuality, VideoProject } from '../types';

interface ExportModalProps {
  project: VideoProject;
  onClose: () => void;
  onProjectUpdated: (project: VideoProject) => void;
}

const EXPORT_MODES: Array<{
  id: ExportMode;
  title: string;
  description: string;
  isVideo: boolean;
  kind: 'video' | 'subtitle' | 'styled' | 'text';
}> = [
  {
    id: 'subtitled-video',
    title: 'Original Video + Somali Subtitles (MP4)',
    description:
      'Original audio preserved with your custom Somali subtitle font, color, and below-video/overlay placement burned in.',
    isVideo: true,
    kind: 'video',
  },
  {
    id: 'srt',
    title: 'Somali SubRip Subtitles (.SRT)',
    description:
      'Universal timecoded Somali subtitle track compatible with VLC, Premiere, CapCut, YouTube, and all players.',
    isVideo: false,
    kind: 'subtitle',
  },
  {
    id: 'bilingual-srt',
    title: 'Bilingual Somali + Original (.SRT)',
    description:
      'Dual-language SRT displaying Somali translation above the original spoken line on every cue.',
    isVideo: false,
    kind: 'subtitle',
  },
  {
    id: 'vtt',
    title: 'WebVTT Caption Track (.VTT)',
    description:
      'Modern web caption format for HTML5 video players, LMS courses, and streaming portals.',
    isVideo: false,
    kind: 'subtitle',
  },
  {
    id: 'ass',
    title: 'Styled SubStation Alpha (.ASS)',
    description:
      'Preserves your exact font family, size, text color, bold/outline, and screen position for Aegisub/FFmpeg.',
    isVideo: false,
    kind: 'styled',
  },
  {
    id: 'txt',
    title: 'Timecoded Somali Transcript (.TXT)',
    description:
      'Clean readable script with speaker labels and timestamps for documents, study notes, or articles.',
    isVideo: false,
    kind: 'text',
  },
];

const QUALITY_OPTIONS: Array<{ id: ExportQuality; label: string }> = [
  { id: '480p', label: '480p SD' },
  { id: '720p', label: '720p HD' },
  { id: '1080p', label: '1080p Full HD' },
  { id: '4k', label: '4K Ultra HD' },
];

export function ExportModal({ project, onClose, onProjectUpdated }: ExportModalProps) {
  const isYouTube = project.sourceType === 'youtube';
  const [selectedMode, setSelectedMode] = useState<ExportMode>(
    isYouTube ? 'srt' : 'subtitled-video'
  );
  const [quality, setQuality] = useState<ExportQuality>(
    project.height >= 2160 ? '4k' : project.height >= 1080 ? '1080p' : '720p'
  );
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedConfig = EXPORT_MODES.find((m) => m.id === selectedMode)!;

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      const res = await exportProjectMedia(project.id, selectedMode, quality);
      onProjectUpdated(res.project);
      const link = document.createElement('a');
      link.href = withMediaToken(res.artifact.url);
      link.download = res.artifact.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-xl border border-white/12 bg-[#11131D] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div>
            <h2 className="text-lg font-semibold text-white">Export Somali Subtitles</h2>
            <p className="text-xs text-[#8D95B0] font-mono tabular-nums">
              {project.width}x{project.height} · {project.segments.length} Somali lines
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-lg border border-white/10 flex items-center justify-center text-[#9BA3BE] hover:text-white hover:bg-white/5"
            aria-label="Close export modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-6 max-h-[78vh] overflow-y-auto">
          <div className="space-y-2.5">
            <label className="block text-sm font-medium text-[#D7DCF0]">
              Export Format
            </label>
            <div className="grid grid-cols-1 gap-2.5">
              {EXPORT_MODES.map((mode) => {
                const active = selectedMode === mode.id;
                const unavailable = isYouTube && mode.isVideo;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    disabled={unavailable}
                    onClick={() => setSelectedMode(mode.id)}
                    className={`w-full text-left p-3.5 rounded-lg border transition-colors flex items-start gap-3 ${
                      active
                        ? 'border-[#7C5CFF] bg-[#7C5CFF]/12'
                        : 'border-white/10 bg-[#161926] hover:border-white/20 disabled:opacity-45 disabled:cursor-not-allowed'
                    }`}
                  >
                    <div className="mt-0.5 text-[#7C5CFF]">
                      {mode.kind === 'video' ? (
                        <Film className="w-4 h-4" />
                      ) : mode.kind === 'styled' ? (
                        <FileCode className="w-4 h-4" />
                      ) : mode.kind === 'subtitle' ? (
                        <Captions className="w-4 h-4" />
                      ) : (
                        <FileText className="w-4 h-4" />
                      )}
                    </div>
                    <div>
                      <div className="text-sm font-medium text-white">{mode.title}</div>
                      <div className="text-xs text-[#929AB5] mt-0.5">
                        {isYouTube && mode.isVideo
                          ? 'Available for uploaded video files (YouTube projects export SRT, Bilingual SRT, VTT, ASS, and TXT).'
                          : mode.description}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedConfig.isVideo && (
            <div className="space-y-2.5">
              <label className="block text-sm font-medium text-[#D7DCF0]">
                Video Resolution
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {QUALITY_OPTIONS.map((q) => {
                  const is4kUnsupported = q.id === '4k' && project.height < 1440;
                  const active = quality === q.id;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      disabled={is4kUnsupported}
                      onClick={() => setQuality(q.id)}
                      className={`px-3 py-2.5 rounded-lg border text-xs font-medium transition-colors ${
                        active
                          ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-white'
                          : 'border-white/10 bg-[#161926] text-[#B5BDD6] hover:border-white/20 disabled:opacity-40 disabled:cursor-not-allowed'
                      }`}
                    >
                      {q.label}
                      {is4kUnsupported && (
                        <span className="block text-[10px] text-[#7D859E] mt-0.5">
                          Source &lt; 4K
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200">
              {error}
            </div>
          )}

          {project.exports.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#929AB5]">Recent Exports</div>
              <div className="divide-y divide-white/10 rounded-lg border border-white/10 bg-[#0D0F17]">
                {project.exports.slice(0, 4).map((exp) => (
                  <div
                    key={exp.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="text-white font-medium truncate">{exp.filename}</div>
                      <div className="text-[#8D95B0] font-mono tabular-nums">
                        {exp.quality} · {formatBytes(exp.sizeBytes)}
                      </div>
                    </div>
                    <a
                      href={withMediaToken(exp.url)}
                      download={exp.filename}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/15 text-white whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-white/10 bg-[#0D0F17] flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-white/10 text-xs font-medium text-[#C6CBE0] hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-white text-xs font-semibold transition-colors disabled:opacity-60"
          >
            {exporting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Rendering Export...
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                Render &amp; Download
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
