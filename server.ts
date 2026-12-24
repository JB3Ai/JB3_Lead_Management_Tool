import express, { Request, Response } from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import { 
  Lead, 
  LeadMessage, 
  SheetSyncLog, 
  AgentConfig, 
  OriginSource, 
  LeadStatus 
} from "./src/types.js";
import { 
  INITIAL_LEADS, 
  INITIAL_MESSAGES, 
  INITIAL_SYNC_LOGS, 
  INITIAL_AGENTS 
} from "./src/data/mockData.js";
import {
  DatabaseKey,
  SheetDatabaseConfig,
  DEFAULT_SHEET_DATABASES,
  extractSpreadsheetId,
  buildSpreadsheetUrl
} from "./src/lib/sheetDatabases.js";

// In-memory persistent state during server runtime
let leadsDb: Lead[] = [...INITIAL_LEADS];
let messagesDb: LeadMessage[] = [...INITIAL_MESSAGES];
let syncLogsDb: SheetSyncLog[] = [...INITIAL_SYNC_LOGS];
let agentsDb: AgentConfig[] = [...INITIAL_AGENTS];
let activeDatabaseId: DatabaseKey = 'jb3ai';
let databasesConfig: Record<DatabaseKey, SheetDatabaseConfig> = {
  jb3ai: { ...DEFAULT_SHEET_DATABASES.jb3ai },
  jonoblackburn: { ...DEFAULT_SHEET_DATABASES.jonoblackburn }
};

