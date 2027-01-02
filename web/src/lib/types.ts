export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'max';

export interface McpServer {
  id: string;
  name: string;
  /** Empty when this server runs as a local command instead. */
  url: string;
  token: string;
  /** A local command this runs instead of reaching a URL. Admin only: it runs on this computer. */
  command?: string;
  args?: string[];
  enabled: boolean;
}

export interface Settings {
  /** Six-digit hex, like #c6613f. */
  accent: string;
  theme: 'system' | 'light' | 'dark';
  /** Scales the whole app's size, 0.8 to 1.6; 1 is normal. */
  uiScale: number;
  sendOnEnter: boolean;
  showStats: boolean;
  apiKey: string;
  systemMessage: string;
  conversationTabs: boolean;
  pdfAsImage: boolean;
  pdfDpi: number;
  showWork: boolean;
  disableAutoScroll: boolean;
  titleMode: 'firstLine' | 'llm';
  hfSearch: boolean;
  modelNames: 'short' | 'detailed' | 'raw';
  groupByFamily: boolean;
  showCapabilities: boolean;
  toolsEnabled: boolean;
  mcpServers: McpServer[];
  transcribe: boolean;
  /** Dictate into the message box with the mic, using the computer's own speech-to-text engine. */
  voiceTyping: boolean;
  boostQuiet: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGain: boolean;
  prefillCache: boolean;
  customJson: string;
  customCss: string;
  thinking: ThinkingLevel;
  /** Web, browser, file and code tools (admin). */
  agentTools: boolean;
  /** "provider::model" for an outside API; empty for the local model. */
  externalModel: string;
  /** bypass: nothing is asked. ask: approve each action. auto: commands inside a sandbox run without asking. plan: look, don't change. */
  permissionMode: 'ask' | 'edits' | 'auto' | 'plan' | 'bypass';
}

export interface Attachment {
  id: string;
  kind: 'image' | 'text' | 'pdf' | 'audio';
  name: string;
  /** Text files and the text layer of PDFs. */
  text?: string;
  /** Data URLs: the image itself, or rendered PDF pages. */
  images?: string[];
  /** Base64 audio. */
  data?: string;
  format?: 'wav' | 'mp3';
  duration?: number;
  peaks?: number[];
  transcript?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface Timings {
  prompt_n?: number;
  cache_n?: number;
  predicted_n?: number;
  predicted_per_second?: number;
}

export interface Message {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  /** Pictures and videos to show in the chat. */
  media?: { path: string; folder?: string }[];
  /** Pictures a tool returned, such as a screenshot. */
  images?: string[];
  attachments?: Attachment[];
  timings?: Timings;
  note?: string;
  /** How long the model spent thinking before it answered. */
  thoughtMs?: number;
  createdAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** The outside model this chat uses; '' is the local one. */
  model?: string;
  /** The folder this chat works in. '' is the built-in workspace; unset follows the computer's default. */
  folder?: string;
  /** Last message of the branch being shown. */
  leafId: string | null;
}

export interface Capabilities {
  vision: boolean;
  audio: boolean;
  reasoning: boolean;
  tools: boolean;
  contextSize: number | null;
}

export interface ServerInfo {
  admin: boolean;
  maxTokens: number;
  maxBodyBytes: number;
  capabilities: Capabilities | null;
  externalModels: string[];
  agent: boolean;
  /** A real speech-to-text engine is set up and reachable, so voice typing can work. */
  voice: boolean;
  /** The local model is still being read into memory. */
  loading?: boolean;
  /** The offline model is switched off, so it uses no memory. */
  off?: boolean;
}

export interface ModelEntry {
  id: string;
  status: string;
  vision: boolean;
  audio: boolean;
  progress: number | null;
  active: boolean;
}
