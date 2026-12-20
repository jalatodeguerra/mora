export interface AcpStatus {
  connected: boolean;
  binary: string;
  version: string | null;
  error: string | null;
}

export interface ProjectEntry {
  id: string;
  name: string;
  path: string;
}

export interface SessionSummary {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt?: string;
}

export interface SessionMeta {
  title?: string;
  archived?: boolean;
  pinned?: boolean;
}

export interface DiffLine {
  kind: 'ctx' | 'add' | 'del' | 'hunk';
  text: string;
}

export interface FileChange {
  path: string;
  status: string;
  add: number;
  del: number;
  diff: DiffLine[];
}

export interface GitChanges {
  branch: string;
  total_add: number;
  total_del: number;
  files: FileChange[];
}

export interface FileEntry {
  path: string;
  is_dir: boolean;
  size: number;
}

export interface MemoryNote {
  id: string;
  ts: string;
  scope: 'project' | 'global' | string;
  content: string;
  tags: string[];
  pinned: boolean;
}

export interface ArtifactVersionMeta {
  n: number;
  created_at: string;
  bytes: number;
  note: string;
}

export interface ArtifactMeta {
  id: string;
  title: string;
  kind: string;
  folder: string;
  session_id: string;
  updated_at: string;
  versions: ArtifactVersionMeta[];
}

export interface CatalogModel {
  id: string;
  name: string;
  contextLength?: number;
}

export interface ProviderCatalogEntry {
  id: string;
  hasKey: boolean;
  local: boolean;
  models: CatalogModel[];
  loaded?: boolean;
  loading?: boolean;
  error?: string;
}

export interface PromptAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  mimeType?: string;
  data?: string; // base64 for image
  uri?: string; // file:// URI for resource_link
  path?: string;
}

export type PromptBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name: string };

export interface PlanItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | string;
  priority?: string;
}

export interface ToolCallItem {
  id: string;
  title: string;
  verb: string;
  arg: string;
  kind: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  startedAt: number;
  durationMs?: number;
  output?: string;
  diff?: { path: string; oldText: string; newText: string };
  add?: number;
  del?: number;
}

export interface ApprovalRequest {
  rpcId: unknown;
  sessionId: string;
  toolCallId: string;
  title: string;
  kind: string;
  rawInput?: unknown;
  options: Array<{ optionId: string; name: string; kind: string }>;
}

export interface AskUserRequest {
  rpcId: unknown;
  sessionId: string;
  question: string;
  kind: 'single' | 'multi' | 'text' | string;
  header: string;
  allowOther: boolean;
  options: Array<{ label: string; description: string }>;
}

export type TranscriptBlock =
  | { id: string; type: 'user'; text: string; attachments?: Array<{ name: string; kind: 'image' | 'file' }> }
  | { id: string; type: 'assistant'; text: string; thinking?: string }
  | { id: string; type: 'tool_group'; calls: ToolCallItem[]; running: boolean }
  | { id: string; type: 'approval'; req: ApprovalRequest; resolved?: string }
  | { id: string; type: 'question'; req: AskUserRequest; resolved?: string }
  | { id: string; type: 'artifact'; artifact: ArtifactMeta };

export interface DynamicTab {
  id: string;
  type: 'artifact' | 'subagent' | 'terminal';
  label: string;
  refId?: string;
}

export interface ContextUsage {
  used: number;
  size: number;
  cost: number;
  cacheRead: number;
  inputTokens: number;
  outputTokens: number;
  routing: string;
}

export interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: Array<{ value: string; name: string; description?: string }>;
}

export interface SubagentToolCall {
  id: string;
  name: string;
  title: string;
  status: string;
  output?: string;
}

export interface SubagentEntry {
  id: string;
  agent: string;
  status: 'running' | 'done' | 'failed';
  startedAt: number;
  duration: string;
  text: string;
  calls: SubagentToolCall[];
}

export interface OverviewSectionState {
  workspace: boolean;
  subagents: boolean;
  background: boolean;
  artifacts: boolean;
}

export interface ReviewFinding {
  priority: 'P0' | 'P1' | 'P2' | 'P3' | string;
  title: string;
  file: string;
  line: number;
  body: string;
}

export interface ReviewResult {
  verdict: 'correct' | 'needs changes' | string;
  summary: string;
  findings: ReviewFinding[];
}

export interface BgTaskEntry {
  id: string;
  command: string;
  status: 'running' | 'done' | 'failed';
  exitCode?: number;
  durationMs?: number;
}

export interface TerminalOutput {
  command: string;
  stdout: string;
  stderr: string;
  exit_code: number;
  duration_ms: number;
}

export interface ResourceItem {
  name: string;
  source: string;
}

export interface WorkspaceResources {
  project_root: string;
  trust_state: 'trusted' | 'untrusted' | 'unknown' | string;
  mcp_servers: ResourceItem[];
  skills: ResourceItem[];
}

export interface LaunchTarget {
  cwd?: string | null;
  session_id?: string | null;
}

export interface SlashCommand {
  name: string;
  description: string;
  source: 'builtin' | 'acp';
}

export interface CompactResult {
  compacted: boolean;
  tokensBefore?: number;
  tokensAfter?: number;
  summary?: string;
  reason?: string;
}