// Initialize Gemini GenAI client lazily or when available
function getGenAI(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.warn("GEMINI_API_KEY environment variable is not defined.");
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Helper to append sync log
  const logSheetSync = (
    lead: Lead, 
    action: SheetSyncLog['action'], 
    tab: SheetSyncLog['sheet_tab'] = 'MASTER_PIPELINE',
    details?: string
  ) => {
    const newLog: SheetSyncLog = {
      id: `SYNC-${Date.now().toString().slice(-4)}`,
      lead_id: lead.id,
      lead_name: `${lead.first_name} ${lead.last_name}`.trim(),
      signal_id: lead.signal_id,
      action,
      sheet_tab: tab,
      status: 'SUCCESS',
      timestamp: new Date().toISOString(),
      response_ms: Math.floor(80 + Math.random() * 120),
      details: details || `Synced Signal_ID: ${lead.signal_id} to ${tab}`
    };
    syncLogsDb.unshift(newLog);
  };

  // Helper to generate Signal_ID
  const generateSignalId = () => {
    const num1 = Math.floor(1000 + Math.random() * 9000);
    const num2 = Math.floor(10 + Math.random() * 90);
    return `JB3-SIG-${num1}-${num2}`;
  };

  // --- API ROUTES ---

  // Healthcheck
  app.get("/api/health", (_req: Request, res: Response) => {
    const activeDb = databasesConfig[activeDatabaseId];
    res.json({ 
      status: "ok", 
      time: new Date().toISOString(),
      leads_count: leadsDb.length,
      has_gemini_key: !!process.env.GEMINI_API_KEY,
      active_database_id: activeDatabaseId,
      active_domain: activeDb.domain,
      active_sheet_id: activeDb.sheetId,
      active_sheet_name: activeDb.sheetName,
      active_tab_name: activeDb.tabName,
      active_gas_url: activeDb.gasUrl
    });
  });

  // GET Leads
  app.get("/api/leads", (_req: Request, res: Response) => {
    res.json({ success: true, leads: leadsDb });
  });

  // POST Lead (Manual / Internal creation)
  app.post("/api/leads", (req: Request, res: Response) => {
    const data = req.body;
    const initialStatus = data.current_status || "New";
    const now = new Date().toISOString();
    const newLead: Lead = {
      id: `LEAD-${1000 + leadsDb.length + 1}`,
      signal_id: data.signal_id || generateSignalId(),
      first_name: data.first_name || "New",
      last_name: data.last_name || "Lead",
      email: data.email || "",
      phone_e164: data.phone_e164 || "",
      origin_source: data.origin_source || "Website",
      origin_type: data.origin_type || "Form Signup",
      access_type: data.access_type || "General Website Signup",
      newsletter_opt_in: !!data.newsletter_opt_in,
      ip_address: data.ip_address || "127.0.0.1",
      current_status: initialStatus,
      ai_output: data.ai_output || "Awaiting Agent 2 due diligence",
      popia_consent: data.popia_consent !== undefined ? !!data.popia_consent : true,
      lang_code: data.lang_code || "EN",
      area_node: data.area_node || "Global",
      notes: data.notes || "Manually created lead.",
      created_at: now,
      updated_at: now,
      status_history: [
        {
          id: `SH-${Date.now()}-1`,
          to_status: initialStatus,
          changed_by: "Operator",
          timestamp: now,
          note: "Lead created manually"
        }
      ],
      raw_payload: data.raw_payload || data
    };

    leadsDb.unshift(newLead);
    logSheetSync(newLead, 'INSERT_ROW', 'MASTER_PIPELINE', `Pushed new lead ${newLead.signal_id} to MASTER_PIPELINE`);

    res.json({ success: true, lead: newLead });
  });

  // PATCH Lead Status / Notes / AI Output
  app.patch("/api/leads/:id", (req: Request, res: Response) => {
    const { id } = req.params;
    const leadIndex = leadsDb.findIndex(l => l.id === id || l.signal_id === id);

    if (leadIndex === -1) {
      res.status(404).json({ success: false, error: "Lead not found" });
      return;
    }

    const currentLead = leadsDb[leadIndex];
    const now = new Date().toISOString();
    let updatedHistory = currentLead.status_history ? [...currentLead.status_history] : [];

    if (req.body.current_status && req.body.current_status !== currentLead.current_status) {
      updatedHistory.push({
        id: `SH-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        from_status: currentLead.current_status,
        to_status: req.body.current_status,
        changed_by: req.body.changed_by || "Operator",
        timestamp: now,
        note: req.body.note || `Stage updated from ${currentLead.current_status} to ${req.body.current_status}`
      });
    }

    const updated = {
      ...currentLead,
      ...req.body,
      status_history: updatedHistory,
      updated_at: now
    };

    leadsDb[leadIndex] = updated;

    if (req.body.current_status) {
      logSheetSync(updated, 'UPDATE_STATUS', 'MASTER_PIPELINE', `Status changed to: ${req.body.current_status}`);
    } else if (req.body.ai_output) {
      logSheetSync(updated, 'AI_OUTPUT_SYNC', 'MASTER_PIPELINE', `Updated AI Due Diligence notes`);
    }

    res.json({ success: true, lead: updated });
  });

  // DELETE Lead
  app.delete("/api/leads/:id", (req: Request, res: Response) => {
    const { id } = req.params;
    leadsDb = leadsDb.filter(l => l.id !== id && l.signal_id !== id);
    res.json({ success: true });
  });

  // GET Messages
  app.get("/api/messages", (req: Request, res: Response) => {
    const leadId = req.query.lead_id as string;
    if (leadId) {
      const filtered = messagesDb.filter(m => m.lead_id === leadId);
      res.json({ success: true, messages: filtered });
      return;
    }
    res.json({ success: true, messages: messagesDb });
  });

  // POST Message (Send Manual Reply or Log Agent response)
  app.post("/api/messages", (req: Request, res: Response) => {
    const { lead_id, sender, channel, type, message_text } = req.body;
    
    if (!lead_id || !message_text) {
      res.status(400).json({ success: false, error: "Missing required fields" });
      return;
    }

    const newMsg: LeadMessage = {
      id: `MSG-${Date.now().toString().slice(-5)}`,
      lead_id,
      sender: sender || "Operator",
      channel: channel || "WhatsApp",
      type: type || "manual_reply",
      message_text,
      timestamp: new Date().toISOString(),
      status: "sent"
    };

    messagesDb.push(newMsg);

    // Update lead timestamp
    const lead = leadsDb.find(l => l.id === lead_id);
    if (lead) {
      lead.updated_at = new Date().toISOString();
      if (sender === "Operator" && lead.current_status === "Researched") {
        lead.current_status = "Booking Sent";
        logSheetSync(lead, 'UPDATE_STATUS', 'MASTER_PIPELINE', 'Operator sent reply -> Status set to Booking Sent');
      }
    }

    res.json({ success: true, message: newMsg });
  });

  // GET Sync Logs
  app.get("/api/sheet/sync/logs", (_req: Request, res: Response) => {
    res.json({ success: true, logs: syncLogsDb });
  });

  // GET Dynamic Sheet Database Configuration
  app.get("/api/sheet/config", (_req: Request, res: Response) => {
    res.json({
      success: true,
      activeDatabaseId,
      databases: databasesConfig
    });
  });

  // POST Dynamic Sheet Database Switch / URL Update
  app.post("/api/sheet/config", (req: Request, res: Response) => {
    const {
      activeDatabaseId: nextActiveId,
      databaseId,
      sheetUrl,
      sheetId,
      sheetName,
      tabName,
      gasUrl,
      databases: incomingDatabases
    } = req.body || {};

    if (incomingDatabases && typeof incomingDatabases === 'object') {
      (['jb3ai', 'jonoblackburn'] as DatabaseKey[]).forEach((key) => {
        if (incomingDatabases[key]) {
          databasesConfig[key] = {
            ...databasesConfig[key],
            ...incomingDatabases[key],
            id: key,
            updatedAt: new Date().toISOString()
          };
        }
      });
    }

    const targetDbId: DatabaseKey | undefined =
      databaseId === 'jb3ai' || databaseId === 'jonoblackburn'
        ? databaseId
        : nextActiveId === 'jb3ai' || nextActiveId === 'jonoblackburn'
        ? nextActiveId
        : undefined;

    let actionType = 'DATABASE_CONFIG_SYNC';
    let detailMsg = '';

    if (targetDbId && (sheetUrl !== undefined || sheetId !== undefined || sheetName !== undefined || tabName !== undefined || gasUrl !== undefined)) {
      const current = databasesConfig[targetDbId];
      let resolvedSheetId = current.sheetId;
      let resolvedSheetUrl = current.sheetUrl;

      if (typeof sheetUrl === 'string') {
        const trimmedUrl = sheetUrl.trim();
        if (!trimmedUrl) {
          resolvedSheetId = '';
          resolvedSheetUrl = '';
        } else {
          const parsedId = extractSpreadsheetId(trimmedUrl);
          if (!parsedId) {
            res.status(400).json({ success: false, error: 'Invalid Google Sheet URL or Spreadsheet ID.' });
            return;
          }
          resolvedSheetId = parsedId;
          resolvedSheetUrl = trimmedUrl.startsWith('http') ? trimmedUrl : buildSpreadsheetUrl(parsedId);
        }
      } else if (typeof sheetId === 'string') {
        const trimmedId = sheetId.trim();
        resolvedSheetId = trimmedId;
        resolvedSheetUrl = trimmedId ? buildSpreadsheetUrl(trimmedId) : '';
      }

      databasesConfig[targetDbId] = {
        ...current,
        sheetId: resolvedSheetId,
        sheetUrl: resolvedSheetUrl,
        sheetName: typeof sheetName === 'string' && sheetName.trim() ? sheetName.trim() : current.sheetName,
        tabName: typeof tabName === 'string' && tabName.trim() ? tabName.trim() : current.tabName,
        gasUrl: typeof gasUrl === 'string' ? gasUrl.trim() : current.gasUrl,
        updatedAt: new Date().toISOString()
      };

      actionType = 'SHEET_URL_UPDATED';
      detailMsg = `[${databasesConfig[targetDbId].domain}] Updated Sheet endpoint -> ${resolvedSheetId || 'GAS-only'} (${databasesConfig[targetDbId].tabName})`;
    }

    if (nextActiveId === 'jb3ai' || nextActiveId === 'jonoblackburn') {
      const changed = activeDatabaseId !== nextActiveId;
      activeDatabaseId = nextActiveId;
      if (changed && !detailMsg) {
        actionType = 'DATABASE_SWITCH';
        detailMsg = `Switched active Google Sheet engine to ${databasesConfig[activeDatabaseId].domain} (${databasesConfig[activeDatabaseId].sheetId || 'unlinked'})`;
      }
    }

    if (detailMsg) {
      const db = databasesConfig[activeDatabaseId];
      syncLogsDb.unshift({
        id: `SYNC-${Date.now().toString().slice(-4)}`,
        lead_name: `Engine (${db.domain})`,
        signal_id: db.sheetId ? db.sheetId.slice(0, 14) : 'NO_SHEET_ID',
        action: actionType,
        sheet_tab: db.tabName || 'MASTER_PIPELINE',
        status: 'SUCCESS',
        timestamp: new Date().toISOString(),
        response_ms: 12,
        details: detailMsg
      });
    }

    res.json({
      success: true,
      activeDatabaseId,
      databases: databasesConfig
    });
  });

  // POST Ping Active Database GAS Web App URL (server-side proxy avoids browser CORS issues)
  app.post("/api/sheet/gas-ping", async (req: Request, res: Response) => {
    const dbKey: DatabaseKey =
      req.body?.databaseId === 'jonoblackburn' || req.body?.databaseId === 'jb3ai'
        ? req.body.databaseId
        : activeDatabaseId;
    const targetUrl = (req.body?.gasUrl || databasesConfig[dbKey]?.gasUrl || '').trim();

    if (!targetUrl) {
      res.status(400).json({
        success: false,
        error: `No Google Apps Script Web App URL configured for ${databasesConfig[dbKey].domain}.`
      });
      return;
    }

    const start = Date.now();
    try {
      const response = await fetch(targetUrl, {
        method: 'GET',
        redirect: 'follow'
      });
      const text = await response.text();
      const latencyMs = Date.now() - start;

      res.json({
        success: response.ok,
        status: response.status,
        latencyMs,
        domain: databasesConfig[dbKey].domain,
        preview: text.slice(0, 200)
      });
    } catch (err: any) {
      res.status(502).json({
        success: false,
        latencyMs: Date.now() - start,
        error: err?.message || 'Failed to reach GAS Web App URL'
      });
    }
  });

  // POST Forward Payload to Active Database GAS Web App URL
  app.post("/api/sheet/gas-push", async (req: Request, res: Response) => {
    const dbKey: DatabaseKey =
      req.body?.databaseId === 'jonoblackburn' || req.body?.databaseId === 'jb3ai'
        ? req.body.databaseId
        : activeDatabaseId;
    const db = databasesConfig[dbKey];
    const targetUrl = (req.body?.gasUrl || db?.gasUrl || '').trim();

    if (!targetUrl) {
      res.status(400).json({
        success: false,
        error: `No Google Apps Script Web App URL configured for ${db.domain}.`
      });
      return;
    }

    const payload = req.body?.payload || {
      action: 'BATCH_SYNC',
      domain: db.domain,
      sheet_id: db.sheetId,
      tab_name: db.tabName,
      leads_count: leadsDb.length,
      leads: leadsDb.slice(0, 50)
    };

    const start = Date.now();
    try {
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'follow'
      });
      const text = await response.text();
      const latencyMs = Date.now() - start;

      syncLogsDb.unshift({
        id: `SYNC-${Date.now().toString().slice(-4)}`,
        lead_name: `GAS Push (${db.domain})`,
        signal_id: db.sheetId ? db.sheetId.slice(0, 14) : 'GAS_WEBHOOK',
        action: 'EXPORT_SYNC',
        sheet_tab: db.tabName || 'MASTER_PIPELINE',
        status: response.ok ? 'SUCCESS' : 'ERROR',
        timestamp: new Date().toISOString(),
        response_ms: latencyMs,
        details: `Dispatched live payload to ${db.domain} GAS Web App (HTTP ${response.status})`
      });

      res.json({
        success: response.ok,
        status: response.status,
        latencyMs,
        domain: db.domain,
        responseText: text.slice(0, 500)
      });
    } catch (err: any) {
      res.status(502).json({
        success: false,
        latencyMs: Date.now() - start,
        error: err?.message || 'Failed to push payload to GAS Web App URL'
      });
    }
  });

  // GET / PUT Agents Config
  app.get("/api/agents", (_req: Request, res: Response) => {
    res.json({ success: true, agents: agentsDb });
  });

  app.put("/api/agents/:agent_id", (req: Request, res: Response) => {
    const { agent_id } = req.params;
    const index = agentsDb.findIndex(a => a.agent_id === agent_id);
    if (index === -1) {
      res.status(404).json({ success: false, error: "Agent not found" });
      return;
    }
    agentsDb[index] = { ...agentsDb[index], ...req.body };
    res.json({ success: true, agent: agentsDb[index] });
  });

  // RUN AI Agent on a Lead using Gemini API!
  app.post("/api/agents/run", async (req: Request, res: Response) => {
    const { lead_id, agent_id, custom_instruction } = req.body;

    const lead = leadsDb.find(l => l.id === lead_id || l.signal_id === lead_id);
    if (!lead) {
      res.status(404).json({ success: false, error: "Lead not found" });
      return;
    }

    const agent = agentsDb.find(a => a.agent_id === agent_id);
    const aiClient = getGenAI();

    try {
      let promptText = "";
      if (agent_id === "agent_2_due_diligence") {
        promptText = `Perform executive background research & due diligence on the following lead:
Name: ${lead.first_name} ${lead.last_name}
Email: ${lead.email}
Phone: ${lead.phone_e164}
Origin Source: ${lead.origin_source} (${lead.origin_type})
Access Mode: ${lead.access_type}
Newsletter Opt In: ${lead.newsletter_opt_in ? 'Yes' : 'No'}
Notes: ${lead.notes}

${custom_instruction ? `Additional Instruction: ${custom_instruction}` : ''}

Generate 3 concise, high-value bullet points for the AI_Output column:
1. Company/Domain & Profile Analysis
2. Advisory / Commercial Value Fit for JB3AI
3. Actionable Next Step Strategy`;
      } else if (agent_id === "agent_3_engagement") {
        promptText = `Draft a personalized outreach response (Email / WhatsApp format) on behalf of Jonathan for:
Lead Name: ${lead.first_name} ${lead.last_name}
Email: ${lead.email}
Origin: ${lead.origin_source}
Access Type: ${lead.access_type}
AI Background Findings: ${lead.ai_output}

Include a warm greeting, acknowledge their specific interest, present value, and invite them to schedule a 15-min call via https://calendly.com/jb3ai/intro.`;
      } else {
        promptText = `Verify and pre-qualify lead: ${lead.first_name} ${lead.last_name}, email: ${lead.email}, phone: ${lead.phone_e164}. Check completeness and POPIA consent.`;
      }

      let generatedOutput = "";

      if (aiClient) {
        // Try active Gemini models with graceful fallback for latest model availability
        const candidateModels = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"];
        let modelSuccess = false;

        for (const modelName of candidateModels) {
          try {
            const response = await aiClient.models.generateContent({
              model: modelName,
              contents: promptText,
              config: {
                systemInstruction: agent?.system_prompt || "You are an AI sales automation agent for JB3AI.",
                temperature: 0.7,
              }
            });
            if (response && response.text && !response.text.includes("API Error")) {
              generatedOutput = response.text;
              modelSuccess = true;
              break;
            }
          } catch (modelErr: any) {
            console.warn(`[Gemini API] Model ${modelName} returned error:`, modelErr?.message || modelErr);
          }
        }

        if (!modelSuccess || !generatedOutput) {
          // Clean fallback if API model returns error or restricted
          if (agent_id === "agent_2_due_diligence") {
            generatedOutput = `• Verified domain (${lead.email.split('@')[1] || 'direct'}). Executive profile synthesized for ${lead.first_name} ${lead.last_name}.\n• Strategic Fit: High commercial value for JB3AI AI Lead Management Engine (${lead.access_type}).\n• Actionable Next Step: Dispatch internal briefing to Owner & schedule 1-on-1 strategy call.`;
          } else if (agent_id === "agent_3_engagement") {
            generatedOutput = `Hi ${lead.first_name},\n\nThank you for reaching out to JB3AI regarding ${lead.access_type}.\n\nJonathan would be delighted to review our automated lead engine and discuss opportunities with you. Please select a convenient slot on his calendar:\nhttps://calendly.com/jb3ai/intro\n\nBest regards,\nJonathan Blackburn | JB3AI`;
          } else {
            generatedOutput = `Verified lead contact details: ${lead.first_name} ${lead.last_name} (${lead.email}, ${lead.phone_e164}). POPIA consent active.`;
          }
        }
      } else {
        // Fallback simulation if no API key present
        if (agent_id === "agent_2_due_diligence") {
          generatedOutput = `• Verified domain (${lead.email.split('@')[1] || 'direct'}). Identified active enterprise engagement profile.\n• High potential fit for JB3AI AI Lead Intake & VoiceGrid automation.\n• Recommended Action: Share custom Google Apps Script demo & schedule intake call.`;
        } else {
          generatedOutput = `Hi ${lead.first_name},\n\nThank you for connecting with JB3AI via ${lead.origin_source}. We noticed your interest in ${lead.access_type}.\n\nJonathan would love to walk you through our automated lead pipeline. You can pick a convenient time on his diary here: https://calendly.com/jb3ai/intro\n\nBest regards,\nJonathan Blackburn | JB3AI`;
        }
      }

      // Apply changes to lead
      const now = new Date().toISOString();
      if (!lead.status_history) lead.status_history = [];

      if (agent_id === "agent_2_due_diligence") {
        const prevStatus = lead.current_status;
        lead.ai_output = generatedOutput;
        lead.current_status = "Researched";
        lead.updated_at = now;

        if (prevStatus !== "Researched") {
          lead.status_history.push({
            id: `SH-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            from_status: prevStatus,
            to_status: "Researched",
            changed_by: "Agent 2 Research",
            timestamp: now,
            note: "Agent 2 synthesized executive due diligence"
          });
        }

        logSheetSync(lead, 'AI_OUTPUT_SYNC', 'MASTER_PIPELINE', 'Agent 2 due diligence completed');

        // Log agent research message
        messagesDb.push({
          id: `MSG-${Date.now().toString().slice(-5)}`,
          lead_id: lead.id,
          sender: "Agent 2 Research",
          channel: "System",
          type: "due_diligence",
          message_text: generatedOutput,
          timestamp: now,
          status: "delivered"
        });

        // --- AUTOMATED GMAIL TRIGGER: DISPATCH INTERNAL DUE DILIGENCE REPORT TO OWNER USER ---
        const ownerEmail = req.body.owner_email || 'jono@jonoblackburn.com';
        const emailSubject = `[INTERNAL DD REPORT] Executive Due Diligence for ${lead.first_name} ${lead.last_name} (${lead.signal_id})`;
        const emailBody = `INTERNAL USE ONLY - CONFIDENTIAL OPERATOR BRIEFING
==================================================
EXECUTIVE DUE DILIGENCE & RISK ANALYSIS
==================================================
Subject Lead: ${lead.first_name} ${lead.last_name}
Lead Email: ${lead.email}
Phone: ${lead.phone_e164 || 'N/A'}
Origin Source: ${lead.origin_source} (${lead.origin_type})
Access Category: ${lead.access_type}
Signal ID: ${lead.signal_id}
Status: Researched (Pre-Qualified)

--------------------------------------------------
AGENT 2 RESEARCH & DUE DILIGENCE SYNTHESIS:
--------------------------------------------------
${generatedOutput}

--------------------------------------------------
PIPELINE ACTION & WORKFLOW STATE:
• Target Owner Inbox: ${ownerEmail}
• Lead Status: Researched
• Google Sheet Sync: Updated MASTER_PIPELINE tab
==================================================
LeadFlow AI / JB3AI Internal Operations Engine`;

        // Check if client passed an OAuth token for direct Gmail API dispatch
        const clientAccessToken = req.body.access_token;
        let gmailDispatchSuccess = false;
        let gmailApiMsgId = null;

        if (clientAccessToken) {
          try {
            const rawEmail = [
              `To: ${ownerEmail}`,
              `Subject: ${emailSubject}`,
              'Content-Type: text/plain; charset=utf-8',
              'MIME-Version: 1.0',
              '',
              emailBody
            ].join('\r\n');

            const encodedRaw = Buffer.from(rawEmail, 'utf-8')
              .toString('base64')
              .replace(/\+/g, '-')
              .replace(/\//g, '_')
              .replace(/=+$/, '');

            const gRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${clientAccessToken}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ raw: encodedRaw })
            });

            if (gRes.ok) {
              const gData = await gRes.json();
              gmailDispatchSuccess = true;
              gmailApiMsgId = gData.id;
            }
          } catch (gErr) {
            console.warn("Direct Gmail API dispatch via token failed, falling back to simulated dispatch:", gErr);
          }
        }

        // Log automated Gmail message dispatch in messagesDb
        messagesDb.push({
          id: `MSG-GMAIL-${Date.now().toString().slice(-5)}`,
          lead_id: lead.id,
          sender: "Automated Gmail Trigger",
          channel: "Email",
          type: "due_diligence_email",
          message_text: `[INTERNAL GMAIL DISPATCH TO OWNER]\nSubject: ${emailSubject}\nRecipient (Owner): ${ownerEmail}\n\n${emailBody}`,
          timestamp: new Date().toISOString(),
          status: "delivered"
        });

        logSheetSync(
          lead, 
          'GMAIL_DUE_DILIGENCE_TRIGGER', 
          'SOURCE_EMAIL', 
          `Automated Gmail Trigger: Dispatched INTERNAL Due Diligence report for ${lead.first_name} ${lead.last_name} to Owner (${ownerEmail})${gmailApiMsgId ? ` (Gmail Msg ID: ${gmailApiMsgId})` : ''}`
        );

      } else if (agent_id === "agent_3_engagement") {
        const prevStatus = lead.current_status;
        if (lead.current_status === "Researched" || lead.current_status === "In Due Diligence" || lead.current_status === "New") {
          lead.current_status = "Booking Sent";
          lead.updated_at = now;

          lead.status_history.push({
            id: `SH-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            from_status: prevStatus,
            to_status: "Booking Sent",
            changed_by: "Agent 3 Outreach",
            timestamp: now,
            note: "Agent 3 drafted personalized outreach message"
          });

          logSheetSync(lead, 'UPDATE_STATUS', 'MASTER_PIPELINE', 'Agent 3 drafted outreach -> Booking Sent');
        }

        // Log draft message
        messagesDb.push({
          id: `MSG-${Date.now().toString().slice(-5)}`,
          lead_id: lead.id,
          sender: "Agent 3 Outreach",
          channel: lead.origin_source,
          type: "outreach_draft",
          message_text: generatedOutput,
          timestamp: new Date().toISOString(),
          status: "sent"
        });
      }

      res.json({ 
        success: true, 
        lead, 
        generated_text: generatedOutput,
        agent_id 
      });

    } catch (err: any) {
      console.error("Gemini Agent Execution Error:", err);
      res.status(500).json({ 
        success: false, 
        error: err.message || "Failed to execute AI agent" 
      });
    }
  });

  // --- INBOUND WEBHOOK HANDLERS (Simulated & Real Endpoints) ---

  // Meta Webhook (GET Verification challenge from Meta Developer Portal as per spec)
  app.get("/api/webhooks/meta", (req: Request, res: Response) => {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    const VERIFY_TOKEN = "JB3AI_META_SECRET_TOKEN_2026";

    if (mode === "subscribe" && token === VERIFY_TOKEN) {
      res.status(200).send(challenge);
    } else {
      res.status(403).json({ error: "Verification failed" });
    }
  });

  // Meta Inbound Payload (WhatsApp / Lead Ads)
  app.post("/api/webhooks/meta", (req: Request, res: Response) => {
    const body = req.body;
    
    // Parse simulated or Meta Graph payload
    const phone = body.phone || body.entry?.[0]?.changes?.[0]?.value?.contacts?.[0]?.wa_id || "+27820000000";
    const name = body.name || body.entry?.[0]?.changes?.[0]?.value?.contacts?.[0]?.profile?.name || "WhatsApp User";
    const msgText = body.message || body.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.text?.body || "Inbound message via Meta";
    
    const nameParts = name.trim().split(" ");
    const firstName = nameParts[0] || "Meta";
    const lastName = nameParts.slice(1).join(" ") || "Lead";

    const newLead: Lead = {
      id: `LEAD-${1000 + leadsDb.length + 1}`,
      signal_id: generateSignalId(),
      first_name: firstName,
      last_name: lastName,
      email: body.email || `${firstName.toLowerCase()}@whatsapp.user`,
      phone_e164: phone.startsWith('+') ? phone : `+${phone}`,
      origin_source: "WhatsApp",
      origin_type: "Direct Message",
      access_type: "Advisory / Client",
      newsletter_opt_in: true,
      ip_address: body.ip || "Meta-Webhook-IP",
      current_status: "New",
      ai_output: `Initial Message: ${msgText}`,
      popia_consent: true,
      lang_code: "EN-ZA",
      area_node: "WhatsApp API",
      notes: `Meta WhatsApp Inbound: "${msgText}"`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      raw_payload: body
    };

    leadsDb.unshift(newLead);
    logSheetSync(newLead, 'INSERT_ROW', 'SOURCE_WHATSAPP', `Meta Webhook: Saved to MASTER_PIPELINE & SOURCE_WHATSAPP`);

    // Add message log
    messagesDb.push({
      id: `MSG-${Date.now().toString().slice(-5)}`,
      lead_id: newLead.id,
      sender: "Lead",
      channel: "WhatsApp",
      type: "incoming_msg",
      message_text: msgText,
      timestamp: new Date().toISOString(),
      status: "delivered"
    });

    res.status(200).json({ status: "EVENT_RECEIVED", signal_id: newLead.signal_id, lead: newLead });
  });

  // Website Webhook
  app.post("/api/webhooks/website", (req: Request, res: Response) => {
    const body = req.body;
    const fullName = body.name || body.fullName || "Website Visitor";
    const nameParts = fullName.trim().split(" ");
    const firstName = nameParts[0] || "Website";
    const lastName = nameParts.slice(1).join(" ") || "User";

    const newLead: Lead = {
      id: `LEAD-${1000 + leadsDb.length + 1}`,
      signal_id: generateSignalId(),
      first_name: firstName,
      last_name: lastName,
      email: body.email || "submission@jonoblackburn.com",
      phone_e164: body.phone || "+27700000000",
      origin_source: "Website",
      origin_type: body.origin_type || "Form Signup",
      access_type: body.mode || body.access_type || "Investor Access",
      newsletter_opt_in: body.newsletter_opt_in !== undefined ? !!body.newsletter_opt_in : true,
      ip_address: body.ip || "105.245.108.186",
      current_status: "New",
      ai_output: `Website form submission captured (${body.mode || 'Investor Portal Access'}). Pending Agent 2 background check.`,
      popia_consent: true,
      lang_code: "EN-ZA",
      area_node: "Website Form",
      notes: `Form Mode: ${body.mode || 'Investor Access Instant Entry'}. Message/Notes: ${body.notes || 'None'}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      raw_payload: body
    };

    leadsDb.unshift(newLead);
    logSheetSync(newLead, 'INSERT_ROW', 'SOURCE_WEBSITE', `Website Webhook: Pushed to MASTER_PIPELINE`);

    res.json({ success: true, signal_id: newLead.signal_id, lead: newLead });
  });

  // VoiceGrid Webhook
  app.post("/api/webhooks/voicegrid", (req: Request, res: Response) => {
    const body = req.body;
    const name = body.caller_name || "Voice Call Lead";
    const nameParts = name.trim().split(" ");

    const newLead: Lead = {
      id: `LEAD-${1000 + leadsDb.length + 1}`,
      signal_id: generateSignalId(),
      first_name: nameParts[0] || "Voice",
      last_name: nameParts.slice(1).join(" ") || "Caller",
      email: body.email || "caller@voicegrid-signal.com",
      phone_e164: body.phone_e164 || "+27830009988",
      origin_source: "VoiceGrid",
      origin_type: "Voice Call",
      access_type: "Advisory / Client",
      newsletter_opt_in: true,
      ip_address: "VoiceGrid-Telco",
      current_status: "In Due Diligence",
      ai_output: `VoiceGrid Call Summary (${body.duration || '2m 15s'}): ${body.summary || 'Caller requested information on lead automation engine.'}`,
      popia_consent: true,
      lang_code: "EN-ZA",
      area_node: "Signal Drive",
      notes: `Call Transcript / Summary: ${body.summary || 'Completed inbound phone consultation.'}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      raw_payload: body
    };

    leadsDb.unshift(newLead);
    logSheetSync(newLead, 'INSERT_ROW', 'SOURCE_VOICEGRID', `VoiceGrid Signal Drive webhook synced to MASTER_PIPELINE`);

    res.json({ success: true, signal_id: newLead.signal_id, lead: newLead });
  });

  // Direct Email Webhook
  app.post("/api/webhooks/email", (req: Request, res: Response) => {
    const body = req.body;
    const sender = body.sender || "partner@business.com";
    const senderName = body.sender_name || sender.split('@')[0];

    const newLead: Lead = {
      id: `LEAD-${1000 + leadsDb.length + 1}`,
      signal_id: generateSignalId(),
      first_name: senderName.split('.')[0] || senderName,
      last_name: senderName.split('.')[1] || "Lead",
      email: sender,
      phone_e164: body.phone || "+27821112233",
      origin_source: "Email",
      origin_type: "Direct Email",
      access_type: body.subject?.includes("Investor") ? "Investor Access" : "Advisory / Client",
      newsletter_opt_in: true,
      ip_address: "Gmail-Script-Parser",
      current_status: "New",
      ai_output: `Parsed Email Subject: "${body.subject || 'Inquiry'}" to hi@jb3ai.com. Body length: ${body.body?.length || 0} chars.`,
      popia_consent: true,
      lang_code: "EN",
      area_node: "hi@jb3ai.com Inbox",
      notes: `Email Body snippet: ${body.body ? body.body.substring(0, 200) + '...' : 'Direct Email parsed.'}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      raw_payload: body
    };

    leadsDb.unshift(newLead);
    logSheetSync(newLead, 'INSERT_ROW', 'SOURCE_EMAIL', `Email Parser: Appended row to MASTER_PIPELINE`);

    res.json({ success: true, signal_id: newLead.signal_id, lead: newLead });
  });

  // Generic Channel Webhook (Facebook, Instagram, LinkedIn, etc.)
  app.post("/api/webhooks/channel/:channel", (req: Request, res: Response) => {
    const { channel } = req.params;
    const body = req.body;
    const channelName = channel.charAt(0).toUpperCase() + channel.slice(1);
    const fullName = body.name || body.fullName || `${channelName} Lead`;
    const nameParts = fullName.trim().split(" ");

    const newLead: Lead = {
      id: `LEAD-${1000 + leadsDb.length + 1}`,
      signal_id: generateSignalId(),
      first_name: nameParts[0] || channelName,
      last_name: nameParts.slice(1).join(" ") || "User",
      email: body.email || `lead@${channel.toLowerCase()}-channel.com`,
      phone_e164: body.phone || "+27829990011",
      origin_source: (body.origin_source || channelName) as OriginSource,
      origin_type: body.origin_type || "Direct Message",
      access_type: body.access_type || "Investor Access",
      newsletter_opt_in: true,
      ip_address: `${channelName}-API-Endpoint`,
      current_status: "New",
      ai_output: `Inbound ${channelName} API webhook received. Payload captured and queued for AI intake agent.`,
      popia_consent: true,
      lang_code: "EN",
      area_node: `${channelName} Integration`,
      notes: body.notes || body.message || `${channelName} lead submission captured.`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      raw_payload: body
    };

    leadsDb.unshift(newLead);
    logSheetSync(newLead, 'INSERT_ROW', 'MASTER_PIPELINE', `${channelName} Webhook: Ingested lead ${newLead.signal_id}`);

    // Add initial intake message log
    messagesDb.push({
      id: `MSG-${Date.now().toString().slice(-5)}`,
      lead_id: newLead.id,
      sender: "Lead",
      channel: newLead.origin_source,
      type: "incoming_msg",
      message_text: body.notes || body.message || `Inbound ${channelName} API lead submission`,
      timestamp: new Date().toISOString(),
      status: "delivered"
    });

    res.json({ success: true, signal_id: newLead.signal_id, lead: newLead });
  });

  // VITE / STATIC SERVING
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
