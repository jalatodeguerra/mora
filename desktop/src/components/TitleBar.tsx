import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '../lib/ipc';
import type { AcpStatus } from '../types';

interface Props {
  sidebarOpen: boolean;
  overviewOpen: boolean;
  panelOpen: boolean;
  sessionTitle: string;
  acpStatus: AcpStatus;
  onToggleSidebar: () => void;
  onToggleOverview: () => void;
  onTogglePanel: () => void;
  onOpenInTui: () => void;
  onReconnect: () => void;
}

export function TitleBar({
  sidebarOpen,
  overviewOpen,
  panelOpen,
  sessionTitle,
  acpStatus,
  onToggleSidebar,
  onToggleOverview,
  onTogglePanel,
  onOpenInTui,
  onReconnect,
}: Props) {
  const handleMin = () => {
    if (isTauri) void getCurrentWindow().minimize();
  };
  const handleMax = () => {
    if (isTauri) void getCurrentWindow().toggleMaximize();
  };
  const handleClose = () => {
    if (isTauri) void getCurrentWindow().close();
  };

  return (
    <header
      data-tauri-drag-region
      className="h-9 shrink-0 flex items-center justify-between px-2 select-none"
      style={{ background: 'var(--m-sidebar)', borderBottom: '1px solid var(--m-line)' }}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <button
          onClick={onToggleSidebar}
          className={`m-btn-icon ${sidebarOpen ? 'active' : ''}`}
          title="Toggle sidebar (Ctrl+B)"
          aria-label="Toggle sidebar"
          aria-pressed={sidebarOpen}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <line x1="6" y1="2.5" x2="6" y2="13.5" />
          </svg>
        </button>

        <div data-tauri-drag-region className="flex items-center gap-2 pl-1 pr-2 min-w-0">
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: 'var(--m-berry)' }} />
          <span data-tauri-drag-region className="text-[13px] font-medium tracking-tight" style={{ color: 'var(--m-fg)' }}>
            mora
          </span>
          {sessionTitle && (
            <span data-tauri-drag-region className="text-[12px] truncate hidden sm:inline m-mono" style={{ color: 'var(--m-muted)' }}>
              / {sessionTitle}
            </span>
          )}
          <button
            onClick={acpStatus.connected ? undefined : onReconnect}
            title={
              acpStatus.connected
                ? `Connected to ${acpStatus.binary}`
                : acpStatus.error || 'Disconnected — click to reconnect'
            }
            className={`w-2 h-2 rounded-full shrink-0 ${acpStatus.connected ? 'cursor-default' : 'cursor-pointer'}`}
            style={{ background: acpStatus.connected ? 'var(--m-add)' : 'var(--m-wait)' }}
            aria-label={acpStatus.connected ? 'Connected' : 'Reconnect'}
          />
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          onClick={onOpenInTui}
          className="m-btn-icon"
          title="Open current project and session in mora TUI"
          aria-label="Open in TUI"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="1.8" y="2.5" width="12.4" height="11" rx="2" />
            <path d="M4.8 6.2L7.2 8l-2.4 1.8" />
            <line x1="8.5" y1="10.2" x2="11.2" y2="10.2" />
          </svg>
        </button>

        {/* Two independent toggles: Overview card & Right side panel */}
        <button
          onClick={onToggleOverview}
          className={`m-btn-icon ${overviewOpen ? 'active' : ''}`}
          title="Toggle Overview card"
          aria-label="Toggle Overview card"
          aria-pressed={overviewOpen}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <rect x="8.5" y="4.5" width="3.5" height="5" rx="0.8" />
          </svg>
        </button>

        <button
          onClick={onTogglePanel}
          className={`m-btn-icon ${panelOpen ? 'active' : ''}`}
          title="Toggle side panel (Ctrl+Alt+B)"
          aria-label="Toggle side panel"
          aria-pressed={panelOpen}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <line x1="10" y1="2.5" x2="10" y2="13.5" />
          </svg>
        </button>

        <div className="h-4 w-px mx-1" style={{ background: 'var(--m-line)' }} />

        {/* Window controls */}
        <div className="flex items-center">
          <button
            onClick={handleMin}
            className="w-9 h-7 flex items-center justify-center rounded-sm cursor-pointer transition-colors hover:bg-white/10"
            style={{ color: 'var(--m-muted)' }}
            aria-label="Minimize"
          >
            <svg width="10" height="10" viewBox="0 0 10 10">
              <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
          <button
            onClick={handleMax}
            className="w-9 h-7 flex items-center justify-center rounded-sm cursor-pointer transition-colors hover:bg-white/10"
            style={{ color: 'var(--m-muted)' }}
            aria-label="Maximize"
          >
            <svg width="10" height="10" viewBox="0 0 10 10">
              <rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
          <button
            onClick={handleClose}
            className="w-9 h-7 flex items-center justify-center rounded-sm cursor-pointer transition-colors hover:bg-[#c42b1c] hover:text-white"
            style={{ color: 'var(--m-muted)' }}
            aria-label="Close"
          >
            <svg width="10" height="10" viewBox="0 0 10 10">
              <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
