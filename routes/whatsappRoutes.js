const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");

// Storage for sent logs
const LOGS_FILE = path.join(__dirname, "../data/whatsapp-logs.json");

// Ensure data folder exists
const dataDir = path.join(__dirname, "../data");
if (!fs.existsSync(dataDir)) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (e) {}
}

function loadLogs() {
  try {
    if (fs.existsSync(LOGS_FILE)) {
      return JSON.parse(fs.readFileSync(LOGS_FILE, "utf8"));
    }
  } catch (err) {
    console.error("Error loading WhatsApp logs:", err.message);
  }
  return [];
}

function saveLogs(logs) {
  try {
    // Keep most recent 200 logs
    const trimmed = logs.slice(-200);
    fs.writeFileSync(LOGS_FILE, JSON.stringify(trimmed, null, 2), "utf8");
  } catch (err) {
    console.error("Error saving WhatsApp logs:", err.message);
  }
}

/**
 * In-code Registry of Meta-Approved WhatsApp Templates (via Wamosy Intermediate)
 */
const WHATSAPP_TEMPLATES = [
  {
    template_id: "66",
    name: "attendance_success_ut",
    title: "Attendance Marked Successfully",
    category: "Utility",
    language: "English (US)",
    meta_status: "Approved",
    body: "Dear {{1}}, Your attendance has been successfully recorded. Date: {{2}} Punch Time: {{3}} Status: {{4}} Thank you, HR Department",
    params_json: "[\"Employee Name\",\"03 Dec 2026\",\"09:15 AM\",\"Check-In (Present)\"]",
    params_count: 4,
    sample_params: ["Employee Name", "03 Dec 2026", "09:15 AM", "Check-In (Present)"],
    description: "Automatically notifies employees on WhatsApp whenever their attendance is registered in the database."
  },
  {
    template_id: "65",
    name: "late_arrival_notification_ut",
    title: "Late Arrival Notification",
    category: "Utility",
    language: "English (US)",
    meta_status: "Approved",
    body: "Dear {{1}}, Your check-in time on {{2}} was {{3}}, which is later than your scheduled shift start time of {{4}}. Please check your attendance details in the HRMS App. Regards, HR Department",
    params_json: "[\"Employee Name\",\"03 Dec 2026\",\"09:42 AM\",\"09:00 AM\"]",
    params_count: 4,
    sample_params: ["Employee Name", "03 Dec 2026", "09:42 AM", "09:00 AM"],
    description: "Automatically notifies employees on WhatsApp when their check-in time is later than their scheduled shift start time."
  },
  {
    template_id: "64",
    name: "missed_punch_ut",
    title: "Missed Punch Notification",
    category: "Utility",
    language: "English (US)",
    meta_status: "Approved",
    body: "Dear {{1}}, Our attendance system shows that your {{2}} punch is missing for {{3}}. Please submit a missed-punch regularization request through the HRMS Mobile App. Regards, HR Department",
    params_json: "[\"Employee Name\",\"Check-Out\",\"03 Dec 2026\"]",
    params_count: 3,
    sample_params: ["Employee Name", "Check-Out", "03 Dec 2026"],
    description: "Automatically notifies employees on WhatsApp when a Check-In or Check-Out punch is missing so they can submit a regularization request."
  },
  {
    template_id: "45",
    name: "testing",
    title: "Testing Template",
    category: "Utility",
    language: "English (US)",
    meta_status: "Approved",
    body: "hi how are u..?",
    params_json: "[]",
    params_count: 0,
    sample_params: [],
    description: "Active test message template for verification."
  },
  {
    template_id: "44",
    name: "atte",
    title: "Previous Test Template",
    category: "Utility",
    language: "English (US)",
    meta_status: "Approved",
    body: "this is test",
    params_json: "[]",
    params_count: 0,
    sample_params: [],
    description: "Previous test message template."
  },
  {
    template_id: "attendance_report",
    name: "attendance_daily_summary",
    title: "Daily Attendance Report",
    category: "Utility",
    language: "English (US)",
    meta_status: "Planned / In Review",
    body: "Hi {{1}}, your attendance for {{2}} is marked as {{3}}. Punch In: {{4}}, Punch Out: {{5}}. Total Duration: {{6}} hrs.",
    params_json: "[\"Customer Name\",\"19-Nov-2026\",\"Present\",\"09:00 AM\",\"06:15 PM\",\"9.2\"]",
    params_count: 6,
    sample_params: ["Customer Name", "19-Nov-2026", "Present", "09:00 AM", "06:15 PM", "9.2"],
    description: "Sends daily attendance punch times and presence status directly to employee WhatsApp."
  },
  {
    template_id: "leave_status",
    name: "leave_request_update",
    title: "Leave Status Update",
    category: "Utility",
    language: "English (US)",
    meta_status: "Planned / In Review",
    body: "Hello {{1}}, your leave application for {{2}} to {{3}} has been {{4}} by {{5}}.",
    params_json: "[\"Customer Name\",\"20-Nov-2026\",\"21-Nov-2026\",\"Approved\",\"HR Manager\"]",
    params_count: 5,
    sample_params: ["Customer Name", "20-Nov-2026", "21-Nov-2026", "Approved", "HR Manager"],
    description: "Instant notification when an employee's leave or permission request is acted upon."
  },
  {
    template_id: "monthly_salary_alert",
    name: "salary_payslip_issued",
    title: "Monthly Salary Slip Alert",
    category: "Utility",
    language: "English (US)",
    meta_status: "Planned / In Review",
    body: "Hi {{1}}, your salary payslip for {{2}} is ready. Net Salary: ₹{{3}}. Paid Days: {{4}}. Login to SwiftHR to view details.",
    params_json: "[\"Customer Name\",\"October 2026\",\"45,000\",\"26\"]",
    params_count: 4,
    sample_params: ["Customer Name", "October 2026", "45,000", "26"],
    description: "Notifies employees when monthly payroll has been finalized and payslip is issued."
  }
];

