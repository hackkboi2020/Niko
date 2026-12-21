export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export type ProviderEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'done'; finishReason: string };

export interface ChatOptions {
  maxTokens?: number;
  temperature?: number;
  allowTools?: boolean;
  signal?: AbortSignal;
}

export interface ProbeResult {
  reachable: boolean;
  modelPresent?: boolean;
  detail?: string;
  models?: string[];
}

export interface Provider {
  readonly name: string;
  readonly model: string;
  chat(messages: ChatMessage[], options?: ChatOptions, tools?: ToolDefinition[]): AsyncGenerator<ProviderEvent>;
  complete(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
  probe(): Promise<ProbeResult>;
}

export type MoodName =
  | 'calm'
  | 'happy'
  | 'curious'
  | 'gentle'
  | 'protective'
  | 'concerned'
  | 'error';

export interface Mood {
  name: MoodName;
  intensity: number;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface FactRow {
  id: number;
  profile_id: string;
  text: string;
  kind: string;
  importance: number;
  source_message_id: number | null;
  created_at: number;
  last_used: number | null;
  use_count: number;
}

export interface SummaryRow {
  id: number;
  profile_id: string;
  level: number;
  content: string;
  first_message_id: number;
  last_message_id: number;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: number;
  profile_id: string;
  role: Role;
  content: string;
  tool_name: string | null;
  mood: string | null;
  created_at: number;
  meta: string | null;
}
