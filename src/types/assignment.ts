export type MoodleComponent = 'mod_assign' | 'mod_quiz';

export interface RawDashboardEvent {
  cmid: string;
  eventId?: string;
  component: MoodleComponent;
  eventType: string;
  rawTitle: string;
  title: string;
  url: string;
  courseName?: string;
  dueDateIso: string; // YYYY-MM-DD in Asia/Jerusalem
  dueTimestamp?: number; // Unix seconds
  hasTime: boolean;
  source: 'calendar' | 'timeline';
}

export interface ParsedAssignment {
  cmid: string;
  eventId?: string;
  component: MoodleComponent;
  rawTitle: string;
  title: string;
  courseName?: string;
  url: string;
  dueDateIso: string; // YYYY-MM-DD in Asia/Jerusalem
  dueTimestamp?: number; // Unix seconds when exact time is known
  hasTime: boolean;
  description: string;
}

export interface SyncSettings {
  autoSync: boolean;
  includeQuizzes: boolean;
  eventDurationMinutes: number;
}

export const DEFAULT_SETTINGS: SyncSettings = {
  autoSync: true,
  includeQuizzes: false,
  eventDurationMinutes: 30,
};

export type SyncItemAction = 'created' | 'updated' | 'skipped' | 'error';

export interface SyncItemOutcome {
  cmid: string;
  title: string;
  calendar: SyncItemAction;
  tasks: SyncItemAction;
  error?: string;
}

export interface SyncSummary {
  totalParsed: number;
  calendarCreated: number;
  calendarUpdated: number;
  calendarSkipped: number;
  tasksCreated: number;
  tasksUpdated: number;
  tasksSkipped: number;
  errors: string[];
  outcomes: SyncItemOutcome[];
  syncedAt: number;
}

export interface SyncLogEntry {
  id: string;
  timestamp: number;
  trigger: 'auto' | 'manual';
  totalParsed: number;
  calendarCreated: number;
  calendarUpdated: number;
  tasksCreated: number;
  tasksUpdated: number;
  errors: string[];
}

export interface AuthStatus {
  connected: boolean;
  configuredClientId: boolean;
  email?: string;
}

export type ExtensionMessage =
  | { type: 'GET_AUTH_STATUS' }
  | { type: 'CONNECT_GOOGLE' }
  | { type: 'DISCONNECT_GOOGLE' }
  | { type: 'GET_STATE' }
  | { type: 'SAVE_SETTINGS'; settings: Partial<SyncSettings> }
  | { type: 'SYNC_ASSIGNMENTS'; assignments: ParsedAssignment[]; trigger: 'auto' | 'manual'; interactive?: boolean }
  | { type: 'TRIGGER_SCAN'; forceRefresh?: boolean };

export type SyncAssignmentsResponse =
  | { ok: true; needsAuth?: false; summary: SyncSummary }
  | { ok: false; needsAuth: true; error: string }
  | { ok: false; needsAuth?: false; error: string };