/**
 * Normalizes phone numbers to standard format (with country code e.g. 91XXXXXXXXXX)
 */
function cleanPhone(raw) {
  if (!raw) return "";
  let digits = String(raw).replace(/\D/g, "");
  // Strip single leading zero on 11-digit domestic mobile numbers (e.g. 09876543210)
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  // If 10 digits (standard Indian mobile), prepend 91
  if (digits.length === 10) {
    digits = "91" + digits;
  }
  return digits;
}

/**
 * Automatically extracts the API key from the single WHATSAPP_API_URL if present
 * E.g. https://wamosy.com/admin-php/a188c5128fbf4fd93025bc28ceda4adef4cc6c2f57d6bb9d1/sent-message
 */
function extractApiKey(url) {
  if (!url) return "";
  const match = url.match(/(?:\/a|\/)([a-zA-Z0-9_-]{10,})\/sent-message/i);
  if (match) return match[1];
  const queryMatch = url.match(/[?&]api_key=([^&]+)/i);
  if (queryMatch) return queryMatch[1];
  return "";
}

/**
 * Sanitizes template parameter values per Meta WhatsApp Cloud API rules:
 * no newlines/tabs, max 1 consecutive space, and non-empty string.
 */
function sanitizeTemplateParam(val) {
  const cleaned = String(val ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || "-";
}

// ============================================================================
// Rate-Limited WhatsApp Batch Queue (Default: 10 messages per 5 seconds)
// Overcomes Meta throughput / burst rate limits (130429 / 131056)
// ============================================================================
const WHATSAPP_BATCH_SIZE = Math.max(1, parseInt(process.env.WHATSAPP_BATCH_SIZE || "10", 10) || 10);
const WHATSAPP_BATCH_INTERVAL_MS = Math.max(1000, parseInt(process.env.WHATSAPP_BATCH_INTERVAL_MS || "5000", 10) || 5000);
const WHATSAPP_PER_RECIPIENT_GAP_MS = Math.max(1000, parseInt(process.env.WHATSAPP_PER_RECIPIENT_GAP_MS || "5000", 10) || 5000);

const whatsappQueue = [];
const lastSentToPhoneAt = new Map();
let isProcessingWhatsAppQueue = false;
let sentInCurrentBatch = 0;
let batchWindowStartedAt = 0;
let totalQueuedDispatched = 0;
let totalBatchesCompleted = 0;
let queueNextResumeAt = 0;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getWhatsAppQueueStatus() {
  return {
    batchSize: WHATSAPP_BATCH_SIZE,
    intervalMs: WHATSAPP_BATCH_INTERVAL_MS,
    perRecipientGapMs: WHATSAPP_PER_RECIPIENT_GAP_MS,
    pendingCount: whatsappQueue.length,
    isProcessing: isProcessingWhatsAppQueue,
    sentInCurrentBatch,
    totalDispatched: totalQueuedDispatched,
    totalBatchesCompleted,
    nextBatchInMs: queueNextResumeAt > Date.now() ? queueNextResumeAt - Date.now() : 0,
  };
}

/**
 * Selects up to `maxCount` ready jobs from the queue with unique recipient phones
 * whose recipient hasn't been messaged within WHATSAPP_PER_RECIPIENT_GAP_MS.
 */
function pickNextEligibleBatch(maxCount) {
  const now = Date.now();
  const batch = [];
  const phonesInBatch = new Set();
  let shortestWaitMs = Infinity;

  let i = 0;
  while (i < whatsappQueue.length && batch.length < maxCount) {
    const job = whatsappQueue[i];
    if (phonesInBatch.has(job.phone)) {
      i++;
      continue;
    }
    const lastTs = lastSentToPhoneAt.get(job.phone) || 0;
    const elapsed = now - lastTs;
    if (elapsed >= WHATSAPP_PER_RECIPIENT_GAP_MS) {
      whatsappQueue.splice(i, 1);
      phonesInBatch.add(job.phone);
      batch.push(job);
    } else {
      const remaining = WHATSAPP_PER_RECIPIENT_GAP_MS - elapsed;
      if (remaining < shortestWaitMs) shortestWaitMs = remaining;
      i++;
    }
  }

  return {
    batch,
    waitMs: Number.isFinite(shortestWaitMs) ? shortestWaitMs : 500,
  };
}

async function processWhatsAppQueue() {
  if (isProcessingWhatsAppQueue) return;
  isProcessingWhatsAppQueue = true;

  try {
    while (whatsappQueue.length > 0) {
      // If 10 messages have already been sent in the current window, enforce the full 5-second interval before the next 10
      if (sentInCurrentBatch >= WHATSAPP_BATCH_SIZE) {
        totalBatchesCompleted++;
        const waitMs = WHATSAPP_BATCH_INTERVAL_MS;
        queueNextResumeAt = Date.now() + waitMs;
        console.log(
          `[WhatsApp Queue] Batch #${totalBatchesCompleted} (${sentInCurrentBatch} msgs) finished. Waiting ${(waitMs / 1000).toFixed(1)}s before next batch (${whatsappQueue.length} remaining in queue)...`
        );
        await sleepMs(waitMs);
        queueNextResumeAt = 0;
        sentInCurrentBatch = 0;
        batchWindowStartedAt = 0;
        continue;
      }

      // Reset partial batch window if >5s passed since a previous small (<10) batch
      if (batchWindowStartedAt > 0 && Date.now() - batchWindowStartedAt >= WHATSAPP_BATCH_INTERVAL_MS) {
        sentInCurrentBatch = 0;
        batchWindowStartedAt = 0;
      }

      const slotsAvailable = Math.max(1, WHATSAPP_BATCH_SIZE - sentInCurrentBatch);
      const { batch, waitMs } = pickNextEligibleBatch(slotsAvailable);

      if (batch.length === 0) {
        // Remaining queued items belong to phones messaged <5s ago; wait until earliest is eligible
        const delay = Math.min(Math.max(waitMs, 250), WHATSAPP_PER_RECIPIENT_GAP_MS);
        queueNextResumeAt = Date.now() + delay;
        await sleepMs(delay);
        queueNextResumeAt = 0;
        continue;
      }

      if (sentInCurrentBatch === 0) {
        batchWindowStartedAt = Date.now();
      }

      const dispatchNow = Date.now();
      for (const job of batch) {
        lastSentToPhoneAt.set(job.phone, dispatchNow);
      }

      // Prune stale phone timestamps occasionally
      if (lastSentToPhoneAt.size > 1000) {
        const pruneCutoff = dispatchNow - WHATSAPP_PER_RECIPIENT_GAP_MS * 10;
        for (const [ph, ts] of lastSentToPhoneAt.entries()) {
          if (ts < pruneCutoff) lastSentToPhoneAt.delete(ph);
        }
      }

      // Dispatch this batch (up to 10 unique-recipient messages)
      let batchSuccess = 0;
      let batchFailed = 0;
      await Promise.all(
        batch.map(async (job) => {
          try {
            const result = await dispatchWhatsAppMessageImmediate(job.options);
            totalQueuedDispatched++;
            if (result?.success) batchSuccess++;
            else batchFailed++;
            job.resolve(result);
          } catch (err) {
            batchFailed++;
            job.reject(err);
          }
        })
      );

      sentInCurrentBatch += batch.length;

      if (batch.length > 1 || whatsappQueue.length > 0) {
        console.log(
          `[WhatsApp Queue] Dispatched ${batch.length} msg(s) (${batchSuccess} ok, ${batchFailed} failed) | Batch count: ${sentInCurrentBatch}/${WHATSAPP_BATCH_SIZE} | Queued: ${whatsappQueue.length}`
        );
      }

      // If more messages are waiting and this batch filled the 10-message quota (or only same-phone follow-ups remain),
      // the loop top immediately enforces the 5-second interval before the next 10.
    }
  } finally {
    queueNextResumeAt = 0;
    isProcessingWhatsAppQueue = false;
    // Safety restart if new items arrived right as loop exited
    if (whatsappQueue.length > 0) {
      setImmediate(() => processWhatsAppQueue());
    }
  }
}

/**
 * Queued Common WhatsApp Dispatcher Function (Rate-Limited: 10 messages per 5 seconds)
 * Reusable from all backend modules (attendance notifications, late alerts, missed punches, bulk sends).
 */
function sendWhatsAppMessage(options) {
  const normalizedPhone = cleanPhone(options?.recipientPhone);
  if (!normalizedPhone) {
    return Promise.reject(new Error("Recipient phone number is missing or invalid"));
  }

  return new Promise((resolve, reject) => {
    whatsappQueue.push({
      options: { ...options, recipientPhone: normalizedPhone },
      phone: normalizedPhone,
      enqueuedAt: Date.now(),
      resolve,
      reject,
    });
    processWhatsAppQueue();
  });
}

/**
 * Low-level HTTP Dispatcher to Wamosy / Meta WhatsApp Gateway (invoked by the batch queue worker)
 */
async function dispatchWhatsAppMessageImmediate({ templateId, recipientPhone, recipientName, params, apiKey }) {
  const configuredUrl = (process.env.WHATSAPP_API_URL || "https://wamosy.com/admin-php/aYOUR_API_KEY/sent-message").trim();
  const effectiveApiKey = (apiKey || process.env.WHATSAPP_API_KEY || extractApiKey(configuredUrl) || "").trim();
  const normalizedPhone = cleanPhone(recipientPhone);

  if (!normalizedPhone) {
    throw new Error("Recipient phone number is missing or invalid");
  }

  // Format & sanitize params_json
  let paramsJsonStr = "[]";
  if (typeof params === "string") {
    try {
      const parsedArr = JSON.parse(params);
      if (Array.isArray(parsedArr)) {
        paramsJsonStr = JSON.stringify(parsedArr.map(sanitizeTemplateParam));
      } else {
        paramsJsonStr = params;
      }
    } catch (_) {
      paramsJsonStr = params;
    }
  } else if (Array.isArray(params)) {
    paramsJsonStr = JSON.stringify(params.map(sanitizeTemplateParam));
  }

  // template_id as integer if numeric per specification
  const numericTemplateId = !isNaN(Number(templateId)) ? Number(templateId) : templateId;

  const payload = {
    template_id: numericTemplateId,
    recipient_phone: String(normalizedPhone),
    recipient_name: recipientName ? String(recipientName) : "Customer Name",
    params_json: paramsJsonStr,
  };

  if (effectiveApiKey) {
    payload.api_key = effectiveApiKey;
    payload.apikey = effectiveApiKey;
    payload.key = effectiveApiKey;
  }

  const headers = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/plain, */*",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  };

  if (effectiveApiKey) {
    headers["api-key"] = effectiveApiKey;
    headers["apikey"] = effectiveApiKey;
    headers["x-api-key"] = effectiveApiKey;
    headers["Authorization"] = `Bearer ${effectiveApiKey}`;
  }

  // Build candidate endpoints to gracefully handle provider URL rewriting
  const candidateUrls = [];
  if (configuredUrl.includes("YOUR_API_KEY") && effectiveApiKey) {
    candidateUrls.push(configuredUrl.replace("YOUR_API_KEY", effectiveApiKey));
  } else {
    candidateUrls.push(configuredUrl);
  }

  if (effectiveApiKey) {
    const slug = effectiveApiKey.startsWith("a") ? effectiveApiKey : `a${effectiveApiKey}`;
    candidateUrls.push(`https://wamosy.com/${slug}/sent-message`);
    candidateUrls.push(`https://wamosy.com/api/sent-message`);
    candidateUrls.push(`https://wamosy.com/api/sent-message?api_key=${encodeURIComponent(effectiveApiKey)}`);
    candidateUrls.push(`https://wamosy.com/a5/sent-message`);
    candidateUrls.push(`https://wamosy.com/a5/sent-message?api_key=${encodeURIComponent(effectiveApiKey)}`);
    candidateUrls.push(`https://wamosy.com/admin-php/${slug}/sent-message`);
  }

  const uniqueUrls = Array.from(new Set(candidateUrls.map((u) => u.trim())));

  let finalResponse = null;
  let finalResponseData = null;
  let finalTargetUrl = uniqueUrls[0];
  let bestApiResponse = null;
  let lastAttempt = null;

  for (const url of uniqueUrls) {
    console.log(`[WhatsApp API] Dispatching attempt to ${url}:`, JSON.stringify(payload));
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      const text = await res.text();
      let data;
      let isJson = true;
      try {
        data = JSON.parse(text);
      } catch (e) {
        data = { raw: text };
        isJson = false;
      }

      lastAttempt = { url, res, data, isJson };

      // Prefer genuine JSON responses from the provider over HTML redirects
      if (isJson && data && typeof data === "object") {
        bestApiResponse = { url, res, data };
        if (data.response === "success" || data.status === "sent") {
          break; // Stop immediately on success!
        }
      }
    } catch (err) {
      console.warn(`[WhatsApp API] Error reaching ${url}:`, err.message);
    }
  }

  // Always use the genuine JSON response if one was returned
  const chosen = bestApiResponse || lastAttempt;
  if (chosen) {
    finalResponse = chosen.res;
    finalResponseData = chosen.data;
    finalTargetUrl = chosen.url;
  }

  const isHtml =
    finalResponseData &&
    typeof finalResponseData.raw === "string" &&
    finalResponseData.raw.includes("<html");

  const isError =
    isHtml ||
    !finalResponse ||
    !finalResponse.ok ||
    (finalResponseData && (
      finalResponseData.response === "error" ||
      finalResponseData.status === "failed" ||
      finalResponseData.success === false ||
      (typeof finalResponseData.code === "string" && finalResponseData.code.includes("alert-danger"))
    ));

  let cleanErrMsg = "WhatsApp message delivery failed";
  if (isHtml) {
    cleanErrMsg = "Gateway endpoint redirected to login page. Please verify API Key in backend/.env.";
  } else if (finalResponseData) {
    if (finalResponseData.message && finalResponseData.error) {
      cleanErrMsg = `${finalResponseData.message}: ${finalResponseData.error}`;
    } else if (finalResponseData.message) {
      cleanErrMsg = finalResponseData.message;
    } else if (finalResponseData.error) {
      cleanErrMsg = finalResponseData.error;
    } else if (typeof finalResponseData.code === "string") {
      cleanErrMsg = finalResponseData.code.replace(/<[^>]*>/g, "").trim() || "Invalid or inactive API key";
    }
    if (finalResponseData.error_code) {
      cleanErrMsg += ` (Code: ${finalResponseData.error_code})`;
    }
  }

  const logEntry = {
    id: `wa-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    endpoint: finalTargetUrl,
    template_id: payload.template_id,
    recipient_phone: payload.recipient_phone,
    recipient_name: payload.recipient_name,
    params_json: payload.params_json,
    status: isError ? "failed" : "sent",
    httpStatus: finalResponse ? finalResponse.status : 500,
    response: finalResponseData,
    error: isError ? cleanErrMsg : null,
  };

  const currentLogs = loadLogs();
  currentLogs.push(logEntry);
  saveLogs(currentLogs);

  if (isError) {
    return {
      success: false,
      error: cleanErrMsg,
      data: finalResponseData,
      log: logEntry,
    };
  }

  return {
    success: true,
    data: finalResponseData,
    log: logEntry,
  };
}

// In-memory deduplication cache for automatic attendance WhatsApp notifications
const recentAttendanceWaCache = new Map();
const ATTENDANCE_WA_DEDUP_MS = 2 * 60 * 1000; // 2 minutes cooldown for identical punch event
const ATTENDANCE_TEMPLATE_ID = process.env.WHATSAPP_ATTENDANCE_TEMPLATE_ID || "66";

function formatAttendanceDateForWhatsApp(dateInput) {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!dateInput) {
    const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const d = String(nowIst.getUTCDate()).padStart(2, "0");
    const m = MONTHS[nowIst.getUTCMonth()];
    const y = nowIst.getUTCFullYear();
    return `${d} ${m} ${y}`;
  }
  const str = String(dateInput).trim();
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const year = isoMatch[1];
    const monthIdx = Math.max(0, Math.min(11, parseInt(isoMatch[2], 10) - 1));
    const day = isoMatch[3];
    return `${day} ${MONTHS[monthIdx]} ${year}`;
  }
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    const d = String(parsed.getDate()).padStart(2, "0");
    const m = MONTHS[parsed.getMonth()];
    const y = parsed.getFullYear();
    return `${d} ${m} ${y}`;
  }
  return str;
}

function formatAttendanceTimeForWhatsApp(timeInput) {
  if (!timeInput || String(timeInput).trim() === "" || String(timeInput).trim() === "--:--") {
    const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    let h = nowIst.getUTCHours();
    const m = String(nowIst.getUTCMinutes()).padStart(2, "0");
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${String(h).padStart(2, "0")}:${m} ${ampm}`;
  }
  const raw = String(timeInput).trim();
  // Already has AM / PM
  if (/(am|pm)/i.test(raw)) {
    return raw.toUpperCase().replace(/\s+/g, " ");
  }
  // 24-hour HH:mm or HH:mm:ss
  const match = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (match) {
    let h = parseInt(match[1], 10);
    const m = match[2];
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${String(h).padStart(2, "0")}:${m} ${ampm}`;
  }
  return raw;
}

function formatAttendanceStatusForWhatsApp(rawStatus, punchEvent) {
  const s = String(rawStatus || "present").trim().toLowerCase();
  let statusLabel = "Present";
  if (s === "late") statusLabel = "Late";
  else if (s === "half_day" || s === "halfday" || s === "half day") statusLabel = "Half Day";
  else if (s === "wfh" || s === "work_from_home") statusLabel = "Work From Home";
  else if (s === "on_duty" || s === "od") statusLabel = "On Duty";
  else if (s === "comp_off" || s === "compoff") statusLabel = "Comp-Off";
  else if (s === "rest_day" || s === "rest_day_work") statusLabel = "Rest Day Work";
  else if (s === "leave") statusLabel = "On Leave";
  else if (s === "absent") statusLabel = "Absent";
  else if (s === "present") statusLabel = "Present";
  else {
    statusLabel = s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  const ev = String(punchEvent || "").toUpperCase();
  if (ev === "CHECK_IN") return `Check-In (${statusLabel})`;
  if (ev === "CHECK_OUT") return `Check-Out (${statusLabel})`;
  if (ev === "REGULARIZED") return `Regularized (${statusLabel})`;
  return statusLabel;
}

/**
 * Automatic WhatsApp Attendance Confirmation Dispatcher
 * Uses Meta-approved Wamosy template_id "66" (attendance_success_ut):
 *   Dear {{1}}, Your attendance has been successfully recorded.
 *   Date: {{2}} Punch Time: {{3}} Status: {{4}} Thank you, HR Department
 */
async function sendAttendanceWhatsAppNotification({
  tenantId,
  employeeId,
  employeeName,
  recipientPhone,
  date,
  punchTime,
  status,
  punchEvent = "CHECK_IN",
}) {
  try {
    const normalizedPhone = cleanPhone(recipientPhone);
    if (!normalizedPhone || normalizedPhone.length < 10) {
      console.log(`[WhatsApp Attendance] Skipped for ${employeeName || employeeId}: no valid phone number on profile.`);
      return { success: false, skipped: true, reason: "No valid phone number" };
    }

    const empName = String(employeeName || "Employee").trim();
    const formattedDate = formatAttendanceDateForWhatsApp(date);
    const formattedTime = formatAttendanceTimeForWhatsApp(punchTime);
    const formattedStatus = formatAttendanceStatusForWhatsApp(status, punchEvent);

    // Deduplication check so duplicate saves / retries don't double-send
    const dedupKey = `${tenantId || "default"}|${normalizedPhone}|${formattedDate}|${String(punchEvent).toUpperCase()}|${formattedTime}`;
    const now = Date.now();
    const lastSentAt = recentAttendanceWaCache.get(dedupKey);
    if (lastSentAt && now - lastSentAt < ATTENDANCE_WA_DEDUP_MS) {
      console.log(`[WhatsApp Attendance] Duplicate skipped within 2m window for ${empName} (${dedupKey})`);
      return { success: true, skipped: true, duplicate: true };
    }
    recentAttendanceWaCache.set(dedupKey, now);

    // Prune stale cache entries occasionally
    if (recentAttendanceWaCache.size > 500) {
      for (const [k, ts] of recentAttendanceWaCache.entries()) {
        if (now - ts > ATTENDANCE_WA_DEDUP_MS * 5) recentAttendanceWaCache.delete(k);
      }
    }

    const params = [empName, formattedDate, formattedTime, formattedStatus];
    console.log(
      `[WhatsApp Attendance] Auto-sending template #${ATTENDANCE_TEMPLATE_ID} to ${empName} (${normalizedPhone}) | Date: ${formattedDate} | Time: ${formattedTime} | Status: ${formattedStatus}`
    );

    const result = await sendWhatsAppMessage({
      templateId: ATTENDANCE_TEMPLATE_ID,
      recipientPhone: normalizedPhone,
      recipientName: empName,
      params,
    });

    if (result.success) {
      console.log(`[WhatsApp Attendance] ✅ Delivered to ${empName} (${normalizedPhone}) [msg_id=${result.data?.message_id || "ok"}]`);
    } else {
      console.warn(`[WhatsApp Attendance] ⚠️ Failed for ${empName} (${normalizedPhone}): ${result.error}`);
    }

    return result;
  } catch (err) {
    console.warn(`[WhatsApp Attendance] Non-fatal error for ${employeeName || employeeId}:`, err.message);
    return { success: false, error: err.message };
  }
}

// In-memory per-day deduplication cache for Late Arrival WhatsApp alerts
const recentLateArrivalWaCache = new Map();
const LATE_ARRIVAL_WA_DEDUP_MS = 12 * 60 * 60 * 1000; // Once per day per employee
const LATE_ARRIVAL_TEMPLATE_ID = process.env.WHATSAPP_LATE_ARRIVAL_TEMPLATE_ID || "65";

/**
 * Automatic WhatsApp Late Arrival Notification Dispatcher
 * Uses Meta-approved Wamosy template_id "65" (late_arrival_notification_ut):
 *   Dear {{1}}, Your check-in time on {{2}} was {{3}}, which is later than your
 *   scheduled shift start time of {{4}}. Please check your attendance details
 *   in the HRMS App. Regards, HR Department
 */
async function sendLateArrivalWhatsAppNotification({
  tenantId,
  employeeId,
  employeeName,
  recipientPhone,
  date,
  checkInTime,
  shiftStartTime,
}) {
  try {
    const normalizedPhone = cleanPhone(recipientPhone);
    if (!normalizedPhone || normalizedPhone.length < 10) {
      console.log(`[WhatsApp Late Arrival] Skipped for ${employeeName || employeeId}: no valid phone number on profile.`);
      return { success: false, skipped: true, reason: "No valid phone number" };
    }

    const empName = String(employeeName || "Employee").trim();
    const formattedDate = formatAttendanceDateForWhatsApp(date);
    const formattedCheckIn = formatAttendanceTimeForWhatsApp(checkInTime);
    const formattedShiftStart = formatAttendanceTimeForWhatsApp(shiftStartTime || "09:00");

    // Deduplicate once per employee per day so check-outs / edits never re-send late alerts
    const dedupKey = `${tenantId || "default"}|${normalizedPhone}|${formattedDate}|LATE`;
    const now = Date.now();
    const lastSentAt = recentLateArrivalWaCache.get(dedupKey);
    if (lastSentAt && now - lastSentAt < LATE_ARRIVAL_WA_DEDUP_MS) {
      console.log(`[WhatsApp Late Arrival] Duplicate skipped for ${empName} on ${formattedDate}`);
      return { success: true, skipped: true, duplicate: true };
    }
    recentLateArrivalWaCache.set(dedupKey, now);

    if (recentLateArrivalWaCache.size > 500) {
      for (const [k, ts] of recentLateArrivalWaCache.entries()) {
        if (now - ts > LATE_ARRIVAL_WA_DEDUP_MS * 2) recentLateArrivalWaCache.delete(k);
      }
    }

    const params = [empName, formattedDate, formattedCheckIn, formattedShiftStart];
    console.log(
      `[WhatsApp Late Arrival] Auto-sending template #${LATE_ARRIVAL_TEMPLATE_ID} to ${empName} (${normalizedPhone}) | Date: ${formattedDate} | Check-In: ${formattedCheckIn} | Shift Start: ${formattedShiftStart}`
    );

    const result = await sendWhatsAppMessage({
      templateId: LATE_ARRIVAL_TEMPLATE_ID,
      recipientPhone: normalizedPhone,
      recipientName: empName,
      params,
    });

    if (result.success) {
      console.log(`[WhatsApp Late Arrival] ✅ Delivered to ${empName} (${normalizedPhone}) [msg_id=${result.data?.message_id || "ok"}]`);
    } else {
      console.warn(`[WhatsApp Late Arrival] ⚠️ Failed for ${empName} (${normalizedPhone}): ${result.error}`);
    }

    return result;
  } catch (err) {
    console.warn(`[WhatsApp Late Arrival] Non-fatal error for ${employeeName || employeeId}:`, err.message);
    return { success: false, error: err.message };
  }
}

// Persistent + in-memory per-day deduplication store for Missed Punch WhatsApp alerts
const MISSED_PUNCH_SENT_FILE = path.join(__dirname, "../data/missed-punch-wa-sent.json");
const recentMissedPunchWaCache = new Map();
const MISSED_PUNCH_WA_DEDUP_MS = 18 * 60 * 60 * 1000; // Once per day per punch type per employee
const MISSED_PUNCH_TEMPLATE_ID = process.env.WHATSAPP_MISSED_PUNCH_TEMPLATE_ID || "64";

function loadMissedPunchSentMap() {
  try {
    if (fs.existsSync(MISSED_PUNCH_SENT_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MISSED_PUNCH_SENT_FILE, "utf8"));
      if (parsed && typeof parsed === "object") return parsed;
    }
  } catch (err) {
    console.warn("[WhatsApp Missed Punch] Could not read dedup file:", err.message);
  }
  return {};
}

function saveMissedPunchSentMap(mapObj) {
  try {
    const cutoff = Date.now() - 4 * 24 * 60 * 60 * 1000; // Keep last 4 days
    const pruned = {};
    for (const [k, ts] of Object.entries(mapObj)) {
      if (typeof ts === "number" && ts >= cutoff) pruned[k] = ts;
    }
    fs.writeFileSync(MISSED_PUNCH_SENT_FILE, JSON.stringify(pruned, null, 2), "utf8");
  } catch (err) {
    console.warn("[WhatsApp Missed Punch] Could not save dedup file:", err.message);
  }
}

function buildMissedPunchDedupKey(tenantId, recipientPhone, date, missingPunchType) {
  const normalizedPhone = cleanPhone(recipientPhone);
  const rawType = String(missingPunchType || "Check-Out").trim();
  const normalizedPunchType =
    rawType.toLowerCase().includes("in") && !rawType.toLowerCase().includes("out")
      ? "Check-In"
      : rawType.toLowerCase().includes("out")
      ? "Check-Out"
      : rawType;
  const formattedDate = formatAttendanceDateForWhatsApp(date);
  return {
    normalizedPhone,
    normalizedPunchType,
    formattedDate,
    dedupKey: `${tenantId || "default"}|${normalizedPhone}|${formattedDate}|${normalizedPunchType.toUpperCase()}`,
  };
}

function hasMissedPunchWhatsAppBeenSent(tenantId, recipientPhone, date, missingPunchType) {
  const { normalizedPhone, dedupKey } = buildMissedPunchDedupKey(tenantId, recipientPhone, date, missingPunchType);
  if (!normalizedPhone) return false;
  const now = Date.now();
  const memTs = recentMissedPunchWaCache.get(dedupKey);
  if (memTs && now - memTs < MISSED_PUNCH_WA_DEDUP_MS) return true;
  const diskMap = loadMissedPunchSentMap();
  const diskTs = diskMap[dedupKey];
  if (diskTs && now - diskTs < MISSED_PUNCH_WA_DEDUP_MS) {
    recentMissedPunchWaCache.set(dedupKey, diskTs);
    return true;
  }
  return false;
}

/**
 * Automatic WhatsApp Missed Punch Notification Dispatcher
 * Uses Meta-approved Wamosy template_id "64" (missed_punch_ut):
 *   Dear {{1}}, Our attendance system shows that your {{2}} punch is missing for {{3}}.
 *   Please submit a missed-punch regularization request through the HRMS Mobile App.
 *   Regards, HR Department
 */
async function sendMissedPunchWhatsAppNotification({
  tenantId,
  employeeId,
  employeeName,
  recipientPhone,
  missingPunchType = "Check-Out",
  date,
  forceResend = false,
}) {
  try {
    const { normalizedPhone, normalizedPunchType, formattedDate, dedupKey } = buildMissedPunchDedupKey(
      tenantId,
      recipientPhone,
      date,
      missingPunchType
    );

    if (!normalizedPhone || normalizedPhone.length < 10) {
      console.log(`[WhatsApp Missed Punch] Skipped for ${employeeName || employeeId}: no valid phone number on profile.`);
      return { success: false, skipped: true, reason: "No valid phone number" };
    }

    const empName = String(employeeName || "Employee").trim();

    // Persistent + in-memory deduplication once per employee + punch type + date
    if (!forceResend && hasMissedPunchWhatsAppBeenSent(tenantId, normalizedPhone, date, normalizedPunchType)) {
      console.log(`[WhatsApp Missed Punch] Duplicate skipped for ${empName} (${normalizedPunchType} on ${formattedDate})`);
      return { success: true, skipped: true, duplicate: true };
    }

    const now = Date.now();
    recentMissedPunchWaCache.set(dedupKey, now);

    const params = [empName, normalizedPunchType, formattedDate];
    console.log(
      `[WhatsApp Missed Punch] Auto-sending template #${MISSED_PUNCH_TEMPLATE_ID} to ${empName} (${normalizedPhone}) | Missing: ${normalizedPunchType} | Date: ${formattedDate}`
    );

    const result = await sendWhatsAppMessage({
      templateId: MISSED_PUNCH_TEMPLATE_ID,
      recipientPhone: normalizedPhone,
      recipientName: empName,
      params,
    });

    if (result.success) {
      const diskMap = loadMissedPunchSentMap();
      diskMap[dedupKey] = now;
      saveMissedPunchSentMap(diskMap);
      console.log(`[WhatsApp Missed Punch] ✅ Delivered to ${empName} (${normalizedPhone}) [msg_id=${result.data?.message_id || "ok"}]`);
    } else {
      // Allow retry later if delivery failed
      recentMissedPunchWaCache.delete(dedupKey);
      console.warn(`[WhatsApp Missed Punch] ⚠️ Failed for ${empName} (${normalizedPhone}): ${result.error}`);
    }

    return result;
  } catch (err) {
    console.warn(`[WhatsApp Missed Punch] Non-fatal error for ${employeeName || employeeId}:`, err.message);
    return { success: false, error: err.message };
  }
}

/**
 * GET /api/whatsapp/templates
 * Returns the meta-approved templates list with in-code bodies & specs
 */
router.get("/templates", (req, res) => {
  res.json({
    success: true,
    templates: WHATSAPP_TEMPLATES,
    default_test_payload: {
      template_id: "45",
      recipient_phone: "91XXXXXXXXXX",
      recipient_name: "Customer Name",
      params_json: "[]",
      body_preview: "hi how are u..?",
    },
  });
});

/**
 * GET /api/whatsapp/config
 * Returns current API configuration status
 */
router.get("/config", (req, res) => {
  const isConfigured = Boolean(process.env.WHATSAPP_API_URL || process.env.WHATSAPP_API_KEY);
  res.json({
    success: true,
    isConfigured,
  });
});

/**
 * GET /api/whatsapp/logs
 * Returns history of dispatched messages
 */
router.get("/logs", (req, res) => {
  const logs = loadLogs().reverse();
  res.json({ success: true, logs });
});

/**
 * GET /api/whatsapp/queue-status
 * Returns live status of the rate-limited WhatsApp batch queue (10 msgs / 5 sec)
 */
router.get("/queue-status", (req, res) => {
  res.json({
    success: true,
    queue: getWhatsAppQueueStatus(),
  });
});

/**
 * POST /api/whatsapp/send-bulk
 * Enqueues multiple WhatsApp messages into the 10-messages / 5-second rate-limited queue
 */
router.post("/send-bulk", (req, res) => {
  try {
    const { messages, api_key } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ success: false, error: "messages array is required" });
    }

    let queuedCount = 0;
    let skippedCount = 0;

    for (const msg of messages) {
      const phone = cleanPhone(msg.recipient_phone || msg.recipientPhone || msg.phone);
      const tplId = msg.template_id || msg.templateId;
      if (!phone || !tplId) {
        skippedCount++;
        continue;
      }
      queuedCount++;
      sendWhatsAppMessage({
        templateId: tplId,
        recipientPhone: phone,
        recipientName: msg.recipient_name || msg.recipientName || msg.name || "Customer Name",
        params: msg.params_json ?? msg.params ?? [],
        apiKey: msg.api_key || api_key,
      }).catch((err) => console.warn(`[WhatsApp Bulk Queue] Item error (${phone}):`, err.message));
    }

    const status = getWhatsAppQueueStatus();
    const estimatedBatches = Math.ceil(status.pendingCount / WHATSAPP_BATCH_SIZE);
    const estimatedSeconds = Math.max(0, (estimatedBatches - 1) * (WHATSAPP_BATCH_INTERVAL_MS / 1000));

    res.json({
      success: true,
      message: `Queued ${queuedCount} WhatsApp message(s) (${WHATSAPP_BATCH_SIZE} messages per ${WHATSAPP_BATCH_INTERVAL_MS / 1000}s).`,
      queuedCount,
      skippedCount,
      estimatedSeconds,
      queue: status,
    });
  } catch (error) {
    console.error("[WhatsApp Bulk Send Error]:", error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/whatsapp/send
 * Dispatches a WhatsApp message via the configured Wamosy endpoint
 */
router.post("/send", async (req, res) => {
  try {
    const { template_id, recipient_phone, recipient_name, params_json } = req.body;

    if (!template_id) {
      return res.status(400).json({ error: "template_id is required (e.g. '44')" });
    }
    if (!recipient_phone) {
      return res.status(400).json({ error: "recipient_phone is required" });
    }

    const result = await sendWhatsAppMessage({
      templateId: template_id,
      recipientPhone: recipient_phone,
      recipientName: recipient_name,
      params: params_json,
      apiKey: req.body.api_key,
    });

    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error,
        message: result.error,
        result: result.data,
        log: result.log,
      });
    }

    res.json({
      success: true,
      message: "WhatsApp message dispatched successfully",
      result: result.data,
      log: result.log,
    });
  } catch (error) {
    console.error("[WhatsApp Send Error]:", error.message);
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

module.exports = router;
module.exports.sendWhatsAppMessage = sendWhatsAppMessage;
module.exports.sendAttendanceWhatsAppNotification = sendAttendanceWhatsAppNotification;
module.exports.sendLateArrivalWhatsAppNotification = sendLateArrivalWhatsAppNotification;
module.exports.sendMissedPunchWhatsAppNotification = sendMissedPunchWhatsAppNotification;
module.exports.hasMissedPunchWhatsAppBeenSent = hasMissedPunchWhatsAppBeenSent;
module.exports.getWhatsAppQueueStatus = getWhatsAppQueueStatus;
module.exports.WHATSAPP_TEMPLATES = WHATSAPP_TEMPLATES;

