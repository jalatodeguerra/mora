import { useEffect, useRef, useState } from 'react';
import { openPath } from '@tauri-apps/plugin-opener';
import { api, isTauri } from '../lib/ipc';
import type {
  ArtifactMeta,
  DynamicTab,
  FileEntry,
  GitChanges,
  ReviewResult,
  SubagentEntry,
  TerminalOutput,
} from '../types';

interface Props {
  width: number;
  activeTab: string;
  dynamicTabs: DynamicTab[];
  git: GitChanges;
  files: FileEntry[];
  projectPath: string;
  artifacts: ArtifactMeta[];
  activeArtifactId: string | null;
  subagents: SubagentEntry[];
  reviewResult: ReviewResult | null;
  reviewRunning: boolean;
  terminalHistory: TerminalOutput[];
  terminalRunning: boolean;
  requestedFile: string | null;
  onClearRequestedFile: () => void;
  onResize: (nextWidth: number) => void;
  onSelectTab: (tabId: string) => void;
  onCloseDynamicTab: (tabId: string) => void;
  onRefreshGit: () => void;
  onCommit: (message: string) => Promise<void>;
  onRunReview: (target: 'uncommitted' | 'main') => void;
  onJumpToFile: (relPath: string) => void;
  onRunTerminal: (command: string) => void;
  onClearTerminal: () => void;
  onSelectArtifact: (art: ArtifactMeta) => void;
  onToast: (msg: string) => void;
}

