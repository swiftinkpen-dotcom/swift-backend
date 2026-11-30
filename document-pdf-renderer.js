/**
 * Official Document PDF Renderer
 * ------------------------------------------------------------------
 * Server-side PDFKit renderer that mirrors the Admin Portal document
 * preview (DigitalDocumentFullPreview in admin.documentation-alt.tsx):
 *   1. Letterhead (uploaded banner / classic / executive / modern)
 *   2. Centered uppercase title
 *   3. Rich HTML body (bold / italic / underline / lists / images / tables)
 *   4. Annexure table (caption + bordered grid)
 *   5. Signatories ordered by organisational priority + official seal
 *   6. Footer (uploaded banner or confidential notice + page numbers)
 */
const fs = require("fs");
const path = require("path");

// ------------------------------------------------------------------
// Fonts (need a TTF that contains the Indian Rupee glyph U+20B9)
// ------------------------------------------------------------------
const FONT_CANDIDATES = [
  {
    regular: path.join(__dirname, "fonts", "NotoSans-Regular.ttf"),
    bold: path.join(__dirname, "fonts", "NotoSans-Bold.ttf"),
    italic: path.join(__dirname, "fonts", "NotoSans-Italic.ttf"),
    boldItalic: path.join(__dirname, "fonts", "NotoSans-BoldItalic.ttf"),
  },
  {
    regular: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    bold: "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    italic: "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf",
    boldItalic: "/usr/share/fonts/truetype/dejavu/DejaVuSans-BoldOblique.ttf",
  },
  {
    regular: "C:/Windows/Fonts/arial.ttf",
    bold: "C:/Windows/Fonts/arialbd.ttf",
    italic: "C:/Windows/Fonts/ariali.ttf",
    boldItalic: "C:/Windows/Fonts/arialbi.ttf",
  },
];

function registerFonts(doc) {
  for (const c of FONT_CANDIDATES) {
    try {
      if (!fs.existsSync(c.regular) || !fs.existsSync(c.bold)) continue;
      doc.registerFont("Body", c.regular);
      doc.registerFont("Body-Bold", c.bold);
      doc.registerFont("Body-Italic", fs.existsSync(c.italic) ? c.italic : c.regular);
      doc.registerFont("Body-BoldItalic", fs.existsSync(c.boldItalic) ? c.boldItalic : c.bold);
      return { regular: "Body", bold: "Body-Bold", italic: "Body-Italic", boldItalic: "Body-BoldItalic", hasRupee: true };
    } catch (_e) {
      // try next candidate
    }
  }
  return {
    regular: "Helvetica",
    bold: "Helvetica-Bold",
    italic: "Helvetica-Oblique",
    boldItalic: "Helvetica-BoldOblique",
    hasRupee: false,
  };
}

// ------------------------------------------------------------------
// Tag resolution (same keys/format as frontend resolveDocumentTags)
// ------------------------------------------------------------------
function formatINR(num) {
  return `₹ ${Number(num || 0).toLocaleString("en-IN")}`;
}

function resolveOfficialDocTags(template, employee, company, extraVars = {}) {
  if (!template) return "";
  const nowStr = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "long", year: "numeric" });
  const monthly = Number(employee?.salary ?? employee?.fixedSalary ?? employee?.basic ?? 0);
  const annualStr = monthly ? formatINR(monthly * 12) : "₹ 7,50,000";
  const monthlyStr = monthly ? formatINR(monthly) : "₹ 62,500";
  const companyName = company?.name || company?.legalName || employee?.companyName || "SWIFT Technologies Pvt. Ltd.";
  const companyAddress = company?.address || "Tower B, Silicon Heights, OMR, Chennai - 600096";
  const doj = employee?.doj || employee?.joiningDate || "01 Oct 2024";
  const dept = (employee?.department || "General").trim();
  const desig = (employee?.designation || "Staff Member").trim();

  const replacements = {
    "{{employee_name}}": employee?.name || "Employee",
    "{{name}}": employee?.name || "Employee",
    "{{emp_code}}": employee?.empCode || "EMP-1024",
    "{{empCode}}": employee?.empCode || "EMP-1024",
    "{{employee_code}}": employee?.empCode || "EMP-1024",
    "{{designation}}": desig,
    "{{department}}": dept,
    "{{date_of_joining}}": doj,
    "{{doj}}": doj,
    "{{joining_date}}": doj,
    "{{manager_name}}": employee?.reportingManager || employee?.managerName || "Arunachalam S.",
    "{{salary}}": annualStr,
    "{{annualCTC}}": annualStr,
    "{{ctc_annual}}": annualStr,
    "{{gross}}": monthlyStr,
    "{{ctc_monthly}}": monthlyStr,
    "{{employee_email}}": employee?.email || "",
    "{{employee_phone}}": employee?.phone || "",
    "{{employee_address}}": employee?.address || "",
    "{{company_name}}": companyName,
    "{{company}}": companyName,
    "{{company_address}}": companyAddress,
    "{{company_email}}": company?.email || "",
    "{{company_phone}}": company?.phone || "",
    "{{authorized_signatory}}": company?.authorizedSignatory || "Director — Human Capital",
    "{{authorized_signatory_name}}": extraVars["{{authorized_signatory_name}}"] || company?.authorizedSignatory || "Authorized Signatory",
    "{{authorized_signatory_designation}}": extraVars["{{authorized_signatory_designation}}"] || "Authorized Signatory",
    "{{current_date}}": nowStr,
    "{{today}}": nowStr,
    "{{effective_date}}": extraVars.effective_date || nowStr,
    "{{reference_no}}": extraVars.reference_no || `SWIFT/HR/${new Date().getFullYear()}/DOC-0107`,
    ...extraVars,
  };

  let resolved = template;
  for (const [key, val] of Object.entries(replacements)) {
    if (!key.startsWith("{{")) continue;
    resolved = resolved.split(key).join(val == null ? "" : String(val));
  }
  // Strip editor-only buttons
  resolved = resolved.replace(/<button[^>]*>[\s\S]*?<\/button>/gi, "");
  return resolved;
}

