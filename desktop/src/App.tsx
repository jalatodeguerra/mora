import { useCallback, useEffect, useRef, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { Transcript } from './components/Transcript';
import { Composer } from './components/Composer';
import { OverviewCard } from './components/OverviewCard';
import { RightPanel } from './components/RightPanel';
import { LibraryModal } from './components/LibraryModal';
import { SettingsView } from './components/SettingsView';
import { api, isTauri } from './lib/ipc';
import type {
  AcpStatus,
  ApprovalRequest,
  ArtifactMeta,
  AskUserRequest,
  BgTaskEntry,
  ConfigOption,
  ContextUsage,
  DynamicTab,
  FileEntry,
  GitChanges,
  LaunchTarget,
  MemoryNote,
  OverviewSectionState,
  PlanItem,
  ProjectEntry,
  PromptAttachment,
  PromptBlock,
  ProviderCatalogEntry,
  ReviewResult,
  SessionMeta,
  SessionSummary,
  SlashCommand,
  SubagentEntry,
  TerminalOutput,
  ToolCallItem,
  TranscriptBlock,
  WorkspaceResources,
} from './types';

const BUILTIN_SLASH_COMMANDS: SlashCommand[] = [
  { name: 'compact', description: 'Compact conversation history [focus]', source: 'builtin' },
  { name: 'review', description: 'Review changes [main]', source: 'builtin' },
  { name: 'commit', description: 'Commit changes [message]', source: 'builtin' },
  { name: 'fork', description: 'Fork current session into a new copy', source: 'builtin' },
  { name: 'new', description: 'Start a new session', source: 'builtin' },
  { name: 'settings', description: 'Open settings', source: 'builtin' },
  { name: 'tui', description: 'Open this project and session in mora TUI', source: 'builtin' },
];

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function splitToolVerb(title: string, metaToolName?: string): { verb: string; arg: string } {
  if (metaToolName) {
    const clean = title.startsWith(metaToolName) ? title.slice(metaToolName.length).trim() : title;
    return { verb: metaToolName, arg: clean || title };
  }
  const idx = title.indexOf(' ');
  if (idx > 0) return { verb: title.slice(0, idx), arg: title.slice(idx + 1).trim() };
  return { verb: title, arg: '' };
}

function fmtElapsed(startedAt: number): string {
  return `${Math.max(0.1, (Date.now() - startedAt) / 1000).toFixed(1)}s`;
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    (localStorage.getItem('mora.theme') === 'light' ? 'light' : 'dark'),
  );
  const [accent, setAccent] = useState<'blue' | 'violet'>(() =>
    (localStorage.getItem('mora.accent') === 'violet' ? 'violet' : 'blue'),
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [overviewOpen, setOverviewOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelWidth, setPanelWidth] = useState(340);
  const [panelTab, setPanelTab] = useState('changes');
  const [dynamicTabs, setDynamicTabs] = useState<DynamicTab[]>([]);

  const [acpStatus, setAcpStatus] = useState<AcpStatus>({
    connected: false,
    binary: 'mora',
    version: null,
    error: null,
  });

  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [sessionsByProject, setSessionsByProject] = useState<Record<string, SessionSummary[]>>({});
  const [sessionMeta, setSessionMeta] = useState<Record<string, SessionMeta>>({});
  const [activeProjectPath, setActiveProjectPath] = useState<string>('');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState('');
  const [running, setRunning] = useState(false);

  const [blocks, setBlocks] = useState<TranscriptBlock[]>([]);
  const [plan, setPlan] = useState<PlanItem[]>([]);
  const [git, setGit] = useState<GitChanges>({ branch: '', total_add: 0, total_del: 0, files: [] });
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactMeta[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [subagents, setSubagents] = useState<SubagentEntry[]>([]);
  const [bgTasks, setBgTasks] = useState<BgTaskEntry[]>([]);
  const [reviewResult, setReviewResult] = useState<ReviewResult | null>(null);
  const [reviewRunning, setReviewRunning] = useState(false);
  const [terminalHistory, setTerminalHistory] = useState<TerminalOutput[]>([]);
  const [terminalRunning, setTerminalRunning] = useState(false);
  const [requestedFile, setRequestedFile] = useState<string | null>(null);

  const [modelValue, setModelValue] = useState('opencode-go/glm-5.3');
  const [providers, setProviders] = useState<ProviderCatalogEntry[]>([]);
  const [mode, setMode] = useState('smart');
  const [effort, setEffort] = useState('default');
  const [contextUsage, setContextUsage] = useState<ContextUsage>({
    used: 0,
    size: 200000,
    cost: 0,
    cacheRead: 0,
    inputTokens: 0,
    outputTokens: 0,
    routing: 'project',
  });

  const [visibleSections, setVisibleSections] = useState<OverviewSectionState>({
    workspace: true,
    subagents: true,
    background: true,
    artifacts: true,
  });

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState('appearance');
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [memories, setMemories] = useState<MemoryNote[]>([]);
  const [resources, setResources] = useState<WorkspaceResources>({
    project_root: '',
    trust_state: 'unknown',
    mcp_servers: [],
    skills: [],
  });
  const [toast, setToast] = useState<string | null>(null);
  const [acpCommands, setAcpCommands] = useState<SlashCommand[]>([]);

  const toastTimer = useRef<number | null>(null);
  const lastFocusSyncRef = useRef<number>(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeSessionRef = useRef<string | null>(null);
  activeSessionRef.current = activeSessionId;
  const activeProjectPathRef = useRef(activeProjectPath);
  activeProjectPathRef.current = activeProjectPath;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const scrollBottom = useCallback(() => {
    window.requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    });
  }, []);

  const refreshGitAndFiles = useCallback(async (cwd: string) => {
    if (!cwd) return;
    try {
      const [g, f] = await Promise.all([api.gitChanges(cwd), api.listProjectFiles(cwd)]);
      setGit(g);
      setFiles(f);
    } catch {
      // ignore if folder disappeared
    }
  }, []);

  const refreshMemories = useCallback(async (cwd: string) => {
    const list = await api.listMemories(cwd || undefined);
    setMemories(list);
  }, []);

  const refreshResources = useCallback(async (cwd: string) => {
    if (!cwd) return;
    const res = await api.listWorkspaceResources(cwd);
    setResources(res);
  }, []);

  useEffect(() => {
    localStorage.setItem('mora.theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('mora.accent', accent);
  }, [accent]);

  const refreshSessionsFor = useCallback(async (cwd: string) => {
    if (!cwd || !isTauri) return;
    try {
      const res = await api.acpListSessions(cwd);
      setSessionsByProject((prev) => ({ ...prev, [cwd]: res.sessions ?? [] }));
    } catch {
      // server may still be starting
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    if (!isTauri) return;
    try {
      const res = await api.acpModels();
      if (Array.isArray(res.providers)) {
        setProviders(res.providers.map((p) => ({ ...p, loaded: false, loading: false })));
      }
    } catch {
      // ignore before server ready
    }
  }, []);

  const fetchProviderModels = useCallback(async (providerId: string) => {
    if (!isTauri) return;
    setProviders((prev) =>
      prev.map((p) => (p.id === providerId ? { ...p, loading: true, error: undefined } : p)),
    );
    try {
      const res = await api.acpModels(providerId);
      setProviders((prev) =>
        prev.map((p) =>
          p.id === providerId
            ? {
                ...p,
                loading: false,
                loaded: true,
                models: res.models ?? p.models,
                error: res.error,
              }
            : p,
        ),
      );
    } catch (e) {
      setProviders((prev) =>
        prev.map((p) => (p.id === providerId ? { ...p, loading: false, error: String(e) } : p)),
      );
    }
  }, []);

  const applyConfigOptions = useCallback((raw?: unknown[]) => {
    if (!Array.isArray(raw)) return;
    for (const item of raw as ConfigOption[]) {
      if (item.id === 'model' && item.currentValue) {
        setModelValue(item.currentValue);
      }
      if (item.id === 'mode' && item.currentValue) {
        setMode(item.currentValue);
      }
      if (item.id === 'effort' && item.currentValue) {
        setEffort(item.currentValue);
      }
    }
  }, []);

  const applyLaunchTargetRef = useRef<((target: LaunchTarget) => Promise<void>) | null>(null);

  const reloadAcpConfig = useCallback(async () => {
    if (!isTauri) return;
    try {
      await api.acpReloadConfig();
    } catch {
      // ignore if ACP process is not running yet
    }
  }, []);

  // Initial load
  useEffect(() => {
    void (async () => {
      const [st, projs, cfg, arts, smeta, initialTarget] = await Promise.all([
        api.acpStatus(),
        api.listProjects(),
        api.readMoraConfig(),
        api.listArtifacts(),
        api.getSessionMeta(),
        api.takeLaunchTarget(),
      ]);
      setAcpStatus(st);
      setProjects(projs);
      setConfig(cfg);
      setArtifacts(arts);
      setSessionMeta(smeta);
      if (st.connected) void refreshProviders();
      if (initialTarget && (initialTarget.cwd || initialTarget.session_id) && applyLaunchTargetRef.current) {
        await applyLaunchTargetRef.current(initialTarget);
      } else if (projs.length > 0) {
        const first = projs[0].path;
        setActiveProjectPath(first);
        void refreshGitAndFiles(first);
        void refreshMemories(first);
        void refreshResources(first);
      }
      for (const p of projs) {
        void refreshSessionsFor(p.path);
      }
    })();
  }, [refreshGitAndFiles, refreshMemories, refreshProviders, refreshResources, refreshSessionsFor]);

  // Refresh sessions and artifacts when switching back to Desktop from TUI
  useEffect(() => {
    if (!isTauri) return;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusSyncRef.current < 2000) return;
      lastFocusSyncRef.current = now;
      if (activeProjectPath) void refreshSessionsFor(activeProjectPath);
      void api.listArtifacts().then(setArtifacts).catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [activeProjectPath, refreshSessionsFor]);

  // ACP Event Listeners
  useEffect(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    const add = async <T,>(event: string, handler: (payload: T) => void) => {
      const unlisten = await api.on<T>(event, (payload) => {
        if (!cancelled) handler(payload);
      });
      if (cancelled) {
        unlisten();
      } else {
        unlisteners.push(unlisten);
      }
    };

    const setup = async () => {
      await Promise.all([
        add<AcpStatus>('acp:connected', (st) => {
          setAcpStatus(st);
          void refreshProviders();
          const allProjects = projectsRef.current;
          if (allProjects.length > 0) {
            for (const p of allProjects) {
              void refreshSessionsFor(p.path);
            }
          } else if (activeProjectPathRef.current) {
            void refreshSessionsFor(activeProjectPathRef.current);
          }
        }),

        add('acp:disconnected', () => {
          setAcpStatus((prev) => ({ ...prev, connected: false, error: 'mora acp disconnected' }));
          setRunning(false);
        }),

        add<string>('acp:stderr', (line) => {
          if (line.includes('error')) showToast(line.slice(0, 120));
        }),

        add<{ sessionId: string; update: Record<string, unknown> }>(
          'acp:update',
          ({ sessionId, update }) => {
            if (activeSessionRef.current && sessionId !== activeSessionRef.current) return;
            const kind = String(update.sessionUpdate ?? '');

            if (kind === 'agent_message_chunk') {
              const content = update.content as { text?: string } | undefined;
              const delta = content?.text ?? '';
              if (!delta) return;
              setBlocks((prev) => {
                const last = prev[prev.length - 1];
                if (last && last.type === 'assistant') {
                  return [...prev.slice(0, -1), { ...last, text: last.text + delta }];
                }
                return [...prev, { id: makeId('asst'), type: 'assistant', text: delta }];
              });
              scrollBottom();
            } else if (kind === 'agent_thought_chunk') {
              const content = update.content as { text?: string } | undefined;
              const delta = content?.text ?? '';
              if (!delta) return;
              setBlocks((prev) => {
                const last = prev[prev.length - 1];
                if (last && last.type === 'assistant') {
                  return [...prev.slice(0, -1), { ...last, thinking: (last.thinking ?? '') + delta }];
                }
                return [...prev, { id: makeId('asst'), type: 'assistant', text: '', thinking: delta }];
              });
            } else if (kind === 'user_message_chunk') {
              const content = update.content as { text?: string } | undefined;
              const text = content?.text ?? '';
              if (!text) return;
              setBlocks((prev) => [...prev, { id: makeId('usr'), type: 'user', text }]);
            } else if (kind === 'tool_call') {
              const tid = String(update.toolCallId ?? makeId('tc'));
              const title = String(update.title ?? 'tool');
              const meta = (update._meta as { toolName?: string } | undefined) ?? undefined;
              const { verb, arg } = splitToolVerb(title, meta?.toolName);
              const item: ToolCallItem = {
                id: tid,
                title,
                verb,
                arg,
                kind: String(update.kind ?? 'other'),
                status: 'in_progress',
                startedAt: Date.now(),
              };
              setBlocks((prev) => {
                const last = prev[prev.length - 1];
                if (last && last.type === 'tool_group') {
                  return [...prev.slice(0, -1), { ...last, running: true, calls: [...last.calls, item] }];
                }
                return [...prev, { id: makeId('tg'), type: 'tool_group', calls: [item], running: true }];
              });
              scrollBottom();
            } else if (kind === 'tool_call_update') {
              const tid = String(update.toolCallId ?? '');
              const statusRaw = String(update.status ?? '');
              const contentList = update.content as Array<Record<string, unknown>> | undefined;
              setBlocks((prev) =>
                prev.map((b) => {
                  if (b.type !== 'tool_group') return b;
                  let changed = false;
                  const calls = b.calls.map((c) => {
                    if (c.id !== tid) return c;
                    changed = true;
                    const next = { ...c };
                    if (statusRaw === 'completed' || statusRaw === 'failed') {
                      next.status = statusRaw;
                      next.durationMs = Math.max(0, Date.now() - c.startedAt);
                    }
                    if (Array.isArray(contentList)) {
                      for (const item of contentList) {
                        if (item.type === 'diff') {
                          const oldText = String(item.oldText ?? '');
                          const newText = String(item.newText ?? '');
                          next.diff = { path: String(item.path ?? c.arg), oldText, newText };
                          next.add = newText ? newText.split('\n').length : 0;
                          next.del = oldText ? oldText.split('\n').length : 0;
                        } else if (item.type === 'content') {
                          const inner = item.content as { text?: string } | undefined;
                          if (inner?.text) next.output = inner.text;
                        }
                      }
                    }
                    return next;
                  });
                  if (!changed) return b;
                  const stillRunning = calls.some((c) => c.status === 'pending' || c.status === 'in_progress');
                  return { ...b, calls, running: stillRunning };
                }),
              );
            } else if (kind === 'mora_subagent_text') {
              const sid = String(update.subagentId ?? '');
              const agent = String(update.agent ?? 'subagent');
              const delta = String(update.text ?? '');
              if (!sid) return;
              setSubagents((prev) => {
                const idx = prev.findIndex((s) => s.id === sid);
                if (idx === -1) {
                  return [
                    ...prev,
                    { id: sid, agent, status: 'running', startedAt: Date.now(), duration: '0.1s', text: delta, calls: [] },
                  ];
                }
                const cur = prev[idx];
                const next = { ...cur, text: cur.text + delta, duration: fmtElapsed(cur.startedAt) };
                return [...prev.slice(0, idx), next, ...prev.slice(idx + 1)];
              });
            } else if (kind === 'mora_subagent_tool') {
              const sid = String(update.subagentId ?? '');
              const agent = String(update.agent ?? 'subagent');
              const cid = String(update.toolCallId ?? '');
              const name = String(update.name ?? 'tool');
              const title = String(update.title ?? name);
              const status = String(update.status ?? 'in_progress');
              const output = update.output ? String(update.output) : undefined;
              if (!sid) return;
              setSubagents((prev) => {
                const idx = prev.findIndex((s) => s.id === sid);
                const callObj = { id: cid, name, title, status, output };
                if (idx === -1) {
                  return [
                    ...prev,
                    { id: sid, agent, status: 'running', startedAt: Date.now(), duration: '0.1s', text: '', calls: [callObj] },
                  ];
                }
                const cur = prev[idx];
                const cIdx = cur.calls.findIndex((c) => c.id === cid);
                const calls =
                  cIdx === -1
                    ? [...cur.calls, callObj]
                    : [...cur.calls.slice(0, cIdx), { ...cur.calls[cIdx], ...callObj }, ...cur.calls.slice(cIdx + 1)];
                const next = { ...cur, calls, duration: fmtElapsed(cur.startedAt) };
                return [...prev.slice(0, idx), next, ...prev.slice(idx + 1)];
              });
            } else if (kind === 'mora_subagent_done') {
              const tid = String(update.toolCallId ?? '');
              const summary = String(update.summary ?? '');
              const isErr = !!update.isError;
              setSubagents((prev) => {
                const hasMatch = prev.some((s) => s.id === tid || (tid && tid.includes(s.id)));
                return prev.map((s) => {
                  const matched = hasMatch ? (s.id === tid || (tid && tid.includes(s.id))) : s.status === 'running';
                  return matched
                    ? {
                        ...s,
                        status: isErr ? 'failed' : 'done',
                        duration: fmtElapsed(s.startedAt),
                        text: s.text || summary,
                      }
                    : s;
                });
              });
            } else if (kind === 'mora_artifact_published') {
              const art = update.artifact as ArtifactMeta | undefined;
              if (art && art.id) {
                setBlocks((prev) => [...prev, { id: makeId('art'), type: 'artifact', artifact: art }]);
                void api.listArtifacts().then(setArtifacts);
                showToast(`Published artifact: ${art.title}`);
                scrollBottom();
              }
            } else if (kind === 'plan') {
              setPlan((update.entries as PlanItem[]) ?? []);
            } else if (kind === 'usage_update') {
              const meta = (update._meta as Record<string, unknown> | undefined) ?? {};
              setContextUsage((prev) => ({
                ...prev,
                used: Number(update.used ?? prev.used),
                size: Number(update.size ?? prev.size),
                cost: meta.costUsd !== undefined ? Number(meta.costUsd) : prev.cost,
                cacheRead: meta.cacheRead !== undefined ? Number(meta.cacheRead) : prev.cacheRead,
                inputTokens: meta.inputTokens !== undefined ? Number(meta.inputTokens) : prev.inputTokens,
                outputTokens: meta.outputTokens !== undefined ? Number(meta.outputTokens) : prev.outputTokens,
              }));
            } else if (kind === 'current_mode_update') {
              if (update.currentModeId) setMode(String(update.currentModeId));
            } else if (kind === 'available_commands_update') {
              const rawCmds = Array.isArray(update.availableCommands) ? update.availableCommands : [];
              const parsed: SlashCommand[] = [];
              for (const c of rawCmds) {
                const obj = c as { name?: unknown; description?: unknown };
                const name = String(obj.name ?? '').trim();
                if (!name) continue;
                parsed.push({
                  name,
                  description: String(obj.description ?? ''),
                  source: 'acp',
                });
              }
              setAcpCommands(parsed);
            }
          },
        ),

        add<LaunchTarget>('mora:open-target', (target) => {
          if (applyLaunchTargetRef.current) {
            void applyLaunchTargetRef.current(target);
          }
        }),

        add<{ id: unknown; method: string; params: Record<string, unknown> }>(
          'acp:request',
          ({ id, method, params }) => {
            if (method === 'session/request_permission') {
              const tc = (params.toolCall as Record<string, unknown>) ?? {};
              const req: ApprovalRequest = {
                rpcId: id,
                sessionId: String(params.sessionId ?? ''),
                toolCallId: String(tc.toolCallId ?? ''),
                title: String(tc.title ?? 'Tool call requires approval'),
                kind: String(tc.kind ?? 'other'),
                rawInput: tc.rawInput,
                options: (params.options as ApprovalRequest['options']) ?? [],
              };
              setBlocks((prev) => [...prev, { id: makeId('apr'), type: 'approval', req }]);
              scrollBottom();
            } else if (method === '_mora/ask_user') {
              const req: AskUserRequest = {
                rpcId: id,
                sessionId: String(params.sessionId ?? ''),
                question: String(params.question ?? ''),
                kind: String(params.kind ?? 'single'),
                header: String(params.header ?? ''),
                allowOther: !!params.allowOther,
                options: (params.options as AskUserRequest['options']) ?? [],
              };
              setBlocks((prev) => [...prev, { id: makeId('ask'), type: 'question', req }]);
              scrollBottom();
            }
          },
        ),
      ]);
    };

    void setup();
    return () => {
      cancelled = true;
      for (const u of unlisteners) u();
      unlisteners.length = 0;
    };
  }, [refreshProviders, refreshSessionsFor, scrollBottom, showToast]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (libraryOpen) setLibraryOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (running && activeSessionId) void api.acpCancel(activeSessionId);
      }
      if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      }
      if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setPanelOpen((v) => !v);
      }
      if (e.ctrlKey && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [libraryOpen, settingsOpen, running, activeSessionId]);

  const handleNewSessionIn = useCallback(
    async (cwd: string) => {
      if (!cwd) {
        showToast('Add a project folder first');
        return;
      }
      setActiveProjectPath(cwd);
      setBlocks([]);
      setPlan([]);
      setSubagents([]);
      setActiveSessionId(null);
      setSessionTitle('new-session');
      if (!isTauri) return;
      try {
        const res = await api.acpNewSession(cwd);
        setActiveSessionId(res.sessionId);
        applyConfigOptions(res.configOptions);
        if (res.modes?.currentModeId) setMode(res.modes.currentModeId);
        await Promise.all([
          refreshSessionsFor(cwd),
          refreshGitAndFiles(cwd),
          refreshMemories(cwd),
          refreshResources(cwd),
        ]);
        showToast('Started new session');
      } catch (e) {
        showToast(String(e));
      }
    },
    [applyConfigOptions, refreshGitAndFiles, refreshMemories, refreshResources, refreshSessionsFor, showToast],
  );

  const handleNewSession = useCallback(
    () => handleNewSessionIn(activeProjectPath),
    [activeProjectPath, handleNewSessionIn],
  );

  const handleRemoveProject = useCallback(
    async (cwd: string) => {
      if (!isTauri) return;
      try {
        const next = await api.removeProject(cwd);
        setProjects(next);
        if (activeProjectPath === cwd) {
          const fallback = next[0]?.path ?? '';
          setActiveProjectPath(fallback);
          setActiveSessionId(null);
          setBlocks([]);
          setPlan([]);
          setSubagents([]);
          if (fallback) {
            void refreshGitAndFiles(fallback);
            void refreshMemories(fallback);
            void refreshResources(fallback);
            void refreshSessionsFor(fallback);
          }
        }
        showToast('Removed project from sidebar');
      } catch (e) {
        showToast(String(e));
      }
    },
    [activeProjectPath, refreshGitAndFiles, refreshMemories, refreshResources, refreshSessionsFor, showToast],
  );

  const handleRenameSession = useCallback(
    async (sid: string, title: string) => {
      try {
        const next = await api.setSessionMeta(sid, { title });
        setSessionMeta(next);
        if (sid === activeSessionId) setSessionTitle(title || sid.slice(0, 8));
      } catch (e) {
        showToast(String(e));
      }
    },
    [activeSessionId, showToast],
  );

  const handleTogglePinSession = useCallback(
    async (sid: string) => {
      const nextPinned = !sessionMeta[sid]?.pinned;
      try {
        const next = await api.setSessionMeta(sid, { pinned: nextPinned });
        setSessionMeta(next);
        showToast(nextPinned ? 'Pinned session' : 'Unpinned session');
      } catch (e) {
        showToast(String(e));
      }
    },
    [sessionMeta, showToast],
  );

  const handleToggleArchiveSession = useCallback(
    async (sid: string) => {
      const nextArchived = !sessionMeta[sid]?.archived;
      try {
        const next = await api.setSessionMeta(sid, { archived: nextArchived });
        setSessionMeta(next);
        showToast(nextArchived ? 'Archived session' : 'Unarchived session');
      } catch (e) {
        showToast(String(e));
      }
    },
    [sessionMeta, showToast],
  );

  const handleDeleteSession = useCallback(
    async (cwd: string, sid: string) => {
      try {
        await api.acpCloseSession(sid);
        await api.deleteSessionFile(sid);
        const nextMeta = await api.getSessionMeta();
        setSessionMeta(nextMeta);
        if (sid === activeSessionId) {
          setActiveSessionId(null);
          setSessionTitle('');
          setBlocks([]);
          setPlan([]);
          setSubagents([]);
        }
        await refreshSessionsFor(cwd);
        showToast('Deleted session');
      } catch (e) {
        showToast(String(e));
      }
    },
    [activeSessionId, refreshSessionsFor, showToast],
  );

  const handleSelectSession = useCallback(
    async (cwd: string, sid: string) => {
      setActiveProjectPath(cwd);
      setActiveSessionId(sid);
      setBlocks([]);
      setPlan([]);
      setSubagents([]);
      const summary = (sessionsByProject[cwd] ?? []).find((s) => s.sessionId === sid);
      setSessionTitle(summary?.title || sid.slice(0, 8));
      void refreshGitAndFiles(cwd);
      void refreshMemories(cwd);
      void refreshResources(cwd);
      if (!isTauri) return;
      try {
        const res = await api.acpLoadSession(sid, cwd);
        applyConfigOptions(res.configOptions);
        if (res.modes?.currentModeId) setMode(res.modes.currentModeId);
      } catch (e) {
        showToast(String(e));
      }
    },
    [applyConfigOptions, refreshGitAndFiles, refreshMemories, refreshResources, sessionsByProject, showToast],
  );

  const applyLaunchTarget = useCallback(
    async (target: LaunchTarget) => {
      const targetCwd = target.cwd?.trim() || activeProjectPath;
      if (targetCwd && isTauri) {
        try {
          const nextProjects = await api.addProject(targetCwd);
          setProjects(nextProjects);
        } catch (e) {
          showToast(String(e));
        }
      }
      if (!targetCwd) return;
      setActiveProjectPath(targetCwd);
      if (target.session_id?.trim()) {
        await handleSelectSession(targetCwd, target.session_id.trim());
        void refreshSessionsFor(targetCwd);
      } else {
        await Promise.all([
          refreshGitAndFiles(targetCwd),
          refreshMemories(targetCwd),
          refreshResources(targetCwd),
          refreshSessionsFor(targetCwd),
        ]);
      }
    },
    [activeProjectPath, handleSelectSession, refreshGitAndFiles, refreshMemories, refreshResources, refreshSessionsFor, showToast],
  );
  applyLaunchTargetRef.current = applyLaunchTarget;

  const handleOpenInTui = useCallback(async () => {
    if (!activeProjectPath) {
      showToast('Select a project first');
      return;
    }
    try {
      await api.openInTui(activeProjectPath, activeSessionId ?? undefined);
      showToast('Opened mora TUI');
    } catch (e) {
      showToast(String(e));
    }
  }, [activeProjectPath, activeSessionId, showToast]);

  const handleCompact = useCallback(
    async (focus?: string) => {
      if (!activeSessionId || !isTauri) {
        showToast('No active session to compact');
        return;
      }
      if (running) {
        showToast('Wait for the current turn to finish before compacting');
        return;
      }
      try {
        const res = await api.acpCompact(activeSessionId, focus);
        if (res.compacted) {
          const before = res.tokensBefore ?? 0;
          const after = res.tokensAfter ?? 0;
          const msg = `Compacted context: ${before.toLocaleString()} → ${after.toLocaleString()} tokens.`;
          setBlocks((prev) => [...prev, { id: makeId('cmp'), type: 'assistant', text: msg }]);
          showToast(msg);
          scrollBottom();
        } else {
          const reason = res.reason || 'Nothing to compact yet';
          setBlocks((prev) => [...prev, { id: makeId('cmp'), type: 'assistant', text: `Compact: ${reason}` }]);
          showToast(reason);
          scrollBottom();
        }
      } catch (e) {
        showToast(String(e));
      }
    },
    [activeSessionId, running, scrollBottom, showToast],
  );

  const handleForkSession = useCallback(async () => {
    if (!activeSessionId || !activeProjectPath || !isTauri) {
      showToast('No active session to fork');
      return;
    }
    try {
      const res = await api.acpForkSession(activeSessionId);
      const cwd = res.cwd || activeProjectPath;
      await refreshSessionsFor(cwd);
      await handleSelectSession(cwd, res.sessionId);
      showToast(`Forked session ${res.sessionId.slice(0, 8)}`);
    } catch (e) {
      showToast(String(e));
    }
  }, [activeProjectPath, activeSessionId, handleSelectSession, refreshSessionsFor, showToast]);

  const handleAddProject = useCallback(async () => {
    if (!isTauri) return;
    const picked = await openDialog({ directory: true, multiple: false });
    if (typeof picked !== 'string') return;
    try {
      const next = await api.addProject(picked);
      setProjects(next);
      setActiveProjectPath(picked);
      await Promise.all([
        refreshGitAndFiles(picked),
        refreshMemories(picked),
        refreshResources(picked),
        refreshSessionsFor(picked),
      ]);
    } catch (e) {
      showToast(String(e));
    }
  }, [refreshGitAndFiles, refreshMemories, refreshResources, refreshSessionsFor, showToast]);

  const handleCommit = useCallback(
    async (message: string) => {
      if (!activeProjectPath) return;
      try {
        const res = await api.gitCommit(activeProjectPath, message, true);
        await refreshGitAndFiles(activeProjectPath);
        showToast(`Committed: ${res}`);
      } catch (e) {
        showToast(String(e));
      }
    },
    [activeProjectPath, refreshGitAndFiles, showToast],
  );

  const handleRunReview = useCallback(
    async (target: 'uncommitted' | 'main') => {
      if (!activeProjectPath || reviewRunning) return;
      setReviewRunning(true);
      try {
        const res = await api.runMoraReview(activeProjectPath, target);
        setReviewResult(res);
        showToast(`Review verdict: ${res.verdict}`);
      } catch (e) {
        showToast(String(e));
      } finally {
        setReviewRunning(false);
      }
    },
    [activeProjectPath, reviewRunning, showToast],
  );

  const handleSend = useCallback(
    async (text: string, attachments: PromptAttachment[]) => {
      const trimmed = text.trim();
      if (trimmed.startsWith('/') && attachments.length === 0) {
        const spaceIdx = trimmed.indexOf(' ');
        const cmd = (spaceIdx >= 0 ? trimmed.slice(1, spaceIdx) : trimmed.slice(1)).toLowerCase();
        const arg = spaceIdx >= 0 ? trimmed.slice(spaceIdx + 1).trim() : '';
        if (cmd === 'compact') {
          await handleCompact(arg || undefined);
          return;
        }
        if (cmd === 'review') {
          setPanelTab('review');
          setPanelOpen(true);
          await handleRunReview(arg === 'main' ? 'main' : 'uncommitted');
          return;
        }
        if (cmd === 'commit') {
          if (arg) {
            await handleCommit(arg);
          } else {
            setPanelTab('changes');
            setPanelOpen(true);
          }
          return;
        }
        if (cmd === 'fork') {
          await handleForkSession();
          return;
        }
        if (cmd === 'new') {
          await handleNewSession();
          return;
        }
        if (cmd === 'settings') {
          setSettingsOpen(true);
          return;
        }
        if (cmd === 'tui') {
          await handleOpenInTui();
          return;
        }
      }

      const attMeta = attachments.map((a) => ({ name: a.name, kind: a.kind }));
      if (!isTauri) {
        setBlocks((prev) => [
          ...prev,
          { id: makeId('usr'), type: 'user', text, attachments: attMeta },
          { id: makeId('asst'), type: 'assistant', text: 'Running in browser preview — launch with `npm run tauri dev` to connect to `mora acp`.' },
        ]);
        scrollBottom();
        return;
      }

      let sid = activeSessionId;
      if (!sid) {
        if (!activeProjectPath) {
          showToast('Select or add a project first');
          return;
        }
        try {
          const res = await api.acpNewSession(activeProjectPath);
          sid = res.sessionId;
          setActiveSessionId(sid);
          setSessionTitle((text || attachments[0]?.name || 'session').slice(0, 32));
          applyConfigOptions(res.configOptions);
        } catch (e) {
          showToast(String(e));
          return;
        }
      }

      const promptBlocks: PromptBlock[] = [];
      if (text) promptBlocks.push({ type: 'text', text });
      for (const att of attachments) {
        if (att.kind === 'image' && att.data && att.mimeType) {
          promptBlocks.push({ type: 'image', data: att.data, mimeType: att.mimeType });
        } else if (att.kind === 'file' && att.uri) {
          promptBlocks.push({ type: 'resource_link', uri: att.uri, name: att.name });
        }
      }

      setBlocks((prev) => [...prev, { id: makeId('usr'), type: 'user', text, attachments: attMeta }]);
      setRunning(true);
      scrollBottom();

      try {
        await api.acpPrompt(sid, promptBlocks);
        await Promise.all([refreshGitAndFiles(activeProjectPath), refreshSessionsFor(activeProjectPath)]);
      } catch (e) {
        showToast(String(e));
        setBlocks((prev) => [...prev, { id: makeId('err'), type: 'assistant', text: `Error: ${String(e)}` }]);
      } finally {
        setRunning(false);
      }
    },
    [
      activeProjectPath,
      activeSessionId,
      applyConfigOptions,
      handleCommit,
      handleCompact,
      handleForkSession,
      handleNewSession,
      handleOpenInTui,
      handleRunReview,
      refreshGitAndFiles,
      refreshSessionsFor,
      scrollBottom,
      showToast,
    ],
  );

  const handleReplyApproval = useCallback(async (req: ApprovalRequest, optionId: string) => {
    setBlocks((prev) =>
      prev.map((b) =>
        b.type === 'approval' && b.req.rpcId === req.rpcId ? { ...b, resolved: optionId } : b,
      ),
    );
    await api.acpReply(req.rpcId, {
      outcome: { outcome: 'selected', optionId },
    });
  }, []);

  const handleReplyQuestion = useCallback(async (req: AskUserRequest, answer: string | string[] | null) => {
    const label = answer === null ? 'dismissed' : Array.isArray(answer) ? answer.join(', ') : answer;
    setBlocks((prev) =>
      prev.map((b) =>
        b.type === 'question' && b.req.rpcId === req.rpcId ? { ...b, resolved: label } : b,
      ),
    );
    await api.acpReply(
      req.rpcId,
      answer === null ? { outcome: 'dismissed' } : { outcome: 'answered', answer },
    );
  }, []);

  const handleSelectModel = useCallback(
    async (value: string) => {
      setModelValue(value);
      if (activeSessionId && isTauri) {
        try {
          const res = await api.acpSetConfigOption(activeSessionId, 'model', value);
          applyConfigOptions(res.configOptions);
        } catch (e) {
          showToast(String(e));
        }
      }
      showToast(`Model: ${value}`);
    },
    [activeSessionId, applyConfigOptions, showToast],
  );

  const handleSelectEffort = useCallback(
    async (eff: string) => {
      setEffort(eff);
      if (activeSessionId && isTauri) {
        try {
          const res = await api.acpSetConfigOption(activeSessionId, 'effort', eff);
          applyConfigOptions(res.configOptions);
        } catch (e) {
          showToast(String(e));
        }
      }
      showToast(`Effort: ${eff}`);
    },
    [activeSessionId, applyConfigOptions, showToast],
  );

  const handleSelectMode = useCallback(
    async (modeId: string) => {
      setMode(modeId);
      if (activeSessionId && isTauri) {
        try {
          await api.acpSetMode(activeSessionId, modeId);
        } catch (e) {
          showToast(String(e));
        }
      }
      showToast(`Mode: ${modeId}`);
    },
    [activeSessionId, showToast],
  );

  const openArtifactTab = useCallback((art: ArtifactMeta) => {
    setActiveArtifactId(art.id);
    setLibraryOpen(false);
    setPanelWidth((w) => (w < 560 ? 580 : w));
    setDynamicTabs((prev) =>
      prev.some((t) => t.id === 'tab-artifact')
        ? prev.map((t) => (t.id === 'tab-artifact' ? { ...t, refId: art.id } : t))
        : [...prev, { id: 'tab-artifact', type: 'artifact', label: 'Artifact', refId: art.id }],
    );
    setPanelTab('tab-artifact');
    setPanelOpen(true);
  }, []);

  const openDynamicTab = useCallback((tab: DynamicTab) => {
    setDynamicTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
    setPanelTab(tab.id);
    setPanelOpen(true);
  }, []);

  const openSubagentById = useCallback(
    (id: string) => {
      const sa = subagents.find((s) => s.id === id) ?? subagents[0];
      if (!sa) return;
      openDynamicTab({ id: `sa-${sa.id}`, type: 'subagent', label: sa.agent || sa.id, refId: sa.id });
    },
    [openDynamicTab, subagents],
  );

  const handleRunTerminal = useCallback(
    async (command: string) => {
      if (!activeProjectPath || terminalRunning) return;
      const taskId = makeId('bg');
      setTerminalRunning(true);
      setBgTasks((prev) => [{ id: taskId, command, status: 'running' }, ...prev.slice(0, 19)]);
      try {
        const out = await api.runTerminalCommand(activeProjectPath, command);
        setTerminalHistory((prev) => [...prev, out]);
        setBgTasks((prev) =>
          prev.map((t) =>
            t.id === taskId
              ? { ...t, status: out.exit_code === 0 ? 'done' : 'failed', exitCode: out.exit_code, durationMs: out.duration_ms }
              : t,
          ),
        );
        await refreshGitAndFiles(activeProjectPath);
      } catch (e) {
        setBgTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status: 'failed', exitCode: -1 } : t)));
        showToast(String(e));
      } finally {
        setTerminalRunning(false);
      }
    },
    [activeProjectPath, refreshGitAndFiles, showToast, terminalRunning],
  );

  const handleJumpToFile = useCallback((relPath: string) => {
    setRequestedFile(relPath);
    setPanelTab('files');
    setPanelOpen(true);
  }, []);

  const slashCommands: SlashCommand[] = [
    ...BUILTIN_SLASH_COMMANDS,
    ...acpCommands.filter((c) => !BUILTIN_SLASH_COMMANDS.some((b) => b.name === c.name)),
  ];

  const sessionArtifacts = artifacts.filter(
    (a) => !activeSessionId || !a.session_id || a.session_id === activeSessionId,
  );

  return (
    <div
      className="mora-app h-screen w-screen flex flex-col overflow-hidden"
      data-theme={theme}
      data-accent={accent}
    >
      <TitleBar
        sidebarOpen={sidebarOpen}
        overviewOpen={overviewOpen}
        panelOpen={panelOpen}
        sessionTitle={sessionTitle}
        acpStatus={acpStatus}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleOverview={() => setOverviewOpen((v) => !v)}
        onTogglePanel={() => setPanelOpen((v) => !v)}
        onOpenInTui={() => void handleOpenInTui()}
        onReconnect={async () => {
          try {
            const st = await api.acpRestart();
            setAcpStatus(st);
            void refreshProviders();
            showToast('Reconnected to mora acp');
          } catch (e) {
            showToast(String(e));
          }
        }}
      />

      <div className={`flex-1 flex min-h-0 overflow-hidden relative ${overviewOpen ? 'm-has-overview' : ''}`}>
        {sidebarOpen && (
          <Sidebar
            projects={projects}
            sessionsByProject={sessionsByProject}
            sessionMeta={sessionMeta}
            activeProjectPath={activeProjectPath}
            activeSessionId={activeSessionId}
            runningSessionId={running ? activeSessionId : null}
            artifactCount={artifacts.length}
            onNewSession={() => void handleNewSession()}
            onNewSessionInProject={(cwd) => void handleNewSessionIn(cwd)}
            onAddProject={() => void handleAddProject()}
            onRemoveProject={(cwd) => void handleRemoveProject(cwd)}
            onSelectSession={(cwd, sid) => void handleSelectSession(cwd, sid)}
            onSelectProject={(cwd) => {
              setActiveProjectPath(cwd);
              void refreshGitAndFiles(cwd);
              void refreshMemories(cwd);
              void refreshResources(cwd);
              void refreshSessionsFor(cwd);
            }}
            onRenameSession={(sid, title) => void handleRenameSession(sid, title)}
            onTogglePinSession={(sid) => void handleTogglePinSession(sid)}
            onToggleArchiveSession={(sid) => void handleToggleArchiveSession(sid)}
            onDeleteSession={(cwd, sid) => void handleDeleteSession(cwd, sid)}
            onOpenLibrary={() => setLibraryOpen(true)}
            onOpenSettings={() => {
              setSettingsPage('appearance');
              setSettingsOpen(true);
            }}
            onToast={showToast}
          />
        )}

        <main className="flex-1 min-w-0 flex flex-col relative overflow-hidden" style={{ background: 'var(--m-bg)' }}>
          <div ref={scrollRef} className="flex-1 overflow-y-auto m-scroll px-5 pt-6 pb-40 select-text m-overview-pad">
            <Transcript
              blocks={blocks}
              plan={plan}
              running={running}
              onReplyApproval={(req, opt) => void handleReplyApproval(req, opt)}
              onReplyQuestion={(req, ans) => void handleReplyQuestion(req, ans)}
              onOpenArtifact={openArtifactTab}
              onOpenSubagentByToolId={(tid) => openSubagentById(tid)}
            />
          </div>

          {overviewOpen && (
            <OverviewCard
              git={git}
              fileCount={files.length}
              reviewCount={reviewResult?.findings.length ?? 0}
              planDone={plan.filter((p) => p.status === 'completed').length}
              planTotal={plan.length}
              subagents={subagents}
              bgTasks={bgTasks}
              sessionArtifacts={sessionArtifacts}
              visibleSections={visibleSections}
              onToggleVisibleSection={(k) =>
                setVisibleSections((prev) => ({ ...prev, [k]: !prev[k] }))
              }
              onOpenChanges={() => {
                setPanelTab('changes');
                setPanelOpen(true);
              }}
              onOpenReview={() => {
                setPanelTab('review');
                setPanelOpen(true);
              }}
              onOpenFiles={() => {
                setPanelTab('files');
                setPanelOpen(true);
              }}
              onOpenTerminal={() =>
                openDynamicTab({ id: 'tab-term', type: 'terminal', label: 'Terminal' })
              }
              onJumpTodo={() =>
                document.getElementById('mora-task-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }
              onOpenMcp={() => {
                setSettingsPage('mcp');
                setSettingsOpen(true);
              }}
              onOpenSubagent={openSubagentById}
              onOpenArtifact={openArtifactTab}
            />
          )}

          <Composer
            modelValue={modelValue}
            providers={providers}
            slashCommands={slashCommands}
            mode={mode}
            effort={effort}
            running={running}
            context={contextUsage}
            onSend={(t, atts) => void handleSend(t, atts)}
            onCancel={() => activeSessionId && void api.acpCancel(activeSessionId)}
            onSelectModel={(v) => void handleSelectModel(v)}
            onFetchProviderModels={(pid) => void fetchProviderModels(pid)}
            onSelectMode={(m) => void handleSelectMode(m)}
            onSelectEffort={(eff) => void handleSelectEffort(eff)}
            onCompact={() => void handleCompact()}
            onToast={showToast}
          />
        </main>

        {panelOpen && (
          <RightPanel
            width={panelWidth}
            activeTab={panelTab}
            dynamicTabs={dynamicTabs}
            git={git}
            files={files}
            projectPath={activeProjectPath}
            artifacts={artifacts}
            activeArtifactId={activeArtifactId}
            subagents={subagents}
            reviewResult={reviewResult}
            reviewRunning={reviewRunning}
            terminalHistory={terminalHistory}
            terminalRunning={terminalRunning}
            requestedFile={requestedFile}
            onClearRequestedFile={() => setRequestedFile(null)}
            onResize={setPanelWidth}
            onSelectTab={setPanelTab}
            onCloseDynamicTab={(tid) => {
              setDynamicTabs((prev) => prev.filter((t) => t.id !== tid));
              if (panelTab === tid) setPanelTab('changes');
            }}
            onRefreshGit={() => void refreshGitAndFiles(activeProjectPath)}
            onCommit={handleCommit}
            onRunReview={(t) => void handleRunReview(t)}
            onJumpToFile={handleJumpToFile}
            onRunTerminal={(cmd) => void handleRunTerminal(cmd)}
            onClearTerminal={() => setTerminalHistory([])}
            onSelectArtifact={openArtifactTab}
            onToast={showToast}
          />
        )}

        <SettingsView
          open={settingsOpen}
          initialPage={settingsPage}
          theme={theme}
          accent={accent}
          config={config}
          providers={providers}
          memories={memories}
          resources={resources}
          activeProjectPath={activeProjectPath}
          onClose={() => setSettingsOpen(false)}
          onSetTheme={setTheme}
          onSetAccent={setAccent}
          onUpdateConfig={async (keyPath, value) => {
            try {
              const updated = await api.updateMoraSetting(keyPath, value);
              setConfig(updated);
              await reloadAcpConfig();
              if (
                keyPath.length === 1 &&
                keyPath[0] === 'default_model' &&
                typeof value === 'string' &&
                value
              ) {
                setModelValue(value);
                if (activeSessionId && isTauri) {
                  try {
                    const res = await api.acpSetConfigOption(activeSessionId, 'model', value);
                    applyConfigOptions(res.configOptions);
                  } catch {
                    // ignore if ACP session is disconnected
                  }
                }
              }
              showToast(`Saved ${keyPath.join('.')}`);
            } catch (e) {
              showToast(String(e));
            }
          }}
          onFetchProviderModels={(pid) => void fetchProviderModels(pid)}
          onSetProviderKey={async (providerId, apiKey) => {
            try {
              await api.setProviderKey(providerId, apiKey);
              await reloadAcpConfig();
              await refreshProviders();
              showToast(`Saved key for ${providerId}`);
            } catch (e) {
              showToast(String(e));
            }
          }}
          onRemoveProviderKey={async (providerId) => {
            try {
              await api.removeProviderKey(providerId);
              await reloadAcpConfig();
              await refreshProviders();
              showToast(`Removed key for ${providerId}`);
            } catch (e) {
              showToast(String(e));
            }
          }}
          onSetProjectTrust={async (trusted) => {
            if (!activeProjectPath) return;
            try {
              await api.setProjectTrust(activeProjectPath, trusted);
              await reloadAcpConfig();
              await refreshResources(activeProjectPath);
              showToast(trusted ? 'Project marked trusted' : 'Project marked untrusted');
            } catch (e) {
              showToast(String(e));
            }
          }}
          onAddMemory={async (scope, content) => {
            try {
              await api.addMemory(activeProjectPath || undefined, scope, content);
              await refreshMemories(activeProjectPath);
              showToast(`Saved note to ${scope}`);
            } catch (e) {
              showToast(String(e));
            }
          }}
          onDeleteMemory={async (scope, id) => {
            try {
              await api.deleteMemory(activeProjectPath || undefined, scope, id);
              await refreshMemories(activeProjectPath);
            } catch (e) {
              showToast(String(e));
            }
          }}
        />
      </div>

      <LibraryModal
        open={libraryOpen}
        artifacts={artifacts}
        onClose={() => setLibraryOpen(false)}
        onOpenArtifact={openArtifactTab}
      />

      {toast && (
        <div
          className="fixed bottom-4 right-4 z-[60] px-3.5 py-2 rounded-xl text-[12.5px] m-pop-shadow"
          style={{ background: 'var(--m-raised)', border: '1px solid var(--m-line-strong)', color: 'var(--m-fg)' }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
