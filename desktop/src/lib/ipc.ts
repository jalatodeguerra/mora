import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AcpStatus,
  ArtifactMeta,
  CatalogModel,
  CompactResult,
  FileEntry,
  GitChanges,
  LaunchTarget,
  MemoryNote,
  ProjectEntry,
  PromptBlock,
  ProviderCatalogEntry,
  ReviewResult,
  SessionMeta,
  TerminalOutput,
  WorkspaceResources,
} from '../types';

export const isTauri =
  typeof window !== 'undefined' &&
  '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>);

export const api = {
  async acpStatus(): Promise<AcpStatus> {
    if (!isTauri) return { connected: false, binary: 'mora (browser preview)', version: null, error: null };
    return invoke<AcpStatus>('acp_status');
  },
  async acpRestart(): Promise<AcpStatus> {
    return invoke<AcpStatus>('acp_restart');
  },
  async acpReloadConfig(): Promise<{ ok?: boolean; warnings?: string[] }> {
    if (!isTauri) return { ok: true, warnings: [] };
    return invoke('acp_reload_config');
  },
  async acpCompact(sessionId: string, focus?: string): Promise<CompactResult> {
    return invoke<CompactResult>('acp_compact', {
      sessionId,
      focus: focus ?? null,
    });
  },
  async acpForkSession(sessionId: string): Promise<{ sessionId: string; cwd: string }> {
    return invoke<{ sessionId: string; cwd: string }>('acp_fork_session', { sessionId });
  },
  async takeLaunchTarget(): Promise<LaunchTarget | null> {
    if (!isTauri) return null;
    return invoke<LaunchTarget | null>('take_launch_target');
  },
  async openInTui(cwd: string, sessionId?: string): Promise<void> {
    if (!isTauri) return;
    return invoke('open_in_tui', { cwd, sessionId: sessionId ?? null });
  },
  async acpListSessions(cwd?: string): Promise<{ sessions: Array<{ sessionId: string; cwd: string; title: string; updatedAt?: string }> }> {
    if (!isTauri) return { sessions: [] };
    return invoke('acp_list_sessions', { cwd: cwd ?? null });
  },
  async acpNewSession(cwd: string): Promise<{ sessionId: string; modes?: { currentModeId?: string }; configOptions?: unknown[] }> {
    return invoke('acp_new_session', { cwd });
  },
  async acpLoadSession(sessionId: string, cwd: string): Promise<{ modes?: { currentModeId?: string }; configOptions?: unknown[] }> {
    return invoke('acp_load_session', { sessionId, cwd });
  },
  async acpPrompt(sessionId: string, blocks: PromptBlock[]): Promise<{ stopReason?: string }> {
    return invoke('acp_prompt', { sessionId, blocks });
  },
  async acpCancel(sessionId: string): Promise<void> {
    return invoke('acp_cancel', { sessionId });
  },
  async acpSetMode(sessionId: string, modeId: string): Promise<unknown> {
    return invoke('acp_set_mode', { sessionId, modeId });
  },
  async acpSetConfigOption(sessionId: string, configId: string, value: string): Promise<{ configOptions?: unknown[] }> {
    return invoke('acp_set_config_option', { sessionId, configId, value });
  },
  async acpModels(provider?: string): Promise<{ providers?: ProviderCatalogEntry[]; provider?: string; models?: CatalogModel[]; error?: string }> {
    if (!isTauri) return { providers: [] };
    return invoke('acp_models', { provider: provider ?? null });
  },
  async acpCloseSession(sessionId: string): Promise<void> {
    if (!isTauri) return;
    return invoke('acp_close_session', { sessionId });
  },
  async acpReply(id: unknown, result: unknown): Promise<void> {
    return invoke('acp_reply', { id, result });
  },

  async listProjects(): Promise<ProjectEntry[]> {
    if (!isTauri) return [{ id: 'mora', name: 'mora', path: 'E:\\desarrollo\\mora' }];
    return invoke<ProjectEntry[]>('list_projects');
  },
  async addProject(path: string): Promise<ProjectEntry[]> {
    return invoke<ProjectEntry[]>('add_project', { path });
  },
  async removeProject(path: string): Promise<ProjectEntry[]> {
    return invoke<ProjectEntry[]>('remove_project', { path });
  },
  async getSessionMeta(): Promise<Record<string, SessionMeta>> {
    if (!isTauri) return {};
    return invoke<Record<string, SessionMeta>>('get_session_meta');
  },
  async setSessionMeta(
    sessionId: string,
    patch: { title?: string; archived?: boolean; pinned?: boolean },
  ): Promise<Record<string, SessionMeta>> {
    if (!isTauri) return {};
    return invoke<Record<string, SessionMeta>>('set_session_meta', {
      sessionId,
      title: patch.title ?? null,
      archived: patch.archived ?? null,
      pinned: patch.pinned ?? null,
    });
  },
  async deleteSessionFile(sessionId: string): Promise<boolean> {
    if (!isTauri) return false;
    return invoke<boolean>('delete_session_file', { sessionId });
  },
  async gitChanges(cwd: string): Promise<GitChanges> {
    if (!isTauri) return { branch: 'feat/desktop-app', total_add: 0, total_del: 0, files: [] };
    return invoke<GitChanges>('git_changes', { cwd });
  },
  async gitCommit(cwd: string, message: string, stageAll = true): Promise<string> {
    return invoke<string>('git_commit', { cwd, message, stageAll });
  },
  async runTerminalCommand(cwd: string, command: string): Promise<TerminalOutput> {
    return invoke<TerminalOutput>('run_terminal_command', { cwd, command });
  },
  async runMoraReview(cwd: string, target: 'uncommitted' | 'main'): Promise<ReviewResult> {
    return invoke<ReviewResult>('run_mora_review', { cwd, target });
  },
  async listProjectFiles(cwd: string): Promise<FileEntry[]> {
    if (!isTauri) return [];
    return invoke<FileEntry[]>('list_project_files', { cwd });
  },
  async readProjectFile(cwd: string, relPath: string): Promise<string> {
    return invoke<string>('read_project_file', { cwd, relPath });
  },
  async readAttachmentFile(path: string): Promise<{ kind: 'image' | 'file'; name: string; mimeType?: string; data?: string; uri?: string; path: string }> {
    return invoke('read_attachment_file', { path });
  },
  async readMoraConfig(): Promise<Record<string, unknown>> {
    if (!isTauri) return {};
    return invoke<Record<string, unknown>>('read_mora_config');
  },
  async updateMoraSetting(keyPath: string[], value: unknown): Promise<Record<string, unknown>> {
    if (!isTauri) return {};
    return invoke<Record<string, unknown>>('update_mora_setting', { keyPath, value });
  },
  async setProviderKey(providerId: string, apiKey: string): Promise<void> {
    if (!isTauri) return;
    return invoke('set_provider_key', { providerId, apiKey });
  },
  async removeProviderKey(providerId: string): Promise<void> {
    if (!isTauri) return;
    return invoke('remove_provider_key', { providerId });
  },
  async setProjectTrust(cwd: string, trusted: boolean): Promise<string> {
    if (!isTauri) return trusted ? 'trusted' : 'untrusted';
    return invoke<string>('set_project_trust', { cwd, trusted });
  },
  async listWorkspaceResources(cwd: string): Promise<WorkspaceResources> {
    if (!isTauri) {
      return { project_root: cwd, trust_state: 'unknown', mcp_servers: [], skills: [] };
    }
    return invoke<WorkspaceResources>('list_workspace_resources', { cwd });
  },
  async listMemories(cwd?: string): Promise<MemoryNote[]> {
    if (!isTauri) return [];
    return invoke<MemoryNote[]>('list_memories', { cwd: cwd ?? null });
  },
  async addMemory(cwd: string | undefined, scope: 'project' | 'global', content: string): Promise<MemoryNote> {
    return invoke<MemoryNote>('add_memory', { cwd: cwd ?? null, scope, content });
  },
  async deleteMemory(cwd: string | undefined, scope: string, id: string): Promise<void> {
    return invoke('delete_memory', { cwd: cwd ?? null, scope, id });
  },
  async listArtifacts(): Promise<ArtifactMeta[]> {
    if (!isTauri) return [];
    return invoke<ArtifactMeta[]>('list_artifacts');
  },
  async readArtifactVersion(id: string, version: number): Promise<string> {
    return invoke<string>('read_artifact_version', { id, version });
  },
  async openArtifactExternal(id: string, version: number): Promise<string> {
    return invoke<string>('open_artifact_external', { id, version });
  },

  async on<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
    if (!isTauri) return () => {};
    return listen<T>(event, (e) => handler(e.payload));
  },
};