function plainTextToHtml(text) {
  if (!text) return "";
  if (/<\/?(p|div|br|strong|b|table|h\d)\b/i.test(text)) return text;
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

// ------------------------------------------------------------------
// Signatories (port of frontend getOrderedSignatories)
// ------------------------------------------------------------------
function isRecipientEmployeeStep(step) {
  const rawRole = (step?.approverRoleOrName || "").toLowerCase().trim();
  const roleType = (step?.roleType || "").toLowerCase().trim();
  if (
    rawRole === "employee" ||
    rawRole === "recipient" ||
    rawRole.startsWith("employee:") ||
    rawRole.includes("recipient") ||
    rawRole.includes("selected employee") ||
    rawRole.includes("all employees")
  ) {
    return true;
  }
  if (step?.category === "employee" && (roleType === "employee" || roleType === "recipient")) {
    return true;
  }
  return false;
}

function getSignatoryRank(roleOrName, category, roleType) {
  const combined = `${roleOrName || ""} ${roleType || ""}`.toLowerCase();
  if (
    combined.trim() === "employee" ||
    combined.includes("recipient") ||
    (roleOrName || "").toLowerCase().startsWith("employee:") ||
    (category === "employee" && (roleType || "").toLowerCase() === "employee")
  ) {
    return 1;
  }
  if (
    combined.includes("founder") ||
    combined.includes("ceo") ||
    combined.includes("md") ||
    combined.includes("director") ||
    combined.includes("signatory") ||
    combined.includes("admin") ||
    combined.includes("president")
  ) {
    return 5;
  }
  if (combined.includes("hr") || combined.includes("human resources") || combined.includes("priya")) return 4;
  if (
    combined.includes("department") ||
    combined.includes("branch") ||
    combined.includes("factory") ||
    combined.includes("finance") ||
    combined.includes("cfo") ||
    combined.includes("hod")
  ) {
    return 3;
  }
  if (combined.includes("lead") || combined.includes("supervisor") || combined.includes("manager")) return 2;
  return 3;
}

function getOrderedSignatories(approvers, employeeName, companyName, assets) {
  const active = (Array.isArray(approvers) ? approvers : []).filter((s) => s && s.requireSignature !== false);
  const slots = active.map((step, idx) => {
    const rawRole = step.approverRoleOrName || step.roleType || "Signatory";
    const isEmp = isRecipientEmployeeStep(step);
    const rank = isEmp ? 1 : getSignatoryRank(rawRole, step.category, step.roleType);

    let image = step.signatureDataUrl || null;
    if (!image && !isEmp) {
      const lower = `${rawRole} ${step.roleType || ""}`.toLowerCase();
      if (lower.includes("hr") || lower.includes("human resources") || lower.includes("priya")) {
        image = assets.hrSignatureDataUrl || null;
      } else if (lower.includes("branch")) {
        image = assets.branchManagerSignatureDataUrl || null;
      } else if (lower.includes("factory")) {
        image = assets.factoryManagerSignatureDataUrl || null;
      } else if (lower.includes("md") || lower.includes("director")) {
        image = assets.mdSignatureDataUrl || assets.authorisedSignatoryDataUrl || null;
      } else if (
        lower.includes("ceo") ||
        lower.includes("super admin") ||
        lower.includes("signatory") ||
        lower.includes("admin") ||
        lower.includes("founder")
      ) {
        image = assets.authorisedSignatoryDataUrl || null;
      }
    }

    let signerName = rawRole;
    let roleTitle = step.roleType || rawRole;
    if (isEmp) {
      if (rawRole.toLowerCase().startsWith("employee:")) {
        signerName = rawRole.replace(/^employee:\s*/i, "").trim() || employeeName || "Employee Signature";
      } else if (rawRole.toLowerCase().includes("selected") || rawRole.toLowerCase().includes("all employees")) {
        signerName = employeeName || rawRole;
      } else {
        signerName = rawRole || employeeName || "Employee Signature";
      }
      roleTitle = "Recipient Acknowledgment";
    } else {
      signerName = rawRole || "Authorized Signatory";
      roleTitle = step.roleType || rawRole;
    }

    return {
      key: step.id || `sig-${idx}`,
      label: isEmp ? "Employee Acceptance" : `For ${companyName || "SWIFT Technologies"}`,
      roleTitle,
      signerName,
      rank: isEmp ? 1 : rank,
      order: step.order ?? idx,
      image,
      isEmployee: isEmp,
    };
  });

  const sorted = slots.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.order - b.order));

  // If multiple non-employee slots share the fallback authorisedSignatoryDataUrl, keep it on the rightmost slot
  // so earlier approvers show their own signature or a sign-off line (matching the 2-column review preview).
  if (assets.authorisedSignatoryDataUrl && sorted.length >= 2) {
    const usingFallback = sorted.filter((s) => !s.isEmployee && s.image === assets.authorisedSignatoryDataUrl);
    if (usingFallback.length > 1) {
      for (let i = 0; i < usingFallback.length - 1; i++) {
        usingFallback[i].image = assets.hrSignatureDataUrl || null;
      }
    }
  }

  return sorted;
}

