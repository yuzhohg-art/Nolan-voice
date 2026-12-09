import { Captions, Film, Loader2, Search, Trash2, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  clearAllProjects,
  deleteProject,
  DIALECT_OPTIONS,
  formatBytes,
  formatDurationCompact,
} from '../lib/api';
import type { ProjectStatus, VideoProject } from '../types';
import type { NavTab } from './HomeView';

interface ProjectsViewProps {
  projects: VideoProject[];
  activeProjectId?: string;
  onSelectProject: (project: VideoProject, targetTab?: NavTab) => void;
  onProjectDeleted: (id: string) => void;
  onAllCleared: () => void;
  onNavigate: (tab: NavTab) => void;
}

export function ProjectsView({
  projects,
  activeProjectId,
  onSelectProject,
  onProjectDeleted,
  onAllCleared,
  onNavigate,
}: ProjectsViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ProjectStatus>('all');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.originalFilename.toLowerCase().includes(q) ||
        p.detectedLanguage.toLowerCase().includes(q)
      );
    });
  }, [projects, search, statusFilter]);

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await deleteProject(id);
      onProjectDeleted(id);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-[#6D7590] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search projects by title or language..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-white/12 bg-[#11131D] text-xs text-white placeholder-[#5F6680] focus:outline-none focus:border-[#7C5CFF]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#11131D] border border-white/10">
            {(['all', 'completed', 'processing', 'uploaded', 'failed'] as const).map(
              (status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                    statusFilter === status
                      ? 'bg-[#7C5CFF] text-white'
                      : 'text-[#8D95B0] hover:text-white'
                  }`}
                >
                  {status}
                </button>
              )
            )}
          </div>

          {projects.length > 0 && !confirmClearAll && (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-xs font-medium text-red-200 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Data
            </button>
          )}

          {confirmClearAll && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={clearingAll}
                onClick={async () => {
                  setClearingAll(true);
                  try {
                    await clearAllProjects();
                    onAllCleared();
                    setConfirmClearAll(false);
                  } finally {
                    setClearingAll(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white whitespace-nowrap disabled:opacity-60"
              >
                {clearingAll && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Confirm Clear All
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearAll(false)}
                className="px-3 py-2 rounded-lg border border-white/12 text-xs text-[#C6CBE0] hover:bg-white/5"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-[#11131D] p-10 text-center space-y-3">
          <Film className="w-8 h-8 text-[#7C5CFF] mx-auto" />
          <div className="text-sm font-semibold text-white">
            {projects.length === 0 ? 'No projects created yet' : 'No matching projects'}
          </div>
          <p className="text-xs text-[#8D95B0] max-w-md mx-auto">
            Upload a video or paste a YouTube link to generate synchronized Somali subtitles.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('upload')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload Video
          </button>
        </div>
      ) : (
        <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-[#11131D]">
          {filtered.map((project) => {
            const dialectName =
              DIALECT_OPTIONS.find((d) => d.id === project.dialect)?.somaliName ??
              project.dialect;
            const isSelected = project.id === activeProjectId;

            return (
              <div
                key={project.id}
                className={`p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                  isSelected ? 'bg-[#7C5CFF]/[0.06]' : 'hover:bg-white/[0.02]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-white truncate">
                      {project.title}
                    </span>
                    {isSelected && (
                      <span className="text-[11px] text-[#8B7BFF] font-medium">
                        · Active
                      </span>
                    )}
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
                    <span>{project.detectedLanguage} → {dialectName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{project.segments.length} lines</span>
                    <span aria-hidden="true">·</span>
                    <span className="capitalize text-[#D7DCF0]">{project.status}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSelectProject(project, 'upload')}
                    className="px-3 py-1.5 rounded-lg border border-white/10 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-[#D7DCF0] whitespace-nowrap"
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
                  <button
                    type="button"
                    disabled={deletingId === project.id}
                    onClick={() => handleDelete(project.id)}
                    aria-label={`Delete ${project.title}`}
                    className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-[#8D95B0] hover:text-red-400 hover:border-red-500/30 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
