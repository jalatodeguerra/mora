import { useEffect, useRef, useState } from 'react';
import { openPath } from '@tauri-apps/plugin-opener';
import { isTauri } from '../lib/ipc';
import type { ProjectEntry, SessionMeta, SessionSummary } from '../types';

interface Props {
  projects: ProjectEntry[];
  sessionsByProject: Record<string, SessionSummary[]>;
  sessionMeta: Record<string, SessionMeta>;
  activeProjectPath: string;
  activeSessionId: string | null;
  runningSessionId: string | null;
  artifactCount: number;
  onNewSession: () => void;
  onNewSessionInProject: (projectPath: string) => void;
  onAddProject: () => void;
  onRemoveProject: (projectPath: string) => void;
  onSelectSession: (projectPath: string, sessionId: string) => void;
  onSelectProject: (projectPath: string) => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onTogglePinSession: (sessionId: string) => void;
  onToggleArchiveSession: (sessionId: string) => void;
  onDeleteSession: (projectPath: string, sessionId: string) => void;
  onOpenLibrary: () => void;
  onOpenSettings: () => void;
  onToast: (msg: string) => void;
}

type CtxPayload =
  | { kind: 'project'; project: ProjectEntry; archivedCount: number }
  | { kind: 'session'; projectPath: string; session: SessionSummary }
  | { kind: 'empty' };

type CtxMenu = CtxPayload & { x: number; y: number };

