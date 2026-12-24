import React, { useState, useEffect, useCallback } from 'react';
import { User } from 'firebase/auth';
import {
  googleSignIn,
  googleLogout,
  initAuth
} from '../lib/googleAuth';
import {
  createGoogleSheet,
  exportLeadsToGoogleSheet,
  importLeadsFromGoogleSheet,
  listUserGoogleSheets,
  GoogleSpreadsheetItem
} from '../lib/googleSheets';
import {
  DatabaseKey,
  SheetDatabaseConfig,
  JB3AI_DEFAULT_SHEET_ID,
  JB3AI_DEFAULT_SHEET_URL,
  extractSpreadsheetId,
  buildSpreadsheetUrl,
  isValidGasWebAppUrl,
  loadStoredDatabaseState,
  saveStoredDatabaseState
} from '../lib/sheetDatabases';
import { Lead } from '../types';
import {
  FileSpreadsheet,
  LogOut,
  UploadCloud,
  DownloadCloud,
  Plus,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  FolderOpen,
  Activity,
  Wifi,
  WifiOff,
  Zap,
  Clock,
  ArrowLeftRight,
  Globe,
  Link2,
  Save,
  RotateCcw,
  Send
} from 'lucide-react';

interface GoogleSheetsConnectBarProps {
  leads: Lead[];
  onImportLeads?: (importedLeads: Partial<Lead>[]) => void;
  onLogSync?: (action: string, details: string) => void;
  autoSyncEnabled?: boolean;
  onToggleAutoSync?: (enabled: boolean) => void;
  activeDatabaseId?: DatabaseKey;
  databases?: Record<DatabaseKey, SheetDatabaseConfig>;
  onSwitchDatabase?: (dbId: DatabaseKey) => void;
  onUpdateDatabaseConfig?: (dbId: DatabaseKey, patch: Partial<SheetDatabaseConfig>) => void;
}