// ------------------------------------------------------------------
// Image helpers
// ------------------------------------------------------------------
function isSupportedImage(buf) {
  if (!buf || buf.length < 4) return false;
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const jpg = buf[0] === 0xff && buf[1] === 0xd8;
  return png || jpg;
}

function dataUrlToBuffer(val) {
  if (!val || typeof val !== "string") return null;
  const m = val.match(/^data:[^;,]+;base64,(.+)$/);
  if (!m) return null;
  try {
    const buf = Buffer.from(m[1], "base64");
    return isSupportedImage(buf) ? buf : null;
  } catch (_e) {
    return null;
  }
}

async function srcToBuffer(src, s3Fetcher) {
  if (!src) return null;
  if (Buffer.isBuffer(src)) return isSupportedImage(src) ? src : null;
  if (typeof src !== "string") return null;
  if (src.startsWith("data:")) return dataUrlToBuffer(src);
  if (/^https?:\/\//i.test(src)) {
    try {
      if (s3Fetcher && src.includes("amazonaws.com/")) {
        const buf = await s3Fetcher(src);
        if (buf && isSupportedImage(buf)) return buf;
      }
      const r = await fetch(src);
      if (!r.ok) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      return isSupportedImage(buf) ? buf : null;
    } catch (_e) {
      return null;
    }
  }
  return null;
}

/** Draw image scaled to fit (boxW x boxH), aligned inside box. Returns drawn size. */
function drawImageFit(doc, buf, x, y, boxW, boxH, align = "left") {
  try {
    const img = doc.openImage(buf);
    const scale = Math.min(boxW / img.width, boxH / img.height, 1.5);
    const w = img.width * scale;
    const h = img.height * scale;
    let dx = x;
    if (align === "center") dx = x + (boxW - w) / 2;
    else if (align === "right") dx = x + boxW - w;
    doc.image(img, dx, y, { width: w, height: h });
    return { w, h };
  } catch (_e) {
    return null;
  }
}

// ------------------------------------------------------------------
// Mini HTML parser -> blocks (matching Tailwind Preflight preview)
// ------------------------------------------------------------------
const BLOCK_TAGS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "section", "article", "header", "footer", "center"]);

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&rupee;|&#8377;/g, "₹")
    .replace(/&bull;/g, "•")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)));
}

function getAttr(attrs, name) {
  const m = attrs.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? m[2] ?? m[3] ?? m[4] ?? "" : "";
}

function styleProp(style, prop) {
  const m = (style || "").match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i"));
  return m ? m[1].trim() : "";
}

function pxToPt(v) {
  const m = String(v || "").match(/([\d.]+)\s*px/);
  return m ? Number(m[1]) * 0.75 : 0;
}

function fwBold(style) {
  return /bold|[6-9]00/.test(styleProp(style, "font-weight"));
}