function formatAge(updatedAt?: string): string {
  if (!updatedAt) return '';
  const ts = Date.parse(updatedAt);
  if (Number.isNaN(ts)) return '';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function Sidebar({
  projects,
  sessionsByProject,
  sessionMeta,
  activeProjectPath,
  activeSessionId,
  runningSessionId,
  onNewSession,
  onNewSessionInProject,
  onAddProject,
  onRemoveProject,
  onSelectSession,
  onSelectProject,
  onRenameSession,
  onTogglePinSession,
  onToggleArchiveSession,
  onDeleteSession,
  onOpenLibrary,
  onOpenSettings,
  onToast,
}: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [showArchived, setShowArchived] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<CtxMenu | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  const openMenuAt = (e: React.MouseEvent, payload: CtxPayload) => {
    e.preventDefault();
    e.stopPropagation();
    const estW = 196;
    const estH = 220;
    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - estW));
    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - estH));
    setMenu({ ...payload, x, y });
  };

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) close();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  const copyText = (text: string, msg: string) => {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(text).then(() => onToast(msg));
    } else {
      onToast(msg);
    }
  };

  const displayTitle = (s: SessionSummary) =>
    sessionMeta[s.sessionId]?.title || s.title || 'Untitled session';

  const commitRename = (sid: string) => {
    onRenameSession(sid, renameDraft.trim());
    setRenamingId(null);
    setRenameDraft('');
  };

  const renderSessionRow = (projectPath: string, s: SessionSummary) => {
    const meta = sessionMeta[s.sessionId];
    const active = s.sessionId === activeSessionId;
    const running = s.sessionId === runningSessionId;
    const title = displayTitle(s);

    if (renamingId === s.sessionId) {
      return (
        <div key={s.sessionId} className="px-1.5 py-0.5">
          <input
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => commitRename(s.sessionId)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitRename(s.sessionId);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setRenamingId(null);
                setRenameDraft('');
              }
            }}
            className="w-full h-7 px-2 rounded-lg text-[12.5px] outline-none"
            style={{
              background: 'var(--m-bg)',
              border: '1px solid var(--m-line-strong)',
              color: 'var(--m-fg)',
            }}
          />
        </div>
      );
    }

    return (
      <button
        key={s.sessionId}
        onClick={() => onSelectSession(projectPath, s.sessionId)}
        onContextMenu={(e) => openMenuAt(e, { kind: 'session', projectPath, session: s })}
        className="w-full h-7 px-2.5 rounded-lg flex items-center gap-1.5 text-left cursor-pointer transition-colors hover:bg-white/5"
        style={{ background: active ? 'var(--m-sel)' : 'transparent' }}
      >
        {running && (
          <span
            className="w-3 h-3 rounded-full border-[1.5px] m-spin shrink-0"
            style={{ borderColor: 'var(--m-work)', borderTopColor: 'transparent' }}
          />
        )}
        {!running && meta?.pinned && (
          <svg
            width="11"
            height="11"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
            style={{ color: 'var(--m-muted)' }}
          >
            <path d="M9.5 2.5l4 4-1.5 1.5-1.5-.5-2.5 2.5.5 1.5L7 13l-2.5-2.5L2 13l2.5-2.5L2 8l1.5-1.5 1.5.5L7.5 4.5 7 3l2.5-.5z" />
          </svg>
        )}
        <span
          className="text-[12.5px] font-normal truncate flex-1"
          style={{ color: active ? 'var(--m-fg)' : 'var(--m-muted)' }}
        >
          {title}
        </span>
        <span className="text-[12px] shrink-0" style={{ color: 'var(--m-faint)' }}>
          {formatAge(s.updatedAt)}
        </span>
      </button>
    );
  };

  return (
    <aside
      className="w-[260px] shrink-0 flex flex-col min-h-0 select-none"
      style={{ background: 'var(--m-sidebar)', borderRight: '1px solid var(--m-line)' }}
    >
      <div className="p-2.5 shrink-0 flex items-center gap-1.5" style={{ borderBottom: '1px solid var(--m-line)' }}>
        <button
          onClick={onNewSession}
          className="flex-1 h-8 px-2.5 rounded-lg flex items-center gap-2 text-[13px] font-medium cursor-pointer transition-colors hover:brightness-110"
          style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)', color: 'var(--m-fg)' }}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <line x1="8" y1="3" x2="8" y2="13" />
            <line x1="3" y1="8" x2="13" y2="8" />
          </svg>
          <span>New session</span>
        </button>
        <button
          onClick={onAddProject}
          className="m-btn-icon !w-8 !h-8 shrink-0"
          title="Add project folder"
          aria-label="Add project folder"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
            <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.3 1.5H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7.5Z" />
          </svg>
        </button>
      </div>

      {/* Antigravity-style clean project tree: folder icon, compact 12.5px titles, NO dots, NO diff lines */}
      <nav
        className="flex-1 overflow-y-auto m-scroll px-2 py-2 space-y-2"
        onScroll={() => menu && setMenu(null)}
        onContextMenu={(e) => openMenuAt(e, { kind: 'empty' })}
      >
        {projects.map((p) => {
          const isCollapsed = !!collapsed[p.path];
          const allSessions = sessionsByProject[p.path] || [];
          const activeSessions = allSessions
            .filter((s) => !sessionMeta[s.sessionId]?.archived)
            .sort((a, b) => {
              const ap = sessionMeta[a.sessionId]?.pinned ? 1 : 0;
              const bp = sessionMeta[b.sessionId]?.pinned ? 1 : 0;
              return bp - ap;
            });
          const archivedSessions = allSessions.filter((s) => !!sessionMeta[s.sessionId]?.archived);
          const isActiveProj = p.path === activeProjectPath;
          const archOpen = !!showArchived[p.path];

          return (
            <div key={p.path}>
              <button
                onClick={() => {
                  setCollapsed((prev) => ({ ...prev, [p.path]: !prev[p.path] }));
                  onSelectProject(p.path);
                }}
                onContextMenu={(e) =>
                  openMenuAt(e, { kind: 'project', project: p, archivedCount: archivedSessions.length })
                }
                className="w-full h-7 px-2 rounded-md flex items-center gap-1.5 text-[12px] font-medium cursor-pointer hover:bg-white/5"
                style={{ color: isActiveProj ? 'var(--m-fg)' : 'var(--m-muted)' }}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  style={{ transform: `rotate(${isCollapsed ? '-90deg' : '0deg'})`, transition: 'transform 120ms' }}
                >
                  <path d="M4 6l4 4 4-4" />
                </svg>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" className="shrink-0">
                  <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.3 1.5H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7.5Z" />
                </svg>
                <span className="truncate">{p.name}</span>
                <span className="ml-auto m-mono text-[12px]" style={{ color: 'var(--m-faint)' }}>
                  {activeSessions.length}
                </span>
              </button>

              {!isCollapsed && (
                <div className="mt-0.5 space-y-0.5 pl-2">
                  {activeSessions.length === 0 && archivedSessions.length === 0 ? (
                    <div className="h-7 px-2.5 flex items-center text-[12px]" style={{ color: 'var(--m-faint)' }}>
                      No sessions yet
                    </div>
                  ) : (
                    activeSessions.map((s) => renderSessionRow(p.path, s))
                  )}

                  {archivedSessions.length > 0 && (
                    <div className="pt-0.5">
                      <button
                        onClick={() => setShowArchived((prev) => ({ ...prev, [p.path]: !prev[p.path] }))}
                        className="w-full h-6 px-2.5 rounded-md flex items-center gap-1.5 text-[12px] cursor-pointer hover:bg-white/5"
                        style={{ color: 'var(--m-faint)' }}
                      >
                        <svg
                          width="10"
                          height="10"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          style={{ transform: `rotate(${archOpen ? '0deg' : '-90deg'})`, transition: 'transform 120ms' }}
                        >
                          <path d="M4 6l4 4 4-4" />
                        </svg>
                        <span>Archived ({archivedSessions.length})</span>
                      </button>
                      {archOpen && (
                        <div className="mt-0.5 space-y-0.5 opacity-75">
                          {archivedSessions.map((s) => renderSessionRow(p.path, s))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Icon-only footer: Library & Settings (NO Memory here) */}
      <div className="px-2 py-1.5 shrink-0 flex items-center gap-1" style={{ borderTop: '1px solid var(--m-line)' }}>
        <button onClick={onOpenLibrary} className="m-btn-icon" title="Library" aria-label="Library">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="2.5" width="5" height="5" rx="1" />
            <rect x="9" y="2.5" width="5" height="5" rx="1" />
            <rect x="2" y="9.5" width="5" height="4" rx="1" />
            <rect x="9" y="9.5" width="5" height="4" rx="1" />
          </svg>
        </button>
        <button onClick={onOpenSettings} className="m-btn-icon" title="Settings (Ctrl+,)" aria-label="Settings">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="8" cy="8" r="2.2" />
            <path d="M8 1.8v1.6M8 12.6v1.6M2.7 4.7l1.3.8M12 10.5l1.3.8M1.8 8h1.6M12.6 8h1.6M2.7 11.3l1.3-.8M12 5.5l1.3-.8" />
          </svg>
        </button>
      </div>

      {/* Right-click context menu (Neutrino Blend style) */}
      {menu && (
        <div
          ref={menuRef}
          className="fixed z-50 min-w-[184px] rounded-xl p-1.5 m-pop-shadow text-[12.5px]"
          style={{
            left: menu.x,
            top: menu.y,
            background: 'var(--m-bg)',
            border: '1px solid var(--m-line-strong)',
          }}
        >
          {menu.kind === 'project' && (
            <>
              <MenuItem
                label="New session"
                onClick={() => {
                  onNewSessionInProject(menu.project.path);
                  setMenu(null);
                }}
              />
              <MenuItem
                label="Open folder"
                onClick={() => {
                  if (isTauri) void openPath(menu.project.path);
                  setMenu(null);
                }}
              />
              <MenuItem
                label="Copy path"
                onClick={() => {
                  copyText(menu.project.path, 'Copied project path');
                  setMenu(null);
                }}
              />
              {menu.archivedCount > 0 && (
                <MenuItem
                  label={`${showArchived[menu.project.path] ? 'Hide' : 'Show'} archived (${menu.archivedCount})`}
                  onClick={() => {
                    const p = menu.project.path;
                    setShowArchived((prev) => ({ ...prev, [p]: !prev[p] }));
                    setCollapsed((prev) => ({ ...prev, [p]: false }));
                    setMenu(null);
                  }}
                />
              )}
              <div className="my-1" style={{ borderTop: '1px solid var(--m-line)' }} />
              <MenuItem
                label="Remove from sidebar"
                danger
                onClick={() => {
                  onRemoveProject(menu.project.path);
                  setMenu(null);
                }}
              />
            </>
          )}

          {menu.kind === 'session' && (() => {
            const meta = sessionMeta[menu.session.sessionId];
            return (
              <>
                <MenuItem
                  label="Rename…"
                  onClick={() => {
                    setRenamingId(menu.session.sessionId);
                    setRenameDraft(displayTitle(menu.session));
                    setMenu(null);
                  }}
                />
                <MenuItem
                  label={meta?.pinned ? 'Unpin' : 'Pin'}
                  onClick={() => {
                    onTogglePinSession(menu.session.sessionId);
                    setMenu(null);
                  }}
                />
                <MenuItem
                  label={meta?.archived ? 'Unarchive' : 'Archive'}
                  onClick={() => {
                    onToggleArchiveSession(menu.session.sessionId);
                    setMenu(null);
                  }}
                />
                <MenuItem
                  label="Copy session ID"
                  onClick={() => {
                    copyText(menu.session.sessionId, 'Copied session ID');
                    setMenu(null);
                  }}
                />
                <div className="my-1" style={{ borderTop: '1px solid var(--m-line)' }} />
                <MenuItem
                  label="Delete session"
                  danger
                  onClick={() => {
                    onDeleteSession(menu.projectPath, menu.session.sessionId);
                    setMenu(null);
                  }}
                />
              </>
            );
          })()}

          {menu.kind === 'empty' && (
            <>
              <MenuItem
                label="New session"
                onClick={() => {
                  onNewSession();
                  setMenu(null);
                }}
              />
              <MenuItem
                label="Add project folder…"
                onClick={() => {
                  onAddProject();
                  setMenu(null);
                }}
              />
            </>
          )}
        </div>
      )}
    </aside>
  );
}

function MenuItem({
  label,
  danger,
  onClick,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="w-full h-[30px] px-2.5 rounded-lg flex items-center text-left cursor-pointer hover:bg-white/5 transition-colors"
      style={{ color: danger ? 'var(--m-danger)' : 'var(--m-fg)' }}
    >
      {label}
    </button>
  );
}
