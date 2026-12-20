import { useState } from 'react';
import type { ArtifactMeta } from '../types';

interface Props {
  open: boolean;
  artifacts: ArtifactMeta[];
  onClose: () => void;
  onOpenArtifact: (art: ArtifactMeta) => void;
}

export function LibraryModal({ open, artifacts, onClose, onOpenArtifact }: Props) {
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [search, setSearch] = useState('');

  if (!open) return null;

  const q = search.trim().toLowerCase();
  const filtered = artifacts.filter(
    (a) => !q || a.title.toLowerCase().includes(q) || a.folder.toLowerCase().includes(q),
  );

  const byFolder: Record<string, ArtifactMeta[]> = {};
  for (const a of filtered) {
    const f = a.folder || 'General';
    (byFolder[f] ||= []).push(a);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--m-scrim)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-[820px] max-h-[82vh] rounded-[14px] flex flex-col overflow-hidden m-pop-shadow"
        style={{ background: 'var(--m-bg)', border: '1px solid var(--m-line-strong)' }}
      >
        <div
          className="px-5 py-3.5 flex flex-wrap items-center gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--m-line)' }}
        >
          <div>
            <div className="text-[16px] font-semibold" style={{ color: 'var(--m-fg)' }}>
              Library
            </div>
            <div className="text-[12px] m-mono" style={{ color: 'var(--m-muted)' }}>
              {artifacts.length} artifacts · stored in app data, never the repo
            </div>
          </div>
          <div className="flex-1" />
          <div
            className="h-8 px-2.5 rounded-lg flex items-center gap-2 w-48"
            style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}
          >
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter artifacts"
              className="w-full bg-transparent outline-none text-[12.5px]"
              style={{ color: 'var(--m-fg)' }}
            />
          </div>
          <div className="p-0.5 rounded-lg flex items-center" style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}>
            <button
              onClick={() => setView('grid')}
              className="h-6 px-2.5 rounded-md text-[12px] font-medium cursor-pointer"
              style={{ background: view === 'grid' ? 'var(--m-bg)' : 'transparent', color: view === 'grid' ? 'var(--m-fg)' : 'var(--m-muted)' }}
            >
              Grid
            </button>
            <button
              onClick={() => setView('list')}
              className="h-6 px-2.5 rounded-md text-[12px] font-medium cursor-pointer"
              style={{ background: view === 'list' ? 'var(--m-bg)' : 'transparent', color: view === 'list' ? 'var(--m-fg)' : 'var(--m-muted)' }}
            >
              List
            </button>
          </div>
          <button onClick={onClose} className="m-btn-icon" aria-label="Close Library">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M4 4l8 8M12 4L4 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto m-scroll p-5">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-[13px]" style={{ color: 'var(--m-muted)' }}>
              No artifacts saved yet in <span className="m-mono">%USERPROFILE%\.mora\artifacts</span>.
            </div>
          ) : view === 'list' ? (
            <div className="rounded-[10px] overflow-hidden" style={{ border: '1px solid var(--m-line)' }}>
              {filtered.map((a, i) => {
                const latest = a.versions[a.versions.length - 1]?.n ?? 1;
                return (
                  <button
                    key={a.id}
                    onClick={() => onOpenArtifact(a)}
                    className="w-full h-12 px-4 flex items-center gap-3 text-left cursor-pointer hover:bg-white/5"
                    style={i > 0 ? { borderTop: '1px solid var(--m-line)' } : undefined}
                  >
                    <span className="text-[13.5px] font-medium flex-1 truncate" style={{ color: 'var(--m-fg)' }}>
                      {a.title}
                    </span>
                    <span className="m-mono text-[12px] px-2 py-0.5 rounded" style={{ background: 'var(--m-raised)', color: 'var(--m-muted)' }}>
                      {a.folder || 'General'}
                    </span>
                    <span className="m-mono text-[12px]" style={{ color: 'var(--m-muted)' }}>
                      v{latest}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            Object.entries(byFolder).map(([folder, list]) => (
              <div key={folder} className="mb-5 last:mb-0">
                <div className="text-[12px] font-medium mb-2" style={{ color: 'var(--m-muted)' }}>
                  {folder}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {list.map((a) => {
                    const latest = a.versions[a.versions.length - 1]?.n ?? 1;
                    return (
                      <button
                        key={a.id}
                        onClick={() => onOpenArtifact(a)}
                        className="rounded-[10px] overflow-hidden text-left cursor-pointer hover:brightness-110"
                        style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line)' }}
                      >
                        <div className="h-24 p-3 flex flex-col justify-between" style={{ background: 'var(--m-bg)', borderBottom: '1px solid var(--m-line)' }}>
                          <div className="w-14 h-2 rounded-full" style={{ background: 'var(--m-accent)', opacity: 0.5 }} />
                          <div className="space-y-1.5">
                            <div className="w-full h-1.5 rounded-full" style={{ background: 'var(--m-line-strong)' }} />
                            <div className="w-3/4 h-1.5 rounded-full" style={{ background: 'var(--m-line)' }} />
                          </div>
                        </div>
                        <div className="p-3">
                          <div className="text-[13.5px] font-medium truncate" style={{ color: 'var(--m-fg)' }}>
                            {a.title}
                          </div>
                          <div className="text-[12px] m-mono mt-0.5" style={{ color: 'var(--m-muted)' }}>
                            {a.kind} · v{latest}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
