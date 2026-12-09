import { ArrowRight, BookOpen, Captions, Film, Upload } from 'lucide-react';
import { useState } from 'react';
import { DIALECT_OPTIONS, formatBytes, formatDurationCompact } from '../lib/api';
import type { VideoProject } from '../types';

export type NavTab =
  | 'home'
  | 'upload'
  | 'subtitles'
  | 'glossary'
  | 'projects'
  | 'settings';

interface HomeViewProps {
  projects: VideoProject[];
  onNavigate: (tab: NavTab) => void;
  onSelectProject: (project: VideoProject, targetTab?: NavTab) => void;
}

const PIPELINE_STEPS = [
  {
    num: '01',
    title: 'Upload Film or YouTube Link',
    detail: 'Drop MP4, MOV, MKV, or WEBM movies up to 3 hours or paste any YouTube video link.',
  },
  {
    num: '02',
    title: 'Vocal Clarity Audio Extraction',
    detail: 'Isolates dialogue, narration, and Quran recitation even beneath heavy background music.',
  },
  {
    num: '03',
    title: 'Speaker Diarization & ASR',
    detail: 'Transcribes spoken lines with speaker labels and precise millisecond timestamps.',
  },
  {
    num: '04',
    title: 'Somali Dialect & Glossary Translation',
    detail: 'Translates naturally across 4 Somali dialects while enforcing your custom dictionary terms.',
  },
  {
    num: '05',
    title: 'Auto-Sync & Pacing Optimization',
    detail: 'Eliminates overlaps, balances reading speed, and splits overly long lines automatically.',
  },
  {
    num: '06',
    title: 'Live Styling & Pro Export',
    detail: 'Fine-tune cues, shift global timing, and export SRT, Bilingual SRT, VTT, ASS, TXT, or MP4.',
  },
];

export function HomeView({ projects, onNavigate, onSelectProject }: HomeViewProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const completedCount = projects.filter((p) => p.status === 'completed').length;
  const totalSegments = projects.reduce((acc, p) => acc + p.segments.length, 0);

  return (
    <div className="space-y-8">
      {/* Studio Hero Split */}
      <section className="rounded-xl border border-white/10 bg-[#11131D] overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <p className="text-xs font-medium text-[#8B7BFF] tracking-wide">
              Somali AI Subtitle &amp; Translation Studio
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold text-white leading-tight text-balance">
              Create synchronized Somali subtitles for any film or YouTube video.
            </h1>
            <p className="text-sm sm:text-base text-[#A5ACC4] max-w-2xl leading-relaxed">
              NOLAN VOICE transcribes dialogue across languages, identifies speakers, translates into
              idiomatic Somali with your custom glossary, auto-optimizes reading speed and sync, and
              exports cinema-ready SRT, VTT, ASS, or burned-in MP4 video.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('upload')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4" />
              Upload Video
            </button>
            <button
              type="button"
              onClick={() => onNavigate('subtitles')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-sm font-medium text-[#D7DCF0] transition-colors whitespace-nowrap shrink-0"
            >
              <Captions className="w-4 h-4 text-[#3B82F6]" />
              Open Subtitle Studio
            </button>
            <button
              type="button"
              onClick={() => onNavigate('glossary')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-sm font-medium text-[#D7DCF0] transition-colors whitespace-nowrap shrink-0"
            >
              <BookOpen className="w-4 h-4 text-[#8B7BFF]" />
              Custom Glossary
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 relative min-h-[240px] lg:min-h-full bg-gradient-to-br from-[#16192A] via-[#0F121E] to-[#090A0F]">
          {!imgFailed ? (
            <img
              src="/src/assets/images/nolan_studio_backdrop_1796775114629.jpg"
              alt="NOLAN VOICE Somali subtitle workstation"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover lg:h-full"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center p-8">
              <Film className="w-12 h-12 text-[#7C5CFF]/60" />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#090A0F]/85 via-[#090A0F]/25 to-transparent flex items-end p-6">
            <div className="text-xs text-[#D7DCF0] flex flex-wrap items-center gap-2">
              <span>{DIALECT_OPTIONS.length} Somali Dialects</span>
              <span aria-hidden="true">·</span>
              <span>AI Timing &amp; Reading Sync</span>
              <span aria-hidden="true">·</span>
              <span>Up to 4K Export</span>
            </div>
          </div>
        </div>
      </section>

      {/* Full-Width Studio Summary Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Studio Projects</div>
          <div className="text-2xl font-semibold text-white mt-1 font-mono tabular-nums">
            {projects.length}
          </div>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Completed Subtitles</div>
          <div className="text-2xl font-semibold text-white mt-1 font-mono tabular-nums">
            {completedCount}
          </div>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Somali Subtitle Lines</div>
          <div className="text-2xl font-semibold text-white mt-1 font-mono tabular-nums">
            {totalSegments}
          </div>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#11131D] p-4">
          <div className="text-xs text-[#8D95B0]">Supported Exports</div>
          <div className="text-2xl font-semibold text-white mt-1 font-mono tabular-nums">
            MP4 · SRT · VTT · ASS
          </div>
        </div>
      </section>

      {/* 6-Step Somali Subtitle Workflow */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Six-Stage Somali Subtitle Workflow</h2>
            <p className="text-xs text-[#8D95B0] mt-0.5">
              Fast, automated speech recognition, dialect translation, timing sync, and multi-format subtitle mastering.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {PIPELINE_STEPS.map((step) => (
            <div
              key={step.num}
              className="rounded-xl border border-white/10 bg-[#11131D] p-4 space-y-2"
            >
              <div className="text-xs font-mono text-[#8B7BFF] tabular-nums">
                Step {step.num}
              </div>
              <div className="text-sm font-semibold text-white">{step.title}</div>
              <p className="text-xs text-[#929AB5] leading-relaxed">{step.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Recent Projects */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold text-white">Recent Projects</h2>
          {projects.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('projects')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8B7BFF] hover:text-white transition-colors"
            >
              View All Projects
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {projects.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-[#11131D] p-8 text-center space-y-3">
            <Film className="w-8 h-8 text-[#7C5CFF] mx-auto" />
            <div className="text-sm font-medium text-white">No video projects yet</div>
            <p className="text-xs text-[#8D95B0] max-w-md mx-auto">
              Upload your first MP4, MOV, MKV, or WEBM video or paste a YouTube link to generate
              synchronized Somali subtitles.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('upload')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-white text-xs font-semibold transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload First Video
            </button>
          </div>
        ) : (
          <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-[#11131D]">
            {projects.slice(0, 4).map((project) => (
              <div
                key={project.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-semibold text-white truncate">
                    {project.title}
                  </div>
                  <div className="text-xs text-[#8D95B0] font-mono tabular-nums flex flex-wrap items-center gap-2">
                    <span>{project.width}x{project.height}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDurationCompact(project.durationSec)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {project.sourceType === 'youtube'
                        ? 'YouTube'
                        : formatBytes(project.fileSizeBytes)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{project.detectedLanguage}</span>
                    <span aria-hidden="true">·</span>
                    <span>{project.segments.length} lines</span>
                    <span aria-hidden="true">·</span>
                    <span className="capitalize text-[#C6CBE0]">{project.status}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSelectProject(project, 'upload')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-[#D7DCF0] whitespace-nowrap"
                  >
                    Pipeline
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectProject(project, 'subtitles')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap"
                  >
                    <Captions className="w-3.5 h-3.5" />
                    Open Subtitles
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
