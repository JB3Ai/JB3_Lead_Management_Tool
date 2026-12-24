export type DatabaseKey = 'jb3ai' | 'jonoblackburn';

export interface SheetDatabaseConfig {
  id: DatabaseKey;
  domain: string;
  label: string;
  sheetId: string;
  sheetUrl: string;
  sheetName: string;
  tabName: string;
  gasUrl: string;
  ownerEmail: string;
  updatedAt: string;
}

export const JB3AI_DEFAULT_SHEET_ID = '1lBE65JBjui8HLChoZpX9vxmN2jkCrlxX7SN9RMpZxsI';
export const JB3AI_DEFAULT_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1lBE65JBjui8HLChoZpX9vxmN2jkCrlxX7SN9RMpZxsI/edit?usp=sharing';

export const DEFAULT_SHEET_DATABASES: Record<DatabaseKey, SheetDatabaseConfig> = {
  jb3ai: {
    id: 'jb3ai',
    domain: 'jb3ai.com',
    label: 'jb3ai.com',
    sheetId: JB3AI_DEFAULT_SHEET_ID,
    sheetUrl: JB3AI_DEFAULT_SHEET_URL,
    sheetName: 'jb3ai.com — MASTER_PIPELINE',
    tabName: 'MASTER_PIPELINE',
    gasUrl: '',
    ownerEmail: 'jono@jonoblackburn.com',
    updatedAt: new Date().toISOString()
  },
  jonoblackburn: {
    id: 'jonoblackburn',
    domain: 'jonoblackburn.com',
    label: 'jonoblackburn.com',
    sheetId: '',
    sheetUrl: '',
    sheetName: 'jonoblackburn.com — MASTER_PIPELINE',
    tabName: 'MASTER_PIPELINE',
    gasUrl: '',
    ownerEmail: 'jono@jonoblackburn.com',
    updatedAt: new Date().toISOString()
  }
};

const STORAGE_ACTIVE_DB_KEY = 'leadflow_active_database_id';
const STORAGE_DATABASES_KEY = 'leadflow_sheet_databases';

/**
 * Extracts a Google Spreadsheet ID from a full Google Sheets URL or validates a raw ID.
 */
export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }

  // Raw Google Spreadsheet IDs are typically 25-60 alphanumeric/dash/underscore chars
  if (/^[a-zA-Z0-9-_]{20,80}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export function buildSpreadsheetUrl(sheetId: string): string {
  return `https://docs.google.com/spreadsheets/d/${sheetId}/edit?usp=sharing`;
}

export function isValidGasWebAppUrl(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return true; // empty clears the GAS URL
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function loadStoredDatabaseState(): {
  activeDatabaseId: DatabaseKey;
  databases: Record<DatabaseKey, SheetDatabaseConfig>;
} {
  const fallback: {
    activeDatabaseId: DatabaseKey;
    databases: Record<DatabaseKey, SheetDatabaseConfig>;
  } = {
    activeDatabaseId: 'jb3ai',
    databases: {
      jb3ai: { ...DEFAULT_SHEET_DATABASES.jb3ai },
      jonoblackburn: { ...DEFAULT_SHEET_DATABASES.jonoblackburn }
    }
  };

  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback;
  }

  try {
    const storedActive = window.localStorage.getItem(STORAGE_ACTIVE_DB_KEY);
    const activeDatabaseId: DatabaseKey =
      storedActive === 'jonoblackburn' || storedActive === 'jb3ai' ? storedActive : 'jb3ai';

    const storedMapRaw = window.localStorage.getItem(STORAGE_DATABASES_KEY);
    if (storedMapRaw) {
      const parsed = JSON.parse(storedMapRaw);
      return {
        activeDatabaseId,
        databases: {
          jb3ai: { ...DEFAULT_SHEET_DATABASES.jb3ai, ...(parsed.jb3ai || {}) },
          jonoblackburn: { ...DEFAULT_SHEET_DATABASES.jonoblackburn, ...(parsed.jonoblackburn || {}) }
        }
      };
    }

    // Backwards-compatible migration from legacy single-sheet localStorage keys
    const legacyId = window.localStorage.getItem('google_sheet_id');
    const legacyUrl = window.localStorage.getItem('google_sheet_url');
    const legacyName = window.localStorage.getItem('google_sheet_name');
    if (legacyId) {
      fallback.databases.jb3ai.sheetId = legacyId;
      fallback.databases.jb3ai.sheetUrl = legacyUrl || buildSpreadsheetUrl(legacyId);
      if (legacyName) fallback.databases.jb3ai.sheetName = legacyName;
    }

    return { activeDatabaseId, databases: fallback.databases };
  } catch {
    return fallback;
  }
}

export function saveStoredDatabaseState(
  activeDatabaseId: DatabaseKey,
  databases: Record<DatabaseKey, SheetDatabaseConfig>
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_ACTIVE_DB_KEY, activeDatabaseId);
    window.localStorage.setItem(STORAGE_DATABASES_KEY, JSON.stringify(databases));

    const active = databases[activeDatabaseId];
    if (active) {
      if (active.sheetId) {
        window.localStorage.setItem('google_sheet_id', active.sheetId);
      } else {
        window.localStorage.removeItem('google_sheet_id');
      }
      if (active.sheetUrl) {
        window.localStorage.setItem('google_sheet_url', active.sheetUrl);
      } else {
        window.localStorage.removeItem('google_sheet_url');
      }
      if (active.sheetName) {
        window.localStorage.setItem('google_sheet_name', active.sheetName);
      }
    }
  } catch {
    // Ignore storage quota errors
  }
}