export const GoogleSheetsConnectBar: React.FC<GoogleSheetsConnectBarProps> = ({
  leads,
  onImportLeads,
  onLogSync,
  autoSyncEnabled = true,
  onToggleAutoSync,
  activeDatabaseId: controlledDbId,
  databases: controlledDatabases,
  onSwitchDatabase,
  onUpdateDatabaseConfig
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  // Fallback internal state when rendered without lifted props
  const [localState, setLocalState] = useState(() => loadStoredDatabaseState());

  const activeDatabaseId: DatabaseKey = controlledDbId ?? localState.activeDatabaseId;
  const databases: Record<DatabaseKey, SheetDatabaseConfig> = controlledDatabases ?? localState.databases;
  const activeDb = databases[activeDatabaseId];

  const activeSheetId = activeDb.sheetId || null;
  const activeSheetUrl = activeDb.sheetUrl || null;
  const activeSheetName = activeDb.sheetName || `${activeDb.domain} — ${activeDb.tabName}`;
  const activeTabName = activeDb.tabName || 'MASTER_PIPELINE';

  // Draft inputs for dynamic URL switching without page refresh
  const [sheetUrlInput, setSheetUrlInput] = useState<string>(activeDb.sheetUrl || activeDb.sheetId || '');
  const [gasUrlInput, setGasUrlInput] = useState<string>(activeDb.gasUrl || '');
  const [tabNameInput, setTabNameInput] = useState<string>(activeDb.tabName || 'MASTER_PIPELINE');
  const [isUrlEditorOpen, setIsUrlEditorOpen] = useState<boolean>(!activeDb.sheetId);

  const [driveSheets, setDriveSheets] = useState<GoogleSpreadsheetItem[]>([]);
  const [isLoadingSheets, setIsLoadingSheets] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isPingingGas, setIsPingingGas] = useState(false);
  const [gasHealth, setGasHealth] = useState<{ status: 'idle' | 'ok' | 'error'; detail?: string; latencyMs?: number }>({
    status: 'idle'
  });
  const [statusMessage, setStatusMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Heartbeat state for GAS / Bridge backend connectivity
  const [heartbeatStatus, setHeartbeatStatus] = useState<'connected' | 'checking' | 'disconnected'>('checking');
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [lastHeartbeat, setLastHeartbeat] = useState<Date | null>(null);
  const [heartbeatCount, setHeartbeatCount] = useState<number>(0);

  // Confirmation modal states for destructive/mutating operations
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    description: string;
    confirmText: string;
    action: () => void;
  }>({
    isOpen: false,
    title: '',
    description: '',
    confirmText: 'Confirm',
    action: () => {}
  });

  // Sync draft inputs whenever active database or its config updates
  useEffect(() => {
    setSheetUrlInput(activeDb.sheetUrl || activeDb.sheetId || '');
    setGasUrlInput(activeDb.gasUrl || '');
    setTabNameInput(activeDb.tabName || 'MASTER_PIPELINE');
    setGasHealth({ status: 'idle' });
    if (!activeDb.sheetId && !activeDb.gasUrl) {
      setIsUrlEditorOpen(true);
    }
  }, [activeDatabaseId, activeDb.sheetUrl, activeDb.sheetId, activeDb.gasUrl, activeDb.tabName]);

  const syncConfigToServer = async (payload: Record<string, any>) => {
    try {
      await fetch('/api/sheet/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      console.warn('Could not persist sheet config to server:', err);
    }
  };

  const performHeartbeatCheck = useCallback(async () => {
    const startMs = Date.now();
    try {
      setHeartbeatStatus('checking');
      const res = await fetch('/api/health');
      if (res.ok) {
        const elapsed = Date.now() - startMs;
        setLatencyMs(elapsed);
        setHeartbeatStatus('connected');
        setLastHeartbeat(new Date());
        setHeartbeatCount(prev => prev + 1);
      } else {
        setHeartbeatStatus('disconnected');
      }
    } catch {
      setHeartbeatStatus('disconnected');
    }
  }, []);

  useEffect(() => {
    performHeartbeatCheck();
    const intervalId = setInterval(performHeartbeatCheck, 12000);
    return () => clearInterval(intervalId);
  }, [performHeartbeatCheck, activeDatabaseId, activeDb.sheetId, activeDb.gasUrl]);

  // Listen for auth state on load
  useEffect(() => {
    const unsubscribe = initAuth(
      (currentUser, token) => {
        setUser(currentUser);
        setAccessToken(token);
      },
      () => {
        setUser(null);
        setAccessToken(null);
      }
    );
    return () => unsubscribe();
  }, []);

  // Fetch user sheets from Google Drive when authenticated
  useEffect(() => {
    if (user && accessToken) {
      loadDriveSheets();
    }
  }, [user, accessToken]);

  const loadDriveSheets = async () => {
    if (!accessToken) return;
    setIsLoadingSheets(true);
    try {
      const sheets = await listUserGoogleSheets(accessToken);
      setDriveSheets(sheets);
    } catch (err: any) {
      console.warn('Could not load Google Drive sheets:', err.message);
    } finally {
      setIsLoadingSheets(false);
    }
  };

  const applyDatabaseUpdate = (dbId: DatabaseKey, patch: Partial<SheetDatabaseConfig>) => {
    if (onUpdateDatabaseConfig) {
      onUpdateDatabaseConfig(dbId, patch);
    } else {
      setLocalState(prev => {
        const nextDatabases: Record<DatabaseKey, SheetDatabaseConfig> = {
          ...prev.databases,
          [dbId]: {
            ...prev.databases[dbId],
            ...patch,
            updatedAt: new Date().toISOString()
          }
        };
        saveStoredDatabaseState(prev.activeDatabaseId, nextDatabases);
        return { ...prev, databases: nextDatabases };
      });
      syncConfigToServer({
        databaseId: dbId,
        ...patch
      });
    }
  };

  const handleSelectDatabase = (dbId: DatabaseKey) => {
    if (dbId === activeDatabaseId) return;

    if (onSwitchDatabase) {
      onSwitchDatabase(dbId);
    } else {
      setLocalState(prev => {
        saveStoredDatabaseState(dbId, prev.databases);
        return { ...prev, activeDatabaseId: dbId };
      });
      syncConfigToServer({ activeDatabaseId: dbId });
      if (onLogSync) {
        onLogSync(
          'DATABASE_SWITCH',
          `Switched active Google Sheet engine to ${databases[dbId].domain} (${databases[dbId].sheetId || 'awaiting URL'})`
        );
      }
    }

    const target = databases[dbId];
    setStatusMessage({
      text: target.sheetId || target.gasUrl
        ? `Switched live Google Sheet engine to ${target.domain} (${target.sheetId || 'GAS Web App'}) — no refresh required.`
        : `Switched to ${target.domain} database. Paste your Google Sheet URL or GAS Web App URL below to bind it live.`,
      type: target.sheetId || target.gasUrl ? 'success' : 'info'
    });
  };

  const handleSwapDatabase = () => {
    handleSelectDatabase(activeDatabaseId === 'jb3ai' ? 'jonoblackburn' : 'jb3ai');
  };

  const handleApplyDynamicUrls = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmedSheet = sheetUrlInput.trim();
    const trimmedGas = gasUrlInput.trim();
    const trimmedTab = tabNameInput.trim() || 'MASTER_PIPELINE';

    let resolvedId = '';
    let resolvedUrl = '';

    if (trimmedSheet) {
      const parsedId = extractSpreadsheetId(trimmedSheet);
      if (!parsedId) {
        setStatusMessage({
          text: 'Invalid Google Sheet URL or Spreadsheet ID. Paste a full docs.google.com/spreadsheets/d/... URL or Spreadsheet ID.',
          type: 'error'
        });
        return;
      }
      resolvedId = parsedId;
      resolvedUrl = trimmedSheet.startsWith('http') ? trimmedSheet : buildSpreadsheetUrl(parsedId);
    }

    if (!isValidGasWebAppUrl(trimmedGas)) {
      setStatusMessage({
        text: 'Invalid Apps Script Web App URL. Must be a valid https:// URL (e.g. https://script.google.com/macros/s/.../exec).',
        type: 'error'
      });
      return;
    }

    if (!resolvedId && !trimmedGas) {
      setStatusMessage({
        text: `Provide at least a Google Sheet URL/ID or Apps Script Web App URL for ${activeDb.domain}.`,
        type: 'error'
      });
      return;
    }

    applyDatabaseUpdate(activeDatabaseId, {
      sheetId: resolvedId,
      sheetUrl: resolvedUrl,
      sheetName: `${activeDb.domain} — ${trimmedTab}`,
      tabName: trimmedTab,
      gasUrl: trimmedGas
    });

    if (onLogSync) {
      onLogSync(
        'SHEET_URL_UPDATED',
        `[${activeDb.domain}] Dynamically switched endpoint -> Sheet: ${resolvedId || 'None'} | Tab: ${trimmedTab}${trimmedGas ? ' | GAS URL bound' : ''}`
      );
    }

    setStatusMessage({
      text: `Live endpoint updated for ${activeDb.domain}! Active Sheet ID: ${resolvedId || 'GAS Webhook Only'}.`,
      type: 'success'
    });
    performHeartbeatCheck();
  };

  const handleResetDefaultUrl = () => {
    if (activeDatabaseId === 'jb3ai') {
      setSheetUrlInput(JB3AI_DEFAULT_SHEET_URL);
      setTabNameInput('MASTER_PIPELINE');
      applyDatabaseUpdate('jb3ai', {
        sheetId: JB3AI_DEFAULT_SHEET_ID,
        sheetUrl: JB3AI_DEFAULT_SHEET_URL,
        sheetName: 'jb3ai.com — MASTER_PIPELINE',
        tabName: 'MASTER_PIPELINE'
      });
      setStatusMessage({
        text: 'Restored default jb3ai.com MASTER_PIPELINE Google Sheet URL.',
        type: 'info'
      });
    } else {
      setSheetUrlInput('');
      setGasUrlInput('');
      setTabNameInput('MASTER_PIPELINE');
      applyDatabaseUpdate('jonoblackburn', {
        sheetId: '',
        sheetUrl: '',
        sheetName: 'jonoblackburn.com — MASTER_PIPELINE',
        tabName: 'MASTER_PIPELINE',
        gasUrl: ''
      });
      setStatusMessage({
        text: 'Cleared jonoblackburn.com custom URLs.',
        type: 'info'
      });
    }
  };

  const handlePingGasEndpoint = async () => {
    const targetGas = gasUrlInput.trim() || activeDb.gasUrl;
    if (!targetGas) {
      setStatusMessage({
        text: `Enter a Google Apps Script Web App URL for ${activeDb.domain} first.`,
        type: 'error'
      });
      return;
    }

    setIsPingingGas(true);
    setGasHealth({ status: 'idle' });
    try {
      const res = await fetch('/api/sheet/gas-ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ databaseId: activeDatabaseId, gasUrl: targetGas })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setGasHealth({ status: 'ok', latencyMs: data.latencyMs, detail: data.preview || 'Active' });
        setStatusMessage({
          text: `${activeDb.domain} GAS endpoint responded in ${data.latencyMs}ms.`,
          type: 'success'
        });
      } else {
        setGasHealth({ status: 'error', detail: data.error || `HTTP ${data.status}` });
        setStatusMessage({
          text: `GAS Ping failed for ${activeDb.domain}: ${data.error || `HTTP ${data.status}`}`,
          type: 'error'
        });
      }
    } catch (err: any) {
      setGasHealth({ status: 'error', detail: err.message });
      setStatusMessage({
        text: `GAS Ping error: ${err.message}`,
        type: 'error'
      });
    } finally {
      setIsPingingGas(false);
    }
  };

  const handlePushViaGas = async () => {
    const targetGas = gasUrlInput.trim() || activeDb.gasUrl;
    if (!targetGas) {
      setStatusMessage({
        text: `Configure a GAS Web App URL for ${activeDb.domain} to push directly via Apps Script.`,
        type: 'error'
      });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: `Push Pipeline via ${activeDb.domain} GAS Endpoint?`,
      description: `This will dispatch ${leads.length} lead records to the ${activeDb.domain} Google Apps Script deployment URL.`,
      confirmText: 'Dispatch to GAS',
      action: async () => {
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        setIsSyncing(true);
        try {
          const res = await fetch('/api/sheet/gas-push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              databaseId: activeDatabaseId,
              gasUrl: targetGas,
              payload: {
                action: 'BATCH_SYNC',
                domain: activeDb.domain,
                sheet_id: activeDb.sheetId,
                tab_name: activeTabName,
                leads
              }
            })
          });
          const data = await res.json();
          if (res.ok && data.success) {
            setStatusMessage({
              text: `Dispatched ${leads.length} records to ${activeDb.domain} GAS Web App (${data.latencyMs}ms).`,
              type: 'success'
            });
            if (onLogSync) {
              onLogSync('EXPORT_SYNC', `GAS Webhook push to ${activeDb.domain} (${data.latencyMs}ms)`);
            }
          } else {
            setStatusMessage({
              text: data.error || `GAS endpoint returned HTTP ${data.status}`,
              type: 'error'
            });
          }
        } catch (err: any) {
          setStatusMessage({ text: err.message || 'GAS push failed', type: 'error' });
        } finally {
          setIsSyncing(false);
        }
      }
    });
  };

  const handleSignIn = async () => {
    setIsAuthenticating(true);
    setStatusMessage(null);
    try {
      const res = await googleSignIn();
      if (res) {
        setUser(res.user);
        setAccessToken(res.accessToken);
        setStatusMessage({ text: `Connected as ${res.user.email}`, type: 'success' });
      }
    } catch (err: any) {
      setStatusMessage({ text: err.message || 'Failed to sign in with Google', type: 'error' });
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleSignOut = async () => {
    await googleLogout();
    setUser(null);
    setAccessToken(null);
    setStatusMessage({ text: 'Signed out from Google', type: 'info' });
  };

  // Create new sheet bound to the currently active database
  const handleCreateSheet = async () => {
    if (!accessToken) return;
    setIsSyncing(true);
    setStatusMessage(null);
    try {
      const sheetTitle = `LeadFlow AI (${activeDb.domain}) - ${activeTabName}`;
      const result = await createGoogleSheet(accessToken, sheetTitle, activeTabName);

      applyDatabaseUpdate(activeDatabaseId, {
        sheetId: result.spreadsheetId,
        sheetUrl: result.spreadsheetUrl,
        sheetName: sheetTitle,
        tabName: activeTabName
      });
      setSheetUrlInput(result.spreadsheetUrl);

      // Export current leads into the new sheet automatically
      await exportLeadsToGoogleSheet(accessToken, result.spreadsheetId, leads, activeTabName);

      setStatusMessage({
        text: `Created and linked new Google Sheet for ${activeDb.domain}!`,
        type: 'success'
      });
      if (onLogSync) {
        onLogSync('CREATE_SHEET', `[${activeDb.domain}] Created spreadsheet ${result.spreadsheetId}`);
      }
      loadDriveSheets();
    } catch (err: any) {
      setStatusMessage({ text: err.message || 'Failed to create sheet', type: 'error' });
    } finally {
      setIsSyncing(false);
    }
  };

  // Select existing Drive sheet for the currently active database
  const handleSelectSheet = (sheet: GoogleSpreadsheetItem) => {
    const url = sheet.webViewLink || buildSpreadsheetUrl(sheet.id);
    applyDatabaseUpdate(activeDatabaseId, {
      sheetId: sheet.id,
      sheetUrl: url,
      sheetName: sheet.name
    });
    setSheetUrlInput(url);

    if (onLogSync) {
      onLogSync('SHEET_URL_UPDATED', `[${activeDb.domain}] Linked Drive sheet "${sheet.name}" (${sheet.id})`);
    }
    setStatusMessage({
      text: `Linked ${activeDb.domain} to spreadsheet: ${sheet.name}`,
      type: 'success'
    });
  };

  // Export leads (with confirmation modal requirement)
  const triggerExport = () => {
    if (!activeSheetId || !accessToken) return;

    setConfirmModal({
      isOpen: true,
      title: `Push Pipeline to ${activeDb.domain} Sheet?`,
      description: `This will push ${leads.length} lead records to the "${activeDb.domain}" Google Sheet (${activeSheetName}), tab "${activeTabName}". Any existing rows in that range will be updated.`,
      confirmText: `Push to ${activeDb.domain}`,
      action: async () => {
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        setIsSyncing(true);
        setStatusMessage(null);
        try {
          const res = await exportLeadsToGoogleSheet(accessToken, activeSheetId, leads, activeTabName);
          setStatusMessage({
            text: `Synced ${res.updatedRows} records to ${activeDb.domain} (${activeTabName})!`,
            type: 'success'
          });
          if (onLogSync) {
            onLogSync('EXPORT_SYNC', `[${activeDb.domain}] Pushed ${leads.length} leads to sheet ${activeSheetId} (${activeTabName})`);
          }
        } catch (err: any) {
          setStatusMessage({ text: err.message || 'Failed to sync to Google Sheet', type: 'error' });
        } finally {
          setIsSyncing(false);
        }
      }
    });
  };

  // Import leads (with confirmation modal)
  const triggerImport = () => {
    if (!activeSheetId || !accessToken) return;

    setConfirmModal({
      isOpen: true,
      title: `Import Leads from ${activeDb.domain} Sheet?`,
      description: `This will read all rows from tab "${activeTabName}" of the ${activeDb.domain} Google Sheet (${activeSheetName}) and import new records into LeadFlow AI.`,
      confirmText: `Import from ${activeDb.domain}`,
      action: async () => {
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        setIsSyncing(true);
        setStatusMessage(null);
        try {
          const imported = await importLeadsFromGoogleSheet(accessToken, activeSheetId, activeTabName);
          if (onImportLeads && imported.length > 0) {
            onImportLeads(imported);
          }
          setStatusMessage({
            text: `Successfully imported ${imported.length} leads from ${activeDb.domain} (${activeTabName})!`,
            type: 'success'
          });
          if (onLogSync) {
            onLogSync('IMPORT_SYNC', `[${activeDb.domain}] Imported ${imported.length} rows from sheet ${activeSheetId}`);
          }
        } catch (err: any) {
          setStatusMessage({ text: err.message || 'Failed to import from Google Sheet', type: 'error' });
        } finally {
          setIsSyncing(false);
        }
      }
    });
  };

  const jb3Configured = Boolean(databases.jb3ai.sheetId || databases.jb3ai.gasUrl);
  const jonoConfigured = Boolean(databases.jonoblackburn.sheetId || databases.jonoblackburn.gasUrl);

  return (
    <div className="bg-[#0F0F11] border border-emerald-500/20 rounded-2xl p-4 sm:p-5 shadow-2xl space-y-4">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-white/5 pb-3.5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-semibold text-sm text-white flex items-center gap-2">
                Live Google Sheets Integration
              </h3>
              <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                Official OAuth 2.0
              </span>
              <button
                type="button"
                onClick={() => onToggleAutoSync && onToggleAutoSync(!autoSyncEnabled)}
                className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded flex items-center gap-1.5 transition-colors cursor-pointer border ${
                  autoSyncEnabled
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/30 hover:bg-amber-500/20'
                }`}
                title="Click to toggle automatic background synchronization"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${autoSyncEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                <span>Auto-Sync: {autoSyncEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>
            <p className="text-xs text-gray-400 mt-0.5">
              Switch dynamically between <strong className="text-gray-200 font-medium">jb3ai.com</strong> and <strong className="text-gray-200 font-medium">jonoblackburn.com</strong> Google Sheet databases without refreshing
            </p>
          </div>
        </div>

        {/* Auth status or sign-in button */}
        <div className="flex items-center gap-2.5 flex-wrap">
          {!user ? (
            <button
              onClick={handleSignIn}
              disabled={isAuthenticating}
              className="gsi-material-button flex items-center gap-2 px-4 py-2 rounded-xl bg-white text-gray-900 hover:bg-gray-100 font-medium text-xs transition-all shadow-md cursor-pointer border border-gray-300 disabled:opacity-50"
            >
              <div className="w-4 h-4 shrink-0">
                <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-full h-full">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                </svg>
              </div>
              <span>{isAuthenticating ? 'Connecting...' : 'Sign in with Google'}</span>
            </button>
          ) : (
            <div className="flex items-center gap-3 bg-[#161618] border border-white/10 px-3 py-1.5 rounded-xl">
              {user.photoURL ? (
                <img src={user.photoURL} alt="Avatar" className="w-6 h-6 rounded-full" />
              ) : (
                <div className="w-6 h-6 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {user.email?.charAt(0).toUpperCase() || 'U'}
                </div>
              )}
              <div className="text-left">
                <p className="text-xs font-medium text-white max-w-[140px] truncate">{user.displayName || user.email}</p>
                <p className="text-[10px] text-emerald-400 flex items-center gap-1 font-mono">
                  <CheckCircle2 className="w-2.5 h-2.5" /> Authenticated
                </p>
              </div>
              <button
                onClick={handleSignOut}
                className="text-gray-400 hover:text-red-400 p-1 transition-colors cursor-pointer ml-1"
                title="Sign out of Google"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Dynamic Database Switcher & URL Routing Bar */}
      <div className="bg-[#0A0A0B] border border-white/10 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Segmented Database Toggle */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[10px] uppercase tracking-widest text-gray-500 font-semibold flex items-center gap-1.5 mr-1">
              <Globe className="w-3.5 h-3.5 text-blue-400" />
              Active Database:
            </span>

            <div className="inline-flex items-center bg-[#141416] border border-white/10 rounded-xl p-1 gap-1">
              <button
                type="button"
                onClick={() => handleSelectDatabase('jb3ai')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer ${
                  activeDatabaseId === 'jb3ai'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-gray-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${jb3Configured ? 'bg-emerald-300' : 'bg-amber-400'}`} />
                <span>jb3ai.com</span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectDatabase('jonoblackburn')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer ${
                  activeDatabaseId === 'jonoblackburn'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-gray-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${jonoConfigured ? 'bg-emerald-300' : 'bg-amber-400'}`} />
                <span>jonoblackburn.com</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleSwapDatabase}
              className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Alternate active database immediately"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-blue-400" />
              <span className="hidden sm:inline">Swap DB</span>
            </button>
          </div>

          {/* Toggle URL Editor + Active Endpoint Summary */}
          <div className="flex items-center gap-2 flex-wrap">
            {activeSheetUrl && (
              <a
                href={activeSheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] text-emerald-400 hover:text-emerald-300 flex items-center gap-1 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg transition-colors"
              >
                <span>Open {activeDb.domain} Sheet</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            <button
              type="button"
              onClick={() => setIsUrlEditorOpen(prev => !prev)}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                isUrlEditorOpen
                  ? 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                  : 'bg-white/5 hover:bg-white/10 border-white/10 text-gray-300'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>{isUrlEditorOpen ? 'Hide URL Config' : 'Configure Sheet / GAS URL'}</span>
            </button>
          </div>
        </div>

        {/* Dynamic URL Configuration Form */}
        {isUrlEditorOpen && (
          <form onSubmit={handleApplyDynamicUrls} className="pt-3 border-t border-white/5 grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-end">
            <div className="lg:col-span-5 space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 flex items-center justify-between">
                <span>{activeDb.domain} Google Sheet URL or ID</span>
                {activeSheetId && (
                  <span className="font-mono text-emerald-400 truncate max-w-[140px]">
                    ID: {activeSheetId.slice(0, 12)}...
                  </span>
                )}
              </label>
              <input
                type="text"
                value={sheetUrlInput}
                onChange={(e) => setSheetUrlInput(e.target.value)}
                placeholder={`https://docs.google.com/spreadsheets/d/... (${activeDb.domain})`}
                className="w-full bg-[#141416] border border-white/10 focus:border-emerald-500/50 rounded-lg px-3 py-1.5 text-xs font-mono text-white placeholder:text-gray-600 focus:outline-none"
              />
            </div>

            <div className="lg:col-span-4 space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 flex items-center justify-between">
                <span>Apps Script Web App URL (Optional)</span>
                {gasHealth.status === 'ok' && (
                  <span className="text-emerald-400 font-mono">{gasHealth.latencyMs}ms OK</span>
                )}
              </label>
              <input
                type="text"
                value={gasUrlInput}
                onChange={(e) => setGasUrlInput(e.target.value)}
                placeholder="https://script.google.com/macros/s/.../exec"
                className="w-full bg-[#141416] border border-white/10 focus:border-blue-500/50 rounded-lg px-3 py-1.5 text-xs font-mono text-white placeholder:text-gray-600 focus:outline-none"
              />
            </div>

            <div className="lg:col-span-1 space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 block">
                Tab
              </label>
              <input
                type="text"
                value={tabNameInput}
                onChange={(e) => setTabNameInput(e.target.value)}
                placeholder="MASTER_PIPELINE"
                className="w-full bg-[#141416] border border-white/10 focus:border-blue-500/50 rounded-lg px-2 py-1.5 text-xs font-mono text-white focus:outline-none"
              />
            </div>

            <div className="lg:col-span-2 flex items-center gap-1.5">
              <button
                type="submit"
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors cursor-pointer"
                title={`Apply URL configuration to ${activeDb.domain} live`}
              >
                <Save className="w-3.5 h-3.5" />
                <span>Apply</span>
              </button>

              {(gasUrlInput.trim() || activeDb.gasUrl) && (
                <button
                  type="button"
                  onClick={handlePingGasEndpoint}
                  disabled={isPingingGas}
                  className="px-2.5 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  title="Ping GAS Web App URL"
                >
                  <Zap className={`w-3.5 h-3.5 ${isPingingGas ? 'animate-spin' : ''}`} />
                </button>
              )}

              <button
                type="button"
                onClick={handleResetDefaultUrl}
                className="px-2 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-gray-400 hover:text-white text-xs transition-colors cursor-pointer"
                title={activeDatabaseId === 'jb3ai' ? 'Reset jb3ai.com default URL' : 'Clear jonoblackburn.com URLs'}
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Real-time GAS Connectivity Heartbeat Status Bar */}
      <div className="bg-[#141416] border border-white/5 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="relative flex items-center justify-center w-2.5 h-2.5">
            {heartbeatStatus === 'connected' ? (
              <>
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 animate-ping" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </>
            ) : heartbeatStatus === 'checking' ? (
              <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-400 animate-pulse" />
            ) : (
              <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500" />
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-gray-200 text-xs flex items-center gap-1.5">
              {heartbeatStatus === 'connected' ? (
                <>
                  <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                  <span>GAS Environment Bridge: Active</span>
                </>
              ) : heartbeatStatus === 'checking' ? (
                <>
                  <Activity className="w-3.5 h-3.5 text-amber-400 animate-spin" />
                  <span>Pinging GAS Environment...</span>
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-red-400" />
                  <span>GAS Environment Bridge: Offline</span>
                </>
              )}
            </span>

            <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
              activeDatabaseId === 'jb3ai'
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                : 'bg-blue-500/10 text-blue-300 border-blue-500/20'
            }`}>
              DB: {activeDb.domain}
            </span>

            {latencyMs !== null && heartbeatStatus === 'connected' && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                {latencyMs}ms
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 text-[11px] text-gray-400 font-mono">
          {lastHeartbeat && (
            <span className="flex items-center gap-1 text-gray-400">
              <Clock className="w-3 h-3 text-gray-500" />
              <span>Last heartbeat: {lastHeartbeat.toLocaleTimeString()}</span>
            </span>
          )}

          <span className="text-gray-500 hidden sm:inline">
            Heartbeats: #{heartbeatCount}
          </span>

          <button
            type="button"
            onClick={performHeartbeatCheck}
            disabled={heartbeatStatus === 'checking'}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 text-[10px] font-medium transition-colors cursor-pointer disabled:opacity-50"
            title="Trigger instant heartbeat ping"
          >
            <Zap className="w-3 h-3 text-amber-400" />
            <span>Ping Heartbeat</span>
          </button>
        </div>
      </div>

      {/* Status banner message */}
      {statusMessage && (
        <div className={`p-3 rounded-xl text-xs flex items-center gap-2 border ${
          statusMessage.type === 'success'
            ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
            : statusMessage.type === 'error'
            ? 'bg-red-500/10 border-red-500/20 text-red-300'
            : 'bg-blue-500/10 border-blue-500/20 text-blue-300'
        }`}>
          {statusMessage.type === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Main Sheet Control Panel */}
      {user ? (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          {/* Active linked sheet card */}
          <div className="md:col-span-6 bg-[#0A0A0B] border border-white/5 p-4 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-widest text-gray-500 font-semibold block">
                Active Linked Spreadsheet ({activeDb.domain})
              </span>
              <span className="text-[10px] font-mono text-gray-400">
                Tab: <strong className="text-emerald-400">{activeTabName}</strong>
              </span>
            </div>

            {activeSheetId ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="text-xs font-semibold text-white truncate">
                      {activeSheetName}
                    </span>
                  </div>
                  {activeSheetUrl && (
                    <a
                      href={activeSheetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg transition-colors shrink-0"
                    >
                      <span>Open in Sheets</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
                <div className="text-[10px] font-mono text-gray-500 bg-white/5 p-2 rounded border border-white/5 truncate">
                  ID: {activeSheetId}
                </div>
              </div>
            ) : (
              <div className="text-xs text-amber-300/90 bg-amber-500/5 border border-amber-500/20 rounded-lg p-2.5">
                No Google Sheet linked for <strong>{activeDb.domain}</strong> yet. Paste its Sheet URL above, select a Drive sheet on the right, or click &lsquo;Create New Sheet in Drive&rsquo;.
              </div>
            )}

            {/* Sync Action Buttons */}
            <div className="flex items-center gap-2 pt-1 flex-wrap">
              <button
                onClick={triggerExport}
                disabled={!activeSheetId || isSyncing}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-medium transition-all cursor-pointer shadow-sm"
              >
                {isSyncing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
                <span>Sync & Push ({leads.length})</span>
              </button>

              <button
                onClick={triggerImport}
                disabled={!activeSheetId || isSyncing}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 disabled:opacity-40 text-gray-200 text-xs font-medium transition-all cursor-pointer"
              >
                <DownloadCloud className="w-3.5 h-3.5 text-blue-400" />
                <span>Import from Sheet</span>
              </button>

              {activeDb.gasUrl && (
                <button
                  type="button"
                  onClick={handlePushViaGas}
                  disabled={isSyncing}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 disabled:opacity-40 text-blue-300 text-xs font-medium transition-all cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Push via GAS</span>
                </button>
              )}
            </div>
          </div>

          {/* Sheet Selector & Creator */}
          <div className="md:col-span-6 bg-[#0A0A0B] border border-white/5 p-4 rounded-xl space-y-3">
            <span className="text-[10px] uppercase tracking-widest text-gray-500 font-semibold block">
              Bind Drive Spreadsheet to {activeDb.domain}
            </span>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={handleCreateSheet}
                disabled={isSyncing}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium transition-all cursor-pointer shadow-sm"
              >
                {isSyncing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Create New Sheet for {activeDb.domain}</span>
              </button>

              <button
                onClick={loadDriveSheets}
                disabled={isLoadingSheets}
                className="px-2.5 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-gray-400 text-xs transition-colors border border-white/5 cursor-pointer"
                title="Refresh Drive sheets list"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSheets ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Existing Spreadsheets List */}
            {driveSheets.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <span className="text-[10px] text-gray-400 flex items-center gap-1">
                  <FolderOpen className="w-3 h-3 text-amber-400" /> Click to link spreadsheet to {activeDb.domain}:
                </span>
                <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
                  {driveSheets.map(s => (
                    <button
                      key={s.id}
                      onClick={() => handleSelectSheet(s)}
                      className={`w-full text-left p-1.5 rounded text-xs flex items-center justify-between transition-colors cursor-pointer ${
                        s.id === activeSheetId
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                          : 'bg-[#161618] text-gray-300 hover:bg-white/10 border border-white/5'
                      }`}
                    >
                      <span className="truncate max-w-[200px] font-medium">{s.name}</span>
                      <span className="text-[10px] text-gray-500 font-mono">
                        {s.id === activeSheetId ? `Linked (${activeDb.domain})` : 'Click to Link'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-[#0A0A0B] border border-white/5 rounded-xl p-4 text-xs text-gray-400 flex items-center justify-between flex-wrap gap-3">
          <div className="space-y-1">
            <span>
              Sign in with your Google Account to push/import directly via the Sheets API for <strong className="text-gray-200">{activeDb.domain}</strong>{activeSheetId ? ` (ID: ${activeSheetId.slice(0, 14)}...)` : ''}.
            </span>
            {activeDb.gasUrl && (
              <p className="text-[11px] text-blue-300">
                GAS Web App URL configured for {activeDb.domain} — you can push directly without OAuth sign-in.
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {activeDb.gasUrl && (
              <button
                type="button"
                onClick={handlePushViaGas}
                disabled={isSyncing}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Push via GAS</span>
              </button>
            )}
            <button
              onClick={handleSignIn}
              disabled={isAuthenticating}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium text-xs transition-colors cursor-pointer"
            >
              Authenticate with Google
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Dialog Modal */}
      {confirmModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#161618] border border-white/10 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h4 className="text-base font-semibold text-white flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-amber-400" />
              <span>{confirmModal.title}</span>
            </h4>
            <p className="text-xs text-gray-300 leading-relaxed">
              {confirmModal.description}
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-300 text-xs font-medium transition-colors cursor-pointer border border-white/5"
              >
                Cancel
              </button>
              <button
                onClick={confirmModal.action}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors cursor-pointer shadow-md"
              >
                {confirmModal.confirmText}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