function parseHtmlToBlocks(html) {
  const blocks = [];
  let runs = [];
  let meta = {};
  const st = { bold: 0, italic: 0, underline: 0 };
  const spanStack = [];
  const alignStack = [{ tag: "#root", align: "left" }];
  const listStack = [];
  let table = null;
  let row = null;
  let cell = null;
  let tableDepth = 0;
  let skipDepth = 0;

  const curAlign = () => alignStack[alignStack.length - 1].align;

  const flush = () => {
    const cleaned = runs.filter((r) => r.text !== "");
    if (cleaned.length) {
      cleaned[0] = { ...cleaned[0], text: cleaned[0].text.replace(/^[ \t]+/, "") };
      const li = cleaned.length - 1;
      cleaned[li] = { ...cleaned[li], text: cleaned[li].text.replace(/[ \t]+$/, "") };
    }
    const nonEmpty = cleaned.filter((r) => r.text !== "");
    const visible = nonEmpty.some((r) => r.text.replace(/\n/g, "").trim() !== "");
    if (visible) {
      while (nonEmpty.length && nonEmpty[0].text === "\n") nonEmpty.shift();
      while (nonEmpty.length && nonEmpty[nonEmpty.length - 1].text === "\n") nonEmpty.pop();
      blocks.push({
        type: "para",
        runs: nonEmpty,
        align: meta.align || curAlign(),
        fontSizePt: meta.fontSizePt || 0,
        isListItem: !!meta.isListItem,
      });
      meta = {};
    } else if (nonEmpty.some((r) => r.text === "\n") || meta.emptyP) {
      blocks.push({ type: "spacer" });
      meta = {};
    }
    runs = [];
  };

  const re = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const [whole, rawTag, attrs = "", text] = m;
    if (whole.startsWith("<!--")) continue;

    if (text !== undefined) {
      if (skipDepth) continue;
      const t = decodeEntities(text.replace(/\s+/g, " "));
      if (cell) {
        cell.text += t;
        continue;
      }
      if (table) continue;
      if (!t.trim() && runs.length === 0) continue;
      runs.push({ text: t, bold: st.bold > 0, italic: st.italic > 0, underline: st.underline > 0 });
      continue;
    }

    const tag = rawTag.toLowerCase();
    const closing = whole.startsWith("</");
    const selfClosing = /\/\s*>$/.test(whole);

    if (tag === "style" || tag === "script" || tag === "head") {
      if (closing) skipDepth = Math.max(0, skipDepth - 1);
      else if (!selfClosing) skipDepth++;
      continue;
    }
    if (skipDepth) continue;

    // ---------- tables ----------
    if (tag === "table") {
      if (!closing) {
        tableDepth++;
        if (tableDepth === 1) {
          flush();
          table = { rows: [] };
        }
      } else {
        if (tableDepth === 1 && table) {
          if (row && row.cells.length) table.rows.push(row);
          if (table.rows.length) blocks.push({ type: "table", rows: table.rows });
          table = null;
          row = null;
          cell = null;
        }
        tableDepth = Math.max(0, tableDepth - 1);
      }
      continue;
    }
    if (table && tableDepth === 1) {
      if (tag === "tr") {
        if (!closing) row = { cells: [] };
        else if (row) {
          if (row.cells.length) table.rows.push(row);
          row = null;
        }
        continue;
      }
      if (tag === "td" || tag === "th") {
        if (!closing) {
          if (!row) row = { cells: [] };
          cell = { text: "", header: tag === "th" };
        } else if (cell) {
          cell.text = cell.text.replace(/[ \t]+\n/g, "\n").trim();
          row.cells.push(cell);
          cell = null;
        }
        continue;
      }
      if (cell && (tag === "br" || (BLOCK_TAGS.has(tag) && !closing && cell.text.trim()))) {
        cell.text += "\n";
      }
      continue;
    }
    if (table) continue;

    // ---------- inline styles ----------
    if (tag === "b" || tag === "strong") {
      st.bold += closing ? -1 : 1;
      st.bold = Math.max(0, st.bold);
      continue;
    }
    if (tag === "i" || tag === "em") {
      st.italic = Math.max(0, st.italic + (closing ? -1 : 1));
      continue;
    }
    if (tag === "u") {
      st.underline = Math.max(0, st.underline + (closing ? -1 : 1));
      continue;
    }
    if (tag === "span" || tag === "font" || tag === "a") {
      if (closing) {
        const f = spanStack.pop();
        if (f) {
          if (f.bold) st.bold = Math.max(0, st.bold - 1);
          if (f.italic) st.italic = Math.max(0, st.italic - 1);
          if (f.underline) st.underline = Math.max(0, st.underline - 1);
        }
      } else if (!selfClosing) {
        const style = getAttr(attrs, "style");
        const fw = styleProp(style, "font-weight");
        const f = {
          bold: /bold|[6-9]00/.test(fw),
          italic: /italic/.test(styleProp(style, "font-style")),
          underline: /underline/.test(styleProp(style, "text-decoration")),
        };
        if (f.bold) st.bold++;
        if (f.italic) st.italic++;
        if (f.underline) st.underline++;
        spanStack.push(f);
      }
      continue;
    }

    if (tag === "br") {
      runs.push({ text: "\n", bold: false, italic: false, underline: false });
      continue;
    }
    if (tag === "hr") {
      flush();
      blocks.push({ type: "hr" });
      continue;
    }
    if (tag === "img") {
      const src = getAttr(attrs, "src");
      if (src) {
        flush();
        const style = getAttr(attrs, "style");
        blocks.push({
          type: "image",
          src,
          align: curAlign(),
          maxH: pxToPt(styleProp(style, "max-height") || styleProp(style, "height")) || pxToPt(getAttr(attrs, "height") + "px") || 54,
          maxW: pxToPt(styleProp(style, "max-width") || styleProp(style, "width")) || pxToPt(getAttr(attrs, "width") + "px") || 0,
        });
      }
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      flush();
      if (!closing) listStack.push({ type: tag, n: 0 });
      else listStack.pop();
      continue;
    }

    if (BLOCK_TAGS.has(tag)) {
      flush();
      if (!closing) {
        const style = getAttr(attrs, "style");
        const ta = (styleProp(style, "text-align") || getAttr(attrs, "align") || "").toLowerCase();
        const align = tag === "center" ? "center" : ["center", "right", "justify", "left"].includes(ta) ? ta : curAlign();
        alignStack.push({ tag, align });
        meta = {
          ...meta,
          align,
          fontSizePt: pxToPt(styleProp(style, "font-size")) || 0,
          isListItem: tag === "li" || listStack.length > 0,
        };
        if (tag === "p") meta.emptyP = true;
        if (fwBold(style)) {
          st.bold++;
          alignStack[alignStack.length - 1].boldAdded = true;
        }
      } else {
        for (let i = alignStack.length - 1; i > 0; i--) {
          if (alignStack[i].tag === tag) {
            const removed = alignStack.splice(i);
            removed.forEach((r) => {
              if (r.boldAdded) st.bold = Math.max(0, st.bold - 1);
            });
            break;
          }
        }
      }
      continue;
    }
  }
  flush();
  return blocks;
}

