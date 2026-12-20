import { useState } from 'react';
import type { ArtifactMeta, BgTaskEntry, GitChanges, OverviewSectionState, SubagentEntry } from '../types';

interface Props {
  git: GitChanges;
  fileCount: number;
  reviewCount: number;
  planDone: number;
  planTotal: number;
  subagents: SubagentEntry[];
  bgTasks: BgTaskEntry[];
  sessionArtifacts: ArtifactMeta[];
  visibleSections: OverviewSectionState;
  onToggleVisibleSection: (key: keyof OverviewSectionState) => void;
  onOpenChanges: () => void;
  onOpenReview: () => void;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
  onJumpTodo: () => void;
  onOpenMcp: () => void;
  onOpenSubagent: (id: string) => void;
  onOpenArtifact: (art: ArtifactMeta) => void;
}

export function OverviewCard({
  git,
  fileCount,
  reviewCount,
  planDone,
  planTotal,
  subagents,
  bgTasks,
  sessionArtifacts,
  visibleSections,
  onToggleVisibleSection,
  onOpenChanges,
  onOpenReview,
  onOpenFiles,
  onOpenTerminal,
  onJumpTodo,
  onOpenMcp,
  onOpenSubagent,
  onOpenArtifact,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<OverviewSectionState>({
    workspace: false,
    subagents: false,
    background: false,
    artifacts: false,
  });

  const toggleFold = (k: keyof OverviewSectionState) =>
    setCollapsed((prev) => ({ ...prev, [k]: !prev[k] }));

  const sectionHeader = (key: keyof OverviewSectionState, title: string, count?: string) => {
    const folded = collapsed[key];
    return (
      <button
        onClick={() => toggleFold(key)}
        aria-expanded={!folded}
        className="w-full px-2 py-1 flex items-center gap-1.5 text-[12px] font-medium cursor-pointer hover:bg-white/5 rounded-md"
        style={{ color: 'var(--m-muted)' }}
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          style={{ transform: `rotate(${folded ? '-90deg' : '0deg'})`, transition: 'transform 120ms' }}
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
        <span>{title}</span>
        {count && (
          <span className="ml-auto m-mono text-[12px]" style={{ color: 'var(--m-faint)' }}>
            {count}
          </span>
        )}
      </button>
    );
  };

  let renderedCount = 0;
  const wrapClass = () => {
    const first = renderedCount === 0;
    renderedCount += 1;
    return first ? '' : 'pt-1.5';
  };
  const wrapStyle = (isFirst: boolean) => (isFirst ? undefined : { borderTop: '1px solid var(--m-line)' });

  const sections: React.ReactNode[] = [];

  if (visibleSections.workspace) {
    const isFirst = sections.length === 0;
    sections.push(
      <div key="ws" className={wrapClass()} style={wrapStyle(isFirst)}>
        {sectionHeader('workspace', 'Workspace')}
        {!collapsed.workspace && (
          <div className="space-y-0.5 mt-0.5">
            <button onClick={onOpenChanges} className="w-full h-7 px-2 rounded-lg flex items-center justify-between text-[12.5px] cursor-pointer hover:bg-white/5">
              <span style={{ color: 'var(--m-fg)' }}>Changes</span>
              <span className="m-mono text-[12px]">
                <span style={{ color: 'var(--m-add)' }}>+{git.total_add}</span>{' '}
                <span style={{ color: 'var(--m-del)' }}>−{git.total_del}</span>
              </span>
            </button>
            <button onClick={onOpenReview} className="w-full h-7 px-2 rounded-lg flex items-center justify-between text-[12.5px] cursor-pointer hover:bg-white/5">
              <span style={{ color: 'var(--m-fg)' }}>Review</span>
              <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                {reviewCount > 0 ? `${reviewCount} notes` : `${git.files.length} files`}
              </span>
            </button>
            <button onClick={onOpenFiles} className="w-full h-7 px-2 rounded-lg flex items-center justify-between text-[12.5px] cursor-pointer hover:bg-white/5">
              <span style={{ color: 'var(--m-fg)' }}>Files</span>
              <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                {fileCount}
              </span>
            </button>
            <button onClick={onOpenTerminal} className="w-full h-7 px-2 rounded-lg flex items-center justify-between text-[12.5px] cursor-pointer hover:bg-white/5">
              <span style={{ color: 'var(--m-fg)' }}>Terminal</span>
              <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                git bash
              </span>
            </button>
            <button onClick={onJumpTodo} className="w-full h-7 px-2 rounded-lg flex items-center justify-between text-[12.5px] cursor-pointer hover:bg-white/5">
              <span style={{ color: 'var(--m-fg)' }}>Todo</span>
              <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                {planTotal > 0 ? `${planDone} / ${planTotal}` : '—'}
              </span>
            </button>
            <button onClick={onOpenMcp} className="w-full h-7 px-2 rounded-lg flex items-center justify-between text-[12.5px] cursor-pointer hover:bg-white/5">
              <span style={{ color: 'var(--m-fg)' }}>MCP and skills</span>
              <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                Open
              </span>
            </button>
          </div>
        )}
      </div>,
    );
  }

  if (visibleSections.subagents) {
    const isFirst = sections.length === 0;
    sections.push(
      <div key="sa" className={wrapClass()} style={wrapStyle(isFirst)}>
        {sectionHeader('subagents', 'Subagents', String(subagents.length))}
        {!collapsed.subagents && (
          <div className="space-y-0.5 mt-0.5">
            {subagents.length === 0 ? (
              <div className="px-2 py-1 text-[12px]" style={{ color: 'var(--m-faint)' }}>
                No subagents yet
              </div>
            ) : (
              subagents.map((sa) => (
                <button
                  key={sa.id}
                  onClick={() => onOpenSubagent(sa.id)}
                  className="w-full h-7 px-2 rounded-lg flex items-center gap-2 text-[12.5px] cursor-pointer hover:bg-white/5"
                >
                  {sa.status === 'running' ? (
                    <span className="w-2.5 h-2.5 rounded-full border-[1.5px] m-spin shrink-0" style={{ borderColor: 'var(--m-work)', borderTopColor: 'transparent' }} />
                  ) : (
                    <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ border: '1.6px solid var(--m-add)' }} />
                  )}
                  <span className="truncate m-mono text-[12px]" style={{ color: 'var(--m-fg)' }}>
                    {sa.id}
                  </span>
                  <span className="ml-auto m-mono text-[12px]" style={{ color: 'var(--m-faint)' }}>
                    {sa.duration}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      </div>,
    );
  }

  if (visibleSections.background) {
    const isFirst = sections.length === 0;
    sections.push(
      <div key="bg" className={wrapClass()} style={wrapStyle(isFirst)}>
        {sectionHeader('background', 'Background tasks', String(bgTasks.length))}
        {!collapsed.background && (
          <div className="space-y-0.5 mt-0.5">
            {bgTasks.length === 0 ? (
              <div className="px-2 py-1 text-[12px]" style={{ color: 'var(--m-faint)' }}>
                No running background tasks
              </div>
            ) : (
              bgTasks.map((t) => (
                <button
                  key={t.id}
                  onClick={onOpenTerminal}
                  className="w-full h-7 px-2 rounded-lg flex items-center gap-2 text-[12px] cursor-pointer hover:bg-white/5"
                >
                  {t.status === 'running' ? (
                    <span className="w-2.5 h-2.5 rounded-full border-[1.5px] m-spin shrink-0" style={{ borderColor: 'var(--m-work)', borderTopColor: 'transparent' }} />
                  ) : (
                    <span
                      className="w-[7px] h-[7px] rounded-full shrink-0"
                      style={{ background: t.status === 'failed' ? 'var(--m-danger)' : 'var(--m-faint)' }}
                    />
                  )}
                  <span className="m-mono truncate flex-1 text-left" style={{ color: 'var(--m-fg)' }}>
                    {t.command}
                  </span>
                  <span className="m-mono shrink-0" style={{ color: 'var(--m-faint)' }}>
                    {t.status === 'running' ? 'run' : String(t.exitCode ?? 0)}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      </div>,
    );
  }

  if (visibleSections.artifacts) {
    const isFirst = sections.length === 0;
    sections.push(
      <div key="art" className={wrapClass()} style={wrapStyle(isFirst)}>
        {sectionHeader('artifacts', 'Artifacts', String(sessionArtifacts.length))}
        {!collapsed.artifacts && (
          <div className="space-y-0.5 mt-0.5">
            {sessionArtifacts.length === 0 ? (
              <div className="px-2 py-1 text-[12px]" style={{ color: 'var(--m-faint)' }}>
                None in this session
              </div>
            ) : (
              sessionArtifacts.map((a) => {
                const latest = a.versions[a.versions.length - 1]?.n ?? 1;
                return (
                  <button
                    key={a.id}
                    onClick={() => onOpenArtifact(a)}
                    className="w-full px-2 py-1.5 rounded-lg flex items-center gap-2 text-left cursor-pointer hover:bg-white/5"
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0" style={{ color: 'var(--m-accent)' }}>
                      <rect x="2.5" y="2" width="11" height="12" rx="1.8" />
                      <line x1="5" y1="6" x2="11" y2="6" />
                      <line x1="5" y1="9" x2="9" y2="9" />
                    </svg>
                    <span className="text-[12.5px] truncate" style={{ color: 'var(--m-fg)' }}>
                      {a.title}
                    </span>
                    <span className="ml-auto m-mono text-[12px] shrink-0" style={{ color: 'var(--m-faint)' }}>
                      v{latest}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>,
    );
  }

  return (
    <aside
      className="absolute top-4 right-4 w-[268px] rounded-xl z-20 m-shadow flex flex-col max-h-[calc(100%-140px)] overflow-hidden"
      style={{ background: 'var(--m-sidebar)', border: '1px solid var(--m-line-strong)' }}
    >
      <div className="h-9 px-3 flex items-center justify-between shrink-0" style={{ borderBottom: '1px solid var(--m-line)' }}>
        <span className="text-[12.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
          Overview
        </span>
        <div className="relative">
          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="m-btn-icon !w-6 !h-6"
            title="Customize sections"
            aria-label="Customize sections"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
              <circle cx="8" cy="3.5" r="1.2" />
              <circle cx="8" cy="8" r="1.2" />
              <circle cx="8" cy="12.5" r="1.2" />
            </svg>
          </button>
          {menuOpen && (
            <div
              className="absolute right-0 top-7 w-48 rounded-xl p-1.5 m-pop-shadow z-40"
              style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
            >
              <div className="px-2 py-1 text-[12px] font-medium" style={{ color: 'var(--m-muted)' }}>
                Customize sections
              </div>
              {(
                [
                  ['workspace', 'Workspace'],
                  ['subagents', 'Subagents'],
                  ['background', 'Background tasks'],
                  ['artifacts', 'Artifacts'],
                ] as const
              ).map(([k, label]) => (
                <label
                  key={k}
                  className="h-7 px-2 rounded-lg flex items-center gap-2 text-[12.5px] cursor-pointer hover:bg-white/5"
                  style={{ color: 'var(--m-fg)' }}
                >
                  <input
                    type="checkbox"
                    checked={visibleSections[k]}
                    onChange={() => onToggleVisibleSection(k)}
                    className="accent-[var(--m-accent)]"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="overflow-y-auto m-scroll p-1.5 space-y-2">
        {sections.length > 0 ? (
          sections
        ) : (
          <div className="p-3 text-[12px]" style={{ color: 'var(--m-faint)' }}>
            All sections hidden. Use ⋮ to restore.
          </div>
        )}
      </div>
    </aside>
  );
}