export function RightPanel({
  width,
  activeTab,
  dynamicTabs,
  git,
  files,
  projectPath,
  artifacts,
  activeArtifactId,
  subagents,
  reviewResult,
  reviewRunning,
  terminalHistory,
  terminalRunning,
  requestedFile,
  onClearRequestedFile,
  onResize,
  onSelectTab,
  onCloseDynamicTab,
  onRefreshGit,
  onCommit,
  onRunReview,
  onJumpToFile,
  onRunTerminal,
  onClearTerminal,
  onSelectArtifact,
  onToast,
}: Props) {
  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [fileContent, setFileContent] = useState<string>('');
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<'uncommitted' | 'main'>('uncommitted');
  const [resolvedFindings, setResolvedFindings] = useState<Record<number, boolean>>({});
  const [termCmd, setTermCmd] = useState('');
  const termEndRef = useRef<HTMLDivElement>(null);

  const [artVersion, setArtVersion] = useState<number>(1);
  const [artContent, setArtContent] = useState<string>('');
  const [artPlaying, setArtPlaying] = useState(false);
  const [artShowSource, setArtShowSource] = useState(false);

  const activeArt = artifacts.find((a) => a.id === activeArtifactId) ?? artifacts[0] ?? null;

  useEffect(() => {
    if (requestedFile) {
      setSelectedFile(requestedFile);
      onClearRequestedFile();
    }
  }, [requestedFile, onClearRequestedFile]);

  useEffect(() => {
    termEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [terminalHistory.length]);

  useEffect(() => {
    if (!activeArt) return;
    const latest = activeArt.versions[activeArt.versions.length - 1]?.n ?? 1;
    setArtVersion(latest);
    setArtPlaying(false);
    setArtShowSource(false);
  }, [activeArt?.id]);

  useEffect(() => {
    if (!activeArt) return;
    if (!isTauri) {
      setArtContent('');
      return;
    }
    void api
      .readArtifactVersion(activeArt.id, artVersion)
      .then(setArtContent)
      .catch((e) => setArtContent(`Error loading artifact: ${String(e)}`));
  }, [activeArt?.id, artVersion]);

  useEffect(() => {
    if (!selectedFile || !projectPath || !isTauri) return;
    void api
      .readProjectFile(projectPath, selectedFile)
      .then(setFileContent)
      .catch((e) => setFileContent(`Unable to read file: ${String(e)}`));
  }, [selectedFile, projectPath]);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const next = Math.min(720, Math.max(280, window.innerWidth - e.clientX));
      onResize(next);
    };
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging, onResize]);

  const submitCommit = async () => {
    const m = commitMsg.trim();
    if (!m || committing) return;
    setCommitting(true);
    try {
      await onCommit(m);
      setCommitMsg('');
    } finally {
      setCommitting(false);
    }
  };

  const baseTabs = [
    { id: 'changes', label: 'Changes' },
    { id: 'review', label: 'Review' },
    { id: 'files', label: 'Files' },
  ];

  const dynTab = dynamicTabs.find((t) => t.id === activeTab);

  return (
    <>
      <div
        className={`m-resizer ${dragging ? 'dragging' : ''}`}
        title="Drag to resize · Double-click to reset (340px)"
        onMouseDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDoubleClick={() => {
          onResize(340);
          onToast('Side panel reset to 340px');
        }}
      />
      <aside className="shrink-0 flex flex-col min-h-0" style={{ width, background: 'var(--m-sidebar)' }}>
        {/* Tab bar: Changes, Review, Files (NO Todo), dynamic closable tabs, NO X at end of header */}
        <div
          className="h-11 px-2 flex items-center gap-1 shrink-0 overflow-x-auto m-scroll"
          style={{ borderBottom: '1px solid var(--m-line)' }}
        >
          {baseTabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => onSelectTab(t.id)}
                className="h-7 px-2.5 rounded-lg text-[12.5px] font-medium cursor-pointer shrink-0 transition-colors"
                style={{
                  background: active ? 'var(--m-sel)' : 'transparent',
                  color: active ? 'var(--m-fg)' : 'var(--m-muted)',
                }}
              >
                {t.label}
              </button>
            );
          })}
          {dynamicTabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <div
                key={t.id}
                className="h-7 rounded-lg flex items-center shrink-0 transition-colors"
                style={{ background: active ? 'var(--m-sel)' : 'transparent' }}
              >
                <button
                  onClick={() => onSelectTab(t.id)}
                  className="h-7 px-2.5 text-[12.5px] font-medium cursor-pointer"
                  style={{ color: active ? 'var(--m-fg)' : 'var(--m-muted)' }}
                >
                  {t.label}
                </button>
                <button
                  onClick={() => onCloseDynamicTab(t.id)}
                  className="pr-1.5 text-[12px] cursor-pointer hover:text-white"
                  style={{ color: 'var(--m-muted)' }}
                  aria-label={`Close ${t.label}`}
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {activeTab === 'changes' && (
            <>
              <div className="flex-1 min-h-0 overflow-y-auto m-scroll p-3 space-y-3">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="m-mono" style={{ color: 'var(--m-muted)' }}>
                    {git.files.length} files · {git.branch || 'HEAD'}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="m-mono">
                      <span style={{ color: 'var(--m-add)' }}>+{git.total_add}</span>{' '}
                      <span style={{ color: 'var(--m-del)' }}>−{git.total_del}</span>
                    </span>
                    <button
                      onClick={onRefreshGit}
                      className="px-1.5 py-0.5 rounded text-[12px] cursor-pointer hover:bg-white/5"
                      style={{ border: '1px solid var(--m-line)', color: 'var(--m-muted)' }}
                    >
                      Refresh
                    </button>
                  </div>
                </div>

                {git.files.length === 0 ? (
                  <div className="p-4 rounded-[10px] text-[12.5px]" style={{ border: '1px solid var(--m-line)', color: 'var(--m-muted)' }}>
                    Working tree is clean.
                  </div>
                ) : (
                  git.files.map((f) => (
                    <div
                      key={f.path}
                      className="rounded-[10px] overflow-hidden"
                      style={{ border: '1px solid var(--m-line)', background: 'var(--m-bg)' }}
                    >
                      <button
                        onClick={() => onJumpToFile(f.path)}
                        className="w-full px-2.5 py-1.5 flex items-center justify-between text-[12px] m-mono gap-2 cursor-pointer hover:bg-white/5"
                        style={{ background: 'var(--m-raised)', borderBottom: f.diff.length ? '1px solid var(--m-line)' : undefined }}
                      >
                        <span className="truncate" style={{ color: 'var(--m-fg)' }}>
                          {f.path}
                        </span>
                        <span className="shrink-0">
                          <span style={{ color: 'var(--m-add)' }}>+{f.add}</span>{' '}
                          <span style={{ color: 'var(--m-del)' }}>−{f.del}</span>
                        </span>
                      </button>
                      {f.diff.length > 0 && (
                        <div className="py-1 m-mono text-[12px] overflow-x-auto m-scroll">
                          {f.diff.map((d, i) => {
                            const bg =
                              d.kind === 'add' ? 'var(--m-add-bg)' : d.kind === 'del' ? 'var(--m-del-bg)' : 'transparent';
                            const fg =
                              d.kind === 'add'
                                ? 'var(--m-add)'
                                : d.kind === 'del'
                                ? 'var(--m-del)'
                                : d.kind === 'hunk'
                                ? 'var(--m-muted)'
                                : 'var(--m-fg)';
                            const sym = d.kind === 'add' ? '+' : d.kind === 'del' ? '−' : ' ';
                            return (
                              <div key={i} className="px-2.5 py-0.5 flex gap-2 whitespace-pre" style={{ background: bg, color: fg }}>
                                <span className="w-3 text-center select-none">{sym}</span>
                                <span>{d.text}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Commit bar (one filled primary button) */}
              <div className="p-2.5 shrink-0 flex items-center gap-2" style={{ borderTop: '1px solid var(--m-line)', background: 'var(--m-bg)' }}>
                <input
                  type="text"
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void submitCommit();
                    }
                  }}
                  placeholder="Commit message…"
                  className="flex-1 h-8 px-2.5 rounded-lg text-[12.5px] outline-none"
                  style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                />
                <button
                  onClick={() => void submitCommit()}
                  disabled={!commitMsg.trim() || git.files.length === 0 || committing}
                  className="h-8 px-3 rounded-lg text-[12.5px] font-medium cursor-pointer shrink-0 disabled:opacity-40"
                  style={{ background: 'var(--m-accent)', color: 'var(--m-on-accent)' }}
                >
                  {committing ? '…' : 'Commit'}
                </button>
              </div>
            </>
          )}

          {activeTab === 'review' && (
            <div className="flex-1 min-h-0 overflow-y-auto m-scroll p-3 space-y-3">
              <div className="flex items-center gap-2">
                <select
                  value={reviewTarget}
                  onChange={(e) => setReviewTarget(e.target.value as 'uncommitted' | 'main')}
                  className="h-8 px-2 rounded-lg text-[12px] outline-none flex-1"
                  style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                >
                  <option value="uncommitted">Uncommitted changes</option>
                  <option value="main">Compare vs main</option>
                </select>
                <button
                  onClick={() => {
                    setResolvedFindings({});
                    onRunReview(reviewTarget);
                  }}
                  disabled={reviewRunning}
                  className="h-8 px-3 rounded-lg text-[12.5px] font-medium cursor-pointer shrink-0 flex items-center gap-1.5 disabled:opacity-60"
                  style={{ background: 'var(--m-accent)', color: 'var(--m-on-accent)' }}
                >
                  {reviewRunning && (
                    <span className="w-3 h-3 rounded-full border-[1.6px] m-spin" style={{ borderColor: 'currentColor', borderTopColor: 'transparent' }} />
                  )}
                  <span>{reviewRunning ? 'Reviewing…' : 'Run review'}</span>
                </button>
              </div>

              {reviewResult ? (
                <div className="space-y-2.5">
                  <div className="p-3 rounded-[10px] space-y-1.5" style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line)' }}>
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-medium" style={{ color: 'var(--m-muted)' }}>
                        Verdict
                      </span>
                      <span
                        className="px-2 py-0.5 rounded-md m-mono text-[12px]"
                        style={{
                          border: '1px solid var(--m-line-strong)',
                          color: reviewResult.verdict === 'correct' ? 'var(--m-add)' : 'var(--m-wait)',
                        }}
                      >
                        {reviewResult.verdict}
                      </span>
                    </div>
                    {reviewResult.summary && (
                      <div className="text-[12.5px] leading-[1.5]" style={{ color: 'var(--m-fg)' }}>
                        {reviewResult.summary}
                      </div>
                    )}
                  </div>

                  {reviewResult.findings.length === 0 ? (
                    <div className="p-3 rounded-[10px] text-[12.5px]" style={{ border: '1px solid var(--m-line)', color: 'var(--m-muted)' }}>
                      No issues found.
                    </div>
                  ) : (
                    reviewResult.findings.map((f, i) => {
                      const done = !!resolvedFindings[i];
                      const pColor =
                        f.priority === 'P0' || f.priority === 'P1'
                          ? 'var(--m-danger)'
                          : f.priority === 'P2'
                          ? 'var(--m-wait)'
                          : 'var(--m-muted)';
                      return (
                        <div
                          key={i}
                          className="rounded-[10px] p-3 space-y-1.5"
                          style={{ border: '1px solid var(--m-line)', background: 'var(--m-bg)', opacity: done ? 0.55 : 1 }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              onClick={() => onJumpToFile(f.file)}
                              className="m-mono text-[12px] truncate cursor-pointer hover:underline"
                              style={{ color: 'var(--m-accent)' }}
                            >
                              {f.file}:{f.line}
                            </button>
                            <span className="px-1.5 py-0.5 rounded m-mono text-[12px] shrink-0" style={{ border: '1px solid var(--m-line-strong)', color: pColor }}>
                              {f.priority}
                            </span>
                          </div>
                          <div className="text-[13.5px] font-medium" style={{ color: 'var(--m-fg)' }}>
                            {f.title}
                          </div>
                          <div className="text-[12.5px] leading-[1.5]" style={{ color: 'var(--m-muted)' }}>
                            {f.body}
                          </div>
                          <button
                            onClick={() => setResolvedFindings((prev) => ({ ...prev, [i]: !prev[i] }))}
                            className="h-7 px-2.5 rounded-lg text-[12px] cursor-pointer mt-1"
                            style={{ border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                          >
                            {done ? 'Reopen' : 'Mark resolved'}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="text-[12.5px] p-3 rounded-[10px]" style={{ border: '1px solid var(--m-line)', color: 'var(--m-muted)' }}>
                  Runs <span className="m-mono">mora review --json</span> on your selected target and displays structured P0–P3 findings here.
                </div>
              )}
            </div>
          )}

          {activeTab === 'files' && (
            <div className="flex-1 min-h-0 overflow-y-auto m-scroll p-3 space-y-3">
              <div className="space-y-0.5 max-h-64 overflow-y-auto m-scroll">
                {files.length === 0 ? (
                  <div className="text-[12px] px-2 py-2" style={{ color: 'var(--m-muted)' }}>
                    No files loaded.
                  </div>
                ) : (
                  files.map((f) => (
                    <button
                      key={f.path}
                      onClick={() => setSelectedFile(f.path)}
                      className="w-full h-7 px-2 rounded-lg flex items-center justify-between text-[12px] cursor-pointer hover:bg-white/5"
                      style={{ background: selectedFile === f.path ? 'var(--m-sel)' : 'transparent' }}
                    >
                      <span className="m-mono truncate" style={{ color: 'var(--m-fg)' }}>
                        {f.path}
                      </span>
                      <span className="m-mono shrink-0" style={{ color: 'var(--m-faint)' }}>
                        {f.size > 1024 ? `${(f.size / 1024).toFixed(1)}k` : `${f.size}b`}
                      </span>
                    </button>
                  ))
                )}
              </div>
              {selectedFile && (
                <div className="rounded-[10px] overflow-hidden" style={{ border: '1px solid var(--m-line)', background: 'var(--m-bg)' }}>
                  <div className="px-3 py-1.5 text-[12px] m-mono" style={{ background: 'var(--m-raised)', borderBottom: '1px solid var(--m-line)', color: 'var(--m-muted)' }}>
                    {selectedFile}
                  </div>
                  <pre className="p-3 m-mono text-[12px] overflow-x-auto max-h-96 m-scroll leading-[1.55]" style={{ color: 'var(--m-fg)' }}>
                    {fileContent}
                  </pre>
                </div>
              )}
            </div>
          )}

          {dynTab?.type === 'artifact' && activeArt && (
            <div className="flex flex-col flex-1 min-h-0">
              <div
                className="px-3 py-2 flex flex-wrap items-center gap-1.5 shrink-0"
                style={{ borderBottom: '1px solid var(--m-line)', background: 'var(--m-bg)' }}
              >
                <span className="text-[13px] font-medium truncate max-w-[160px]" style={{ color: 'var(--m-fg)' }}>
                  {activeArt.title}
                </span>
                <select
                  value={artVersion}
                  onChange={(e) => setArtVersion(Number(e.target.value))}
                  className="h-7 px-1.5 rounded-lg m-mono text-[12px] outline-none cursor-pointer"
                  style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                >
                  {activeArt.versions.map((v) => (
                    <option key={v.n} value={v.n}>
                      v{v.n}
                    </option>
                  ))}
                </select>
                <div className="p-0.5 rounded-lg flex items-center" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
                  <button
                    onClick={() => setArtPlaying(false)}
                    className="h-6 px-2 rounded-md text-[12px] cursor-pointer"
                    style={{ background: !artPlaying ? 'var(--m-bg)' : 'transparent', color: !artPlaying ? 'var(--m-fg)' : 'var(--m-muted)' }}
                  >
                    Stop
                  </button>
                  <button
                    onClick={() => setArtPlaying(true)}
                    className="h-6 px-2 rounded-md text-[12px] cursor-pointer"
                    style={{ background: artPlaying ? 'var(--m-bg)' : 'transparent', color: artPlaying ? 'var(--m-fg)' : 'var(--m-muted)' }}
                  >
                    Play
                  </button>
                </div>
                <button
                  onClick={() => setArtShowSource((v) => !v)}
                  className="h-7 px-2 rounded-lg text-[12px] cursor-pointer"
                  style={{
                    background: artShowSource ? 'var(--m-sel)' : 'transparent',
                    border: '1px solid var(--m-line)',
                    color: 'var(--m-fg)',
                  }}
                >
                  Source
                </button>
                <div className="flex-1" />
                <button
                  onClick={() => {
                    const idx = artifacts.findIndex((a) => a.id === activeArt.id);
                    const prev = artifacts[(idx - 1 + artifacts.length) % artifacts.length];
                    if (prev) onSelectArtifact(prev);
                  }}
                  className="m-btn-icon !w-7 !h-7"
                  title="Previous artifact"
                >
                  ‹
                </button>
                <button
                  onClick={() => {
                    const idx = artifacts.findIndex((a) => a.id === activeArt.id);
                    const next = artifacts[(idx + 1) % artifacts.length];
                    if (next) onSelectArtifact(next);
                  }}
                  className="m-btn-icon !w-7 !h-7"
                  title="Next artifact"
                >
                  ›
                </button>
                <button
                  onClick={async () => {
                    try {
                      const p = await api.openArtifactExternal(activeArt.id, artVersion);
                      await openPath(p);
                    } catch (e) {
                      onToast(String(e));
                    }
                  }}
                  className="m-btn-icon !w-7 !h-7"
                  title="Open in browser"
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                    <path d="M9 3h4v4M13 3L7.5 8.5M12 9.5v3a1 1 0 01-1 1H3.5a1 1 0 01-1-1V5a1 1 0 011-1h3" />
                  </svg>
                </button>
              </div>
              <div className="flex-1 overflow-auto m-scroll p-3">
                {artShowSource ? (
                  <pre className="p-3 rounded-[10px] m-mono text-[12px] overflow-x-auto" style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line)', color: 'var(--m-fg)' }}>
                    {artContent}
                  </pre>
                ) : (
                  <iframe
                    title={activeArt.title}
                    sandbox={artPlaying ? 'allow-scripts' : ''}
                    srcDoc={artContent}
                    className="w-full h-[540px] rounded-[10px] bg-white"
                    style={{ border: '1px solid var(--m-line)' }}
                  />
                )}
              </div>
            </div>
          )}

          {dynTab?.type === 'subagent' && (() => {
            const sa = subagents.find((s) => s.id === dynTab.refId);
            if (!sa) return <div className="p-4 text-[12.5px]" style={{ color: 'var(--m-muted)' }}>Subagent not found.</div>;
            return (
              <div className="flex-1 min-h-0 overflow-y-auto m-scroll p-3.5 space-y-3">
                <div className="flex items-center gap-2">
                  {sa.status === 'running' ? (
                    <span className="w-2.5 h-2.5 rounded-full border-[1.5px] m-spin shrink-0" style={{ borderColor: 'var(--m-work)', borderTopColor: 'transparent' }} />
                  ) : (
                    <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: sa.status === 'failed' ? 'var(--m-danger)' : 'var(--m-add)' }} />
                  )}
                  <span className="m-mono text-[13px] font-medium truncate" style={{ color: 'var(--m-fg)' }}>
                    {sa.agent || sa.id}
                  </span>
                  <span className="ml-auto m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                    {sa.duration}
                  </span>
                </div>
                <div className="text-[12px] m-mono" style={{ color: 'var(--m-muted)' }}>
                  id: {sa.id} · {sa.status}
                </div>
                {sa.calls.length > 0 && (
                  <div className="rounded-[10px] overflow-hidden" style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line)' }}>
                    <div className="px-3 py-1.5 text-[12px] font-medium" style={{ background: 'var(--m-raised)', borderBottom: '1px solid var(--m-line)', color: 'var(--m-muted)' }}>
                      Tool calls ({sa.calls.length})
                    </div>
                    <div className="divide-y" style={{ borderColor: 'var(--m-line)' }}>
                      {sa.calls.map((c) => (
                        <div key={c.id} className="px-3 py-2 space-y-1 text-[12px]">
                          <div className="flex items-center gap-2">
                            <span className="font-medium shrink-0" style={{ color: 'var(--m-muted)' }}>
                              {c.name}
                            </span>
                            <span className="m-mono truncate flex-1" style={{ color: 'var(--m-fg)' }}>
                              {c.title}
                            </span>
                            <span
                              className="m-mono shrink-0"
                              style={{
                                color:
                                  c.status === 'failed'
                                    ? 'var(--m-danger)'
                                    : c.status === 'completed'
                                    ? 'var(--m-add)'
                                    : 'var(--m-work)',
                              }}
                            >
                              {c.status}
                            </span>
                          </div>
                          {c.output && (
                            <pre className="p-2 rounded m-mono text-[12px] max-h-32 overflow-auto m-scroll whitespace-pre-wrap" style={{ background: 'var(--m-raised)', color: 'var(--m-muted)' }}>
                              {c.output}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {sa.text && (
                  <div className="p-3 rounded-[10px] text-[13px] whitespace-pre-wrap leading-[1.55]" style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line)', color: 'var(--m-fg)' }}>
                    {sa.text}
                  </div>
                )}
              </div>
            );
          })()}

          {dynTab?.type === 'terminal' && (
            <div className="flex flex-col flex-1 min-h-0">
              <div className="px-3 py-1.5 flex items-center justify-between text-[12px] shrink-0" style={{ borderBottom: '1px solid var(--m-line)', color: 'var(--m-muted)' }}>
                <span className="m-mono truncate">{projectPath}</span>
                {terminalHistory.length > 0 && (
                  <button onClick={onClearTerminal} className="text-[12px] cursor-pointer hover:text-white shrink-0">
                    Clear
                  </button>
                )}
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto m-scroll p-3 m-mono text-[12px] space-y-3">
                {terminalHistory.length === 0 ? (
                  <div style={{ color: 'var(--m-faint)' }}>Run a shell command in Git Bash below.</div>
                ) : (
                  terminalHistory.map((entry, idx) => (
                    <div key={idx} className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span style={{ color: 'var(--m-add)' }}>$</span>
                        <span className="flex-1 break-all" style={{ color: 'var(--m-fg)' }}>
                          {entry.command}
                        </span>
                        <span style={{ color: entry.exit_code === 0 ? 'var(--m-faint)' : 'var(--m-danger)' }}>
                          exit {entry.exit_code} · {(entry.duration_ms / 1000).toFixed(1)}s
                        </span>
                      </div>
                      {entry.stdout && (
                        <pre className="whitespace-pre-wrap break-words" style={{ color: 'var(--m-muted)' }}>
                          {entry.stdout}
                        </pre>
                      )}
                      {entry.stderr && (
                        <pre className="whitespace-pre-wrap break-words" style={{ color: 'var(--m-danger)' }}>
                          {entry.stderr}
                        </pre>
                      )}
                    </div>
                  ))
                )}
                <div ref={termEndRef} />
              </div>
              <div className="p-2.5 shrink-0 flex items-center gap-2" style={{ borderTop: '1px solid var(--m-line)', background: 'var(--m-bg)' }}>
                <span className="m-mono text-[12px]" style={{ color: 'var(--m-add)' }}>
                  $
                </span>
                <input
                  type="text"
                  value={termCmd}
                  onChange={(e) => setTermCmd(e.target.value)}
                  disabled={terminalRunning}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && termCmd.trim()) {
                      e.preventDefault();
                      onRunTerminal(termCmd.trim());
                      setTermCmd('');
                    }
                  }}
                  placeholder={terminalRunning ? 'Running…' : 'Enter command…'}
                  className="flex-1 h-8 px-2 rounded-lg m-mono text-[12px] outline-none"
                  style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
                />
              </div>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