// ------------------------------------------------------------------
// Main renderer
// ------------------------------------------------------------------
const COLORS = {
  heading: "#0F172A",
  body: "#334155",
  muted: "#64748B",
  faint: "#94A3B8",
  border: "#E2E8F0",
  tableBorder: "#CBD5E1",
  tableHead: "#F1F5F9",
  tableZebra: "#F8FAFC",
};

/**
 * @param {import('pdfkit')} PDFDocument  PDFKit constructor
 * @param {Writable} out                   stream (express res)
 * @param {object} opts
 */
async function renderOfficialDocumentPdf(PDFDocument, out, opts) {
  const {
    title,
    html,
    letterhead: lh,
    footer: ft,
    assets = {},
    company = {},
    tableData,
    approvers,
    employeeName,
    includeCompanySeal,
    docNumber,
    s3Fetcher,
  } = opts;

  // ---- preload all images ----
  const assetBuf = {};
  const assetKeys = [
    "letterheadDataUrl",
    "logoDataUrl",
    "footerDataUrl",
    "companySealDataUrl",
    "authorisedSignatoryDataUrl",
    "hrSignatureDataUrl",
    "mdSignatureDataUrl",
    "branchManagerSignatureDataUrl",
    "factoryManagerSignatureDataUrl",
  ];
  await Promise.all(
    assetKeys.map(async (k) => {
      assetBuf[k] = await srcToBuffer(assets[k], s3Fetcher);
    })
  );
  const bannerSrc = assets.letterheadDataUrl || lh?.customBannerUrl;
  const footerSrc = assets.footerDataUrl || ft?.customBannerUrl;
  const letterheadImg = assetBuf.letterheadDataUrl || (lh?.customBannerUrl ? await srcToBuffer(lh.customBannerUrl, s3Fetcher) : null);
  const footerImg = assetBuf.footerDataUrl || (ft?.customBannerUrl ? await srcToBuffer(ft.customBannerUrl, s3Fetcher) : null);
  const logoImg = assetBuf.logoDataUrl || (await srcToBuffer(company?.logoDataUrl, s3Fetcher));

  const blocks = parseHtmlToBlocks(html || "");
  await Promise.all(
    blocks.filter((b) => b.type === "image").map(async (b) => {
      b.buf = await srcToBuffer(b.src, s3Fetcher);
    })
  );

  const companyName = lh?.companyName || company?.name || company?.legalName || "Company";
  const signatories = getOrderedSignatories(approvers, employeeName || "Employee Signature", companyName, assetBuf);
  const sealIncluded = includeCompanySeal !== false;

  const footerEnabled = !ft || ft.enabled !== false;
  const footerUsesImage = footerEnabled && (!ft?.style || ft.style === "uploaded") && !!(footerSrc && footerImg);
  const bottomMargin = footerEnabled ? (footerUsesImage ? 76 : 48) : 36;

  const doc = new PDFDocument({
    size: "A4",
    bufferPages: true,
    margins: { top: 34, bottom: bottomMargin, left: 52, right: 52 },
    info: { Title: title || "Official Document", Author: companyName },
  });
  doc.pipe(out);

  const F = registerFonts(doc);
  const txt = (s) => {
    const v = String(s ?? "");
    return F.hasRupee ? v : v.replace(/₹\s?/g, "Rs. ");
  };
  const left = doc.page.margins.left;
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensureSpace = (h) => {
    if (doc.y + h > bottom()) doc.addPage();
  };
  const fontOf = (r) => {
    if (r.bold && r.italic) return F.boldItalic;
    if (r.bold) return F.bold;
    if (r.italic) return F.italic;
    return F.regular;
  };

  // =========================================================
  // 1. LETTERHEAD
  // =========================================================
  if (!lh || lh.enabled !== false) {
    const top = doc.y;
    const useUploadedBanner = (!lh?.style || lh.style === "uploaded") && bannerSrc && letterheadImg;
    if (useUploadedBanner) {
      const d = drawImageFit(doc, letterheadImg, left, top, width, 64, "center");
      doc.y = top + (d ? d.h : 0) + 10;
    } else if (lh?.style === "classic") {
      let y = top;
      if (logoImg) {
        const d = drawImageFit(doc, logoImg, left, y, width, 30, "center");
        y += (d ? d.h : 0) + 4;
      }
      doc.font(F.bold).fontSize(12.5).fillColor(COLORS.heading).text(txt(companyName.toUpperCase()), left, y, { width, align: "center", characterSpacing: 0.8 });
      doc.font(F.regular).fontSize(8).fillColor(COLORS.muted).text(txt(lh?.address || company?.address || ""), { width, align: "center" });
      doc.fillColor(COLORS.faint).text(txt(`Email: ${lh?.email || company?.email || ""} | Web: ${lh?.website || company?.website || ""}`), { width, align: "center" });
      doc.y += 8;
    } else if (lh?.style === "executive") {
      const h = 48;
      doc.save().roundedRect(left, top, width, h, 6).fill("#0F172A").restore();
      let tx = left + 12;
      if (logoImg) {
        doc.save().roundedRect(left + 12, top + 9, 30, 30, 4).fill("#FFFFFF").restore();
        drawImageFit(doc, logoImg, left + 13, top + 10, 28, 28, "center");
        tx = left + 50;
      }
      doc.font(F.bold).fontSize(11).fillColor("#FFFFFF").text(txt(companyName), tx, top + 12, { width: width / 2 });
      doc.font(F.regular).fontSize(7.5).fillColor("#CBD5E1").text(txt(lh?.tagline || "Enterprise Workforce Operations"), tx, top + 27, { width: width / 2 });
      doc.font("Courier").fontSize(7).fillColor(COLORS.faint);
      doc.text(txt(lh?.email || company?.email || ""), left, top + 14, { width: width - 12, align: "right" });
      doc.text(txt(`Ref: ${docNumber || ""}`), left, top + 25, { width: width - 12, align: "right" });
      doc.y = top + h + 10;
    } else {
      // modern
      const textW = logoImg ? width - 50 : width;
      doc.font(F.bold).fontSize(12.5).fillColor(COLORS.heading).text(txt(companyName), left, top, { width: textW });
      doc.font(F.regular).fontSize(8.5).fillColor(COLORS.muted).text(txt(lh?.address || company?.address || ""), { width: textW });
      const contact = [
        `Email: ${lh?.email || company?.email || ""}`,
        `Phone: ${lh?.phone || company?.phone || ""}`,
        lh?.cin ? `CIN: ${lh.cin}` : "",
      ]
        .filter(Boolean)
        .join(" | ");
      doc.fontSize(7.5).text(txt(contact), { width: textW });
      if (logoImg) drawImageFit(doc, logoImg, left + width - 38, top, 38, 38, "right");
      doc.y = Math.max(doc.y, top + 40) + 8;
    }
    doc.save().strokeColor(COLORS.border).lineWidth(0.7).moveTo(left, doc.y).lineTo(left + width, doc.y).stroke().restore();
    doc.y += 14;
  }

  // =========================================================
  // 2. TITLE
  // =========================================================
  doc.font(F.bold).fontSize(11).fillColor(COLORS.heading).text(txt((title || "Official Document").toUpperCase()), left, doc.y, {
    width,
    align: "center",
    characterSpacing: 0.8,
  });
  doc.y += 14;

  // =========================================================
  // 3. BODY
  // =========================================================
  const bodySize = 9.2;
  const drawTable = (rows, caption) => {
    if (!rows || !rows.length) return;
    const ncols = Math.max(...rows.map((r) => r.cells.length));
    if (!ncols) return;
    const weights = ncols === 4 ? [0.35, 0.2, 0.2, 0.25] : Array(ncols).fill(1 / ncols);
    const colWidths = weights.map((w) => width * w);
    const colOffsets = [];
    let accX = left;
    for (const cw of colWidths) {
      colOffsets.push(accX);
      accX += cw;
    }
    const padX = 7;
    const padY = 5.5;
    if (caption) {
      ensureSpace(36);
      doc.font(F.bold).fontSize(9.2).fillColor("#1E293B").text(txt(caption), left, doc.y, { width });
      doc.y += 5;
    }
    rows.forEach((r, ri) => {
      const isHeader = r.header || r.cells.every((c) => c.header);
      doc.font(isHeader ? F.bold : F.regular).fontSize(8.5);
      const heights = r.cells.map((c, ci) => doc.heightOfString(txt(c.text) || " ", { width: (colWidths[ci] || width / ncols) - padX * 2 }));
      const h = Math.max(...heights, 10) + padY * 2;
      if (doc.y + h > bottom()) doc.addPage();
      const y = doc.y;
      if (isHeader) doc.save().rect(left, y, width, h).fill(COLORS.tableHead).restore();
      else if (ri % 2 === 0 && ri > 0) doc.save().rect(left, y, width, h).fill(COLORS.tableZebra).restore();
      for (let ci = 0; ci < ncols; ci++) {
        const x = colOffsets[ci];
        const cw = colWidths[ci];
        doc.save().lineWidth(0.6).strokeColor(COLORS.tableBorder).rect(x, y, cw, h).stroke().restore();
        const c = r.cells[ci];
        if (c) {
          doc.font(isHeader ? F.bold : F.regular).fontSize(8.5).fillColor(isHeader ? "#0F172A" : COLORS.body);
          doc.text(txt(c.text), x + padX, y + padY, { width: cw - padX * 2, align: "left" });
        }
      }
      doc.y = y + h;
    });
    doc.x = left;
    doc.y += 10;
  };

  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    const nextB = blocks[bi + 1];
    if (b.type === "spacer") {
      doc.y += 6;
      continue;
    }
    if (b.type === "hr") {
      ensureSpace(10);
      doc.save().strokeColor(COLORS.border).lineWidth(0.6).moveTo(left, doc.y + 4).lineTo(left + width, doc.y + 4).stroke().restore();
      doc.y += 10;
      continue;
    }
    if (b.type === "image") {
      if (!b.buf) continue;
      const maxW = b.maxW ? Math.min(b.maxW, width) : width;
      const maxH = Math.min(b.maxH || 54, 180);
      ensureSpace(maxH + 6);
      const align = b.align === "right" ? "right" : b.align === "center" ? "center" : "left";
      const boxX = align === "left" ? left : align === "right" ? left + width - maxW : left + (width - maxW) / 2;
      const d = drawImageFit(doc, b.buf, boxX, doc.y, maxW, maxH, align);
      doc.y += (d ? d.h : 0) + 6;
      continue;
    }
    if (b.type === "table") {
      drawTable(b.rows, null);
      continue;
    }
    if (b.type === "para") {
      const size = b.fontSizePt || bodySize;
      ensureSpace(size * 1.6);
      doc.fontSize(size).fillColor(COLORS.body);
      const align = b.align || "left";
      b.runs.forEach((r, i) => {
        const last = i === b.runs.length - 1;
        doc.font(fontOf(r));
        const o = { continued: !last, underline: !!r.underline, width, align, lineGap: 2.5 };
        if (i === 0) doc.text(txt(r.text), left, doc.y, o);
        else doc.text(txt(r.text), o);
      });
      doc.x = left;
      const bothListItems = b.isListItem && nextB && nextB.type === "para" && nextB.isListItem;
      doc.y += bothListItems ? 2 : 6;
    }
  }

  // =========================================================
  // 4. ANNEXURE TABLE
  // =========================================================
  if (tableData && Array.isArray(tableData.rows) && tableData.rows.length) {
    doc.y += 4;
    const rows = [];
    if (Array.isArray(tableData.headers) && tableData.headers.length) {
      rows.push({ header: true, cells: tableData.headers.map((h) => ({ text: String(h ?? ""), header: true })) });
    }
    tableData.rows.forEach((r) => rows.push({ header: false, cells: (r || []).map((c) => ({ text: String(c ?? "") })) }));
    drawTable(rows, tableData.caption || "Annexure");
  }

  // =========================================================
  // 5. SIGNATORIES + OFFICIAL SEAL
  // =========================================================
  if (signatories.length || sealIncluded) {
    const blockH = 98;
    ensureSpace(blockH);
    doc.y += 6;
    doc.save().strokeColor(COLORS.border).lineWidth(0.7).moveTo(left, doc.y).lineTo(left + width, doc.y).stroke().restore();
    const y = doc.y + 18;

    let items;
    if (signatories.length === 2 && sealIncluded) {
      items = [
        { kind: "sig", sig: signatories[0], align: "left" },
        { kind: "seal", align: "center", narrow: true },
        { kind: "sig", sig: signatories[1], align: "right" },
      ];
    } else {
      items = signatories.map((sig, i) => ({
        kind: "sig",
        sig,
        align: signatories.length === 1 || i === 0 ? "left" : i === signatories.length - 1 ? "right" : "center",
      }));
      if (sealIncluded) items.push({ kind: "seal", align: "center", narrow: true });
    }

    const narrowW = 90;
    const narrowCount = items.filter((i) => i.narrow).length;
    const wideCount = items.length - narrowCount;
    const wideW = wideCount ? (width - narrowCount * narrowW) / wideCount : 0;
    let x = left;

    items.forEach((it) => {
      const colW = it.narrow ? (wideCount ? narrowW : width) : wideW;
      if (it.kind === "seal") {
        const sealBox = 44;
        if (assetBuf.companySealDataUrl) {
          drawImageFit(doc, assetBuf.companySealDataUrl, x, y + 4, colW, sealBox, "center");
        } else {
          const cx = x + colW / 2;
          const cy = y + 4 + sealBox / 2;
          doc.save().lineWidth(1.2).dash(2, { space: 2 }).strokeColor("#818CF8").circle(cx, cy, sealBox / 2).stroke().undash().restore();
          doc.font(F.bold).fontSize(6).fillColor("#4338CA").text(txt(companyName.toUpperCase()), cx - sealBox / 2 + 4, cy - 7, { width: sealBox - 8, align: "center" });
          doc.font("Courier").fontSize(5).fillColor("#6366F1").text("OFFICIAL SEAL", cx - sealBox / 2, cy + 5, { width: sealBox, align: "center" });
        }
        doc.font("Courier").fontSize(6.8).fillColor(COLORS.faint).text("Official Seal", x, y + 54, { width: colW, align: "center" });
      } else {
        const s = it.sig;
        doc.font(F.bold).fontSize(8.8).fillColor("#1E293B").text(txt(s.label), x, y, { width: colW, align: it.align });
        const sigTop = y + 14;
        const sigH = 30;
        let drawn = false;
        if (s.image) {
          const buf = Buffer.isBuffer(s.image) ? s.image : dataUrlToBuffer(s.image);
          if (buf) drawn = !!drawImageFit(doc, buf, x, sigTop, colW, sigH - 2, it.align);
        }
        if (!drawn) {
          if (s.isEmployee) {
            doc.font(F.italic).fontSize(7.8).fillColor(COLORS.faint).text("Recipient Sign-off", x, sigTop + 10, { width: colW, align: it.align });
          } else {
            const lineW = 84;
            const lx = it.align === "right" ? x + colW - lineW : it.align === "center" ? x + (colW - lineW) / 2 : x;
            doc.save().lineWidth(0.8).dash(2, { space: 2 }).strokeColor(COLORS.tableBorder).moveTo(lx, sigTop + sigH - 4).lineTo(lx + lineW, sigTop + sigH - 4).stroke().undash().restore();
          }
        }
        doc.font(F.bold).fontSize(8.8).fillColor(COLORS.body).text(txt(s.signerName), x, y + 48, { width: colW, align: it.align });
        doc.font(F.regular).fontSize(7.8).fillColor(COLORS.muted).text(txt(s.roleTitle), x, y + 60, { width: colW, align: it.align });
      }
      x += colW;
    });

    doc.x = left;
    doc.y = y + 74;
  }

  // =========================================================
  // 6. FOOTER (every page)
  // =========================================================
  if (footerEnabled) {
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const savedBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      const lineY = doc.page.height - savedBottom + 8;
      doc.save().strokeColor("#F1F5F9").lineWidth(0.7).moveTo(left, lineY).lineTo(left + width, lineY).stroke().restore();
      if (footerUsesImage) {
        drawImageFit(doc, footerImg, left, lineY + 8, width, savedBottom - 22, "center");
      } else {
        doc.font(F.regular).fontSize(7.5).fillColor(COLORS.faint);
        doc.text(txt(ft?.confidentialText || "STRICTLY CONFIDENTIAL • FOR RECIPIENT USE ONLY"), left, lineY + 8, { width: width - 80, lineBreak: false });
        if (ft?.showPageNumbers !== false) {
          doc.font("Courier").text(`Page ${i - range.start + 1} of ${range.count}`, left, lineY + 8, { width, align: "right", lineBreak: false });
        }
      }
      doc.page.margins.bottom = savedBottom;
    }
  }

  doc.end();
}

module.exports = {
  renderOfficialDocumentPdf,
  resolveOfficialDocTags,
  plainTextToHtml,
  parseHtmlToBlocks,
  getOrderedSignatories,
};
