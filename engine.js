(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HearingPacketEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SAMPLE_RECEIPT_FILES = [
    { name: '2026-06-14_pediatric-eob-4419.pdf', size: 184320, type: 'application/pdf', isSample: true },
    { name: 'oakridge-camp-wk2-receipt.pdf', size: 96410, type: 'application/pdf', isSample: true },
    { name: '2026-07-03_ortho-invoice.jpg', size: 242800, type: 'image/jpeg', isSample: true },
    { name: 'cvs-rx-inhaler-0718.png', size: 118540, type: 'image/png', isSample: true },
    { name: 'fall-soccer-2026-reg.pdf', size: 141220, type: 'application/pdf', isSample: true },
    { name: '2026-08-19_school-supplies.pdf', size: 88900, type: 'application/pdf', isSample: true },
    { name: 'maple-aftercare-sept-2026.pdf', size: 109440, type: 'application/pdf', isSample: true },
    { name: '2026-10-02_dental-eob-7812.pdf', size: 176890, type: 'application/pdf', isSample: true },
    { name: 'pt-eval-1015-receipt.pdf', size: 132600, type: 'application/pdf', isSample: true },
    { name: 'maple-aftercare-nov-2026.pdf', size: 112100, type: 'application/pdf', isSample: true },
    { name: '2026-10-28_unlogged_flu_shot_receipt.pdf', size: 74200, type: 'application/pdf', isSample: true }
  ];

  function detectDelimiter(text) {
    const firstLine = (text || '').replace(/^\uFEFF/, '').split(/\r?\n/).find(l => l.trim().length > 0) || '';
    const commas = (firstLine.match(/,/g) || []).length;
    const tabs = (firstLine.match(/\t/g) || []).length;
    const semis = (firstLine.match(/;/g) || []).length;
    if (tabs > commas && tabs >= semis) return '\t';
    if (semis > commas && semis > tabs) return ';';
    return ',';
  }

  function parseCsv(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    if (!clean.trim()) return [];
    const sep = detectDelimiter(clean);
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        row.push(field.trim());
        field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && clean[i + 1] === '\n') i++;
        row.push(field.trim());
        if (row.some(cell => cell.length > 0)) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    row.push(field.trim());
    if (row.some(cell => cell.length > 0)) rows.push(row);
    return rows;
  }

  function parseCents(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw * 100);
    const str = String(raw || '').trim();
    if (!str) return 0;
    const neg = /^\(.*\)$/.test(str) || str.startsWith('-');
    const normalized = str.replace(/[^0-9.]/g, '');
    const parsed = parseFloat(normalized);
    if (!Number.isFinite(parsed)) return 0;
    const cents = Math.round(parsed * 100);
    return neg ? -cents : cents;
  }

  function formatMoney(cents) {
    const sign = cents < 0 ? '-' : '';
    const abs = Math.abs(Math.round(cents));
    const dollars = Math.floor(abs / 100);
    const rem = String(abs % 100).padStart(2, '0');
    return `${sign}$${dollars.toLocaleString('en-US')}.${rem}`;
  }

  function parseDateISO(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) {
      return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    }
    m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
    if (m) {
      const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${yr}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
    return s;
  }

  function parseSplitPct(raw, defaultPct) {
    const s = String(raw || '').trim();
    if (!s) return defaultPct;
    const slash = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
    if (slash) {
      const n = parseFloat(slash[1]);
      if (Number.isFinite(n) && n >= 0 && n <= 100) return n;
    }
    const num = parseFloat(s.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(num) && num >= 0 && num <= 100) return num;
    return defaultPct;
  }

  function normalizeBaseName(filePath) {
    return String(filePath || '')
      .split(/[\\/]/)
      .pop()
      .trim()
      .toLowerCase();
  }

  function normalizeStem(filePath) {
    const base = normalizeBaseName(filePath).replace(/\.[a-z0-9]{2,5}$/i, '');
    return base
      .replace(/\s*\(\d+\)\s*$/, '')
      .replace(/[^a-z0-9]+/g, '');
  }

  function findColumnIndex(headers, patterns) {
    const lower = headers.map(h => String(h || '').trim().toLowerCase());
    for (const pattern of patterns) {
      const idx = lower.findIndex(h => pattern.test(h));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  function detectColumns(headers) {
    return {
      date: findColumnIndex(headers, [/^date$/, /expense\s*date/, /transaction\s*date/, /service\s*date/, /date/]),
      category: findColumnIndex(headers, [/^category$/, /type/, /expense\s*type/, /tag/]),
      description: findColumnIndex(headers, [/description/, /^item$/, /memo/, /title/, /note/, /vendor/, /provider/, /detail/]),
      paidBy: findColumnIndex(headers, [/paid\s*by/, /payer/, /submitted\s*by/, /parent/, /from/, /owner/]),
      amount: findColumnIndex(headers, [/^amount$/, /total/, /cost/, /price/, /charge/, /usd/, /expense\s*amount/]),
      split: findColumnIndex(headers, [/share/, /split/, /percent/, /%/, /parent\s*a/]),
      receipt: findColumnIndex(headers, [/receipt/, /attachment/, /file/, /document/, /proof/, /eob/]),
      status: findColumnIndex(headers, [/status/, /state/, /reimburs/])
    };
  }

  function classifyPayer(rawPayer, parentAName, parentBName) {
    const p = String(rawPayer || '').trim();
    if (!p) return 'A';
    const pl = p.toLowerCase();
    const aL = String(parentAName || 'Parent A').trim().toLowerCase();
    const bL = String(parentBName || 'Parent B').trim().toLowerCase();
    if (pl === aL || pl === 'parent a' || pl === 'a' || pl === 'petitioner' || pl === 'mother' || pl === 'me' || pl === 'self') return 'A';
    if (pl === bL || pl === 'parent b' || pl === 'b' || pl === 'respondent' || pl === 'father' || pl === 'co-parent' || pl === 'other') return 'B';
    if (aL && pl.includes(aL)) return 'A';
    if (bL && pl.includes(bL)) return 'B';
    return 'A';
  }

  function dateDiffDays(isoA, isoB) {
    const tA = Date.parse(isoA);
    const tB = Date.parse(isoB);
    if (Number.isNaN(tA) || Number.isNaN(tB)) return 9999;
    return Math.abs(Math.round((tA - tB) / 86400000));
  }

  function extractTokens(text) {
    return String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(t => t.length >= 4 && !/^(202\d|parent|receipt|invoice|bill|expense|payment|copay|from|with|that|this)$/.test(t));
  }

  function reconcile(csvText, receiptFiles, options) {
    const opts = Object.assign({
      parentAName: 'Parent A',
      parentBName: 'Parent B',
      defaultParentASharePct: 50,
      batesPrefix: 'EX-',
      caseLabel: ''
    }, options || {});

    const grid = parseCsv(csvText);
    if (grid.length < 2) {
      return {
        error: 'CSV needs a header row and at least one expense row.',
        rows: [],
        orphanReceipts: [],
        summary: null
      };
    }

    const headers = grid[0];
    const cols = detectColumns(headers);
    if (cols.amount === -1) {
      return {
        error: 'Could not detect an Amount or Total column in the CSV header.',
        rows: [],
        orphanReceipts: [],
        summary: null
      };
    }

    // Detect unique payer labels if custom names aren't matched cleanly
    const distinctPayers = [];
    if (cols.paidBy !== -1) {
      for (let i = 1; i < grid.length; i++) {
        const val = (grid[i][cols.paidBy] || '').trim();
        if (val && !distinctPayers.includes(val)) distinctPayers.push(val);
      }
    }

    const files = (receiptFiles || []).map((f, idx) => ({
      id: `file_${idx}`,
      name: f.name || `receipt_${idx}`,
      base: normalizeBaseName(f.name || ''),
      stem: normalizeStem(f.name || ''),
      size: Number(f.size) || 0,
      type: f.type || '',
      isSample: Boolean(f.isSample),
      fileObj: f.fileObj || (typeof File !== 'undefined' && f instanceof File ? f : null),
      matchedTo: null
    }));

    const parsedRows = [];
    for (let i = 1; i < grid.length; i++) {
      const cells = grid[i];
      const rawAmount = cols.amount !== -1 ? cells[cols.amount] : '';
      const cents = parseCents(rawAmount);
      if (cents === 0 && !String(rawAmount || '').match(/\d/)) continue;

      const rawDate = cols.date !== -1 ? cells[cols.date] : '';
      const dateISO = parseDateISO(rawDate);
      const category = cols.category !== -1 && cells[cols.category] ? cells[cols.category] : 'General';
      const description = cols.description !== -1 && cells[cols.description] ? cells[cols.description] : category;
      const rawPayer = cols.paidBy !== -1 ? cells[cols.paidBy] : opts.parentAName;
      let payerRole = classifyPayer(rawPayer, opts.parentAName, opts.parentBName);
      if (
        distinctPayers.length === 2 &&
        rawPayer === distinctPayers[1] &&
        classifyPayer(distinctPayers[0], opts.parentAName, opts.parentBName) === 'A' &&
        payerRole === 'A'
      ) {
        payerRole = 'B';
      }
      const payerLabel = payerRole === 'A' ? opts.parentAName : opts.parentBName;
      const splitA = cols.split !== -1 ? parseSplitPct(cells[cols.split], opts.defaultParentASharePct) : opts.defaultParentASharePct;
      const shareACents = Math.round((cents * splitA) / 100);
      const shareBCents = cents - shareACents;
      const expectedReceipt = cols.receipt !== -1 ? (cells[cols.receipt] || '').trim() : '';
      const status = cols.status !== -1 && cells[cols.status] ? cells[cols.status] : 'Logged';

      parsedRows.push({
        sourceRow: i + 1,
        date: dateISO || rawDate || 'Undated',
        category,
        description,
        payerRole,
        payerLabel,
        rawPayer: rawPayer || payerLabel,
        amountCents: cents,
        splitAPct: splitA,
        shareACents,
        shareBCents,
        expectedReceipt,
        status,
        matchStatus: 'missing',
        matchMethod: '',
        matchedFile: null,
        flags: []
      });
    }

    if (parsedRows.length === 0) {
      return {
        error: 'No rows with numeric expense amounts were found in this file.',
        rows: [],
        orphanReceipts: [],
        summary: null
      };
    }

    // Sort chronologically for deterministic Bates numbering
    parsedRows.sort((a, b) => a.date.localeCompare(b.date) || a.sourceRow - b.sourceRow);

    const prefix = String(opts.batesPrefix || 'EX-').trim() || 'EX-';
    parsedRows.forEach((r, idx) => {
      r.batesId = `${prefix}${String(idx + 1).padStart(3, '0')}`;
    });

    // Pass 1: Exact basename match on expectedReceipt
    for (const r of parsedRows) {
      if (!r.expectedReceipt) continue;
      const targetBase = normalizeBaseName(r.expectedReceipt);
      const hit = files.find(f => !f.matchedTo && f.base === targetBase);
      if (hit) {
        hit.matchedTo = r.batesId;
        r.matchStatus = 'matched';
        r.matchMethod = 'exact filename';
        r.matchedFile = hit;
      }
    }

    // Pass 2: Normalized stem match on expectedReceipt
    for (const r of parsedRows) {
      if (r.matchStatus === 'matched' || !r.expectedReceipt) continue;
      const targetStem = normalizeStem(r.expectedReceipt);
      if (!targetStem) continue;
      const hit = files.find(f => !f.matchedTo && (f.stem === targetStem || (targetStem.length >= 6 && (f.stem.includes(targetStem) || targetStem.includes(f.stem)))));
      if (hit) {
        hit.matchedTo = r.batesId;
        r.matchStatus = 'matched';
        r.matchMethod = 'normalized filename';
        r.matchedFile = hit;
      }
    }

    // Pass 3: Fuzzy date + vendor/amount match for unmatched rows
    for (const r of parsedRows) {
      if (r.matchStatus === 'matched') continue;
      const tokens = extractTokens(`${r.category} ${r.description}`);
      const compactDate = r.date.replace(/-/g, '');
      const mmdd = r.date.length === 10 ? r.date.slice(5).replace('-', '') : '';
      const dollars = String(Math.floor(Math.abs(r.amountCents) / 100));

      let best = null;
      let bestScore = 0;
      for (const f of files) {
        if (f.matchedTo) continue;
        let score = 0;
        if (r.date.length === 10 && (f.base.includes(r.date) || f.stem.includes(compactDate))) score += 3;
        else if (mmdd && f.stem.includes(mmdd)) score += 1;
        if (dollars.length >= 2 && f.stem.includes(dollars)) score += 2;
        for (const tok of tokens) {
          if (f.stem.includes(tok)) score += 2;
        }
        if (score >= 3 && score > bestScore) {
          best = f;
          bestScore = score;
        }
      }
      if (best) {
        best.matchedTo = r.batesId;
        r.matchStatus = 'matched';
        r.matchMethod = 'date/keyword match';
        r.matchedFile = best;
      }
    }

    // Duplicate detection + missing receipt flags
    for (let i = 0; i < parsedRows.length; i++) {
      const a = parsedRows[i];
      if (a.matchStatus !== 'matched') {
        a.flags.push(a.expectedReceipt ? `Missing file: ${a.expectedReceipt}` : 'No receipt attached');
      }
      for (let j = i + 1; j < parsedRows.length; j++) {
        const b = parsedRows[j];
        if (a.amountCents === b.amountCents && dateDiffDays(a.date, b.date) <= 2) {
          const sameDesc = a.description.toLowerCase() === b.description.toLowerCase() || a.category.toLowerCase() === b.category.toLowerCase();
          if (sameDesc) {
            if (!b.flags.some(f => f.startsWith('Possible duplicate'))) {
              b.flags.push(`Possible duplicate of ${a.batesId}`);
              b.isDuplicate = true;
            }
          }
        }
      }
    }

    // Financial summary (excluding flagged duplicates in "clean" net tally, while reporting both!)
    let totalCents = 0;
    let parentAPaidCents = 0;
    let parentBPaidCents = 0;
    let parentAShareTotalCents = 0;
    let parentBShareTotalCents = 0;
    let matchedCount = 0;
    let missingCount = 0;
    let duplicateCount = 0;
    let duplicateCents = 0;

    for (const r of parsedRows) {
      totalCents += r.amountCents;
      if (r.payerRole === 'A') parentAPaidCents += r.amountCents;
      else parentBPaidCents += r.amountCents;
      parentAShareTotalCents += r.shareACents;
      parentBShareTotalCents += r.shareBCents;
      if (r.matchStatus === 'matched') matchedCount++;
      else missingCount++;
      if (r.isDuplicate) {
        duplicateCount++;
        duplicateCents += r.amountCents;
      }
    }

    // Positive netOwedToACents means Parent B owes Parent A; negative means Parent A owes Parent B
    const netOwedToACents = parentAPaidCents - parentAShareTotalCents;
    let balanceStatement = 'Balanced ($0.00 owed)';
    if (netOwedToACents > 0) {
      balanceStatement = `${opts.parentBName} owes ${opts.parentAName} ${formatMoney(netOwedToACents)}`;
    } else if (netOwedToACents < 0) {
      balanceStatement = `${opts.parentAName} owes ${opts.parentBName} ${formatMoney(Math.abs(netOwedToACents))}`;
    }

    const orphanReceipts = files.filter(f => !f.matchedTo);

    return {
      error: null,
      options: opts,
      headers,
      detectedColumns: cols,
      rows: parsedRows,
      orphanReceipts,
      summary: {
        rowCount: parsedRows.length,
        receiptFileCount: files.length,
        matchedCount,
        missingCount,
        duplicateCount,
        duplicateCents,
        orphanReceiptCount: orphanReceipts.length,
        totalCents,
        parentAPaidCents,
        parentBPaidCents,
        parentAShareTotalCents,
        parentBShareTotalCents,
        netOwedToACents,
        balanceStatement
      }
    };
  }

  function csvEscape(val) {
    const s = String(val == null ? '' : val);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function toReconciledCsv(result) {
    if (!result || !result.rows || !result.rows.length) return '';
    const { parentAName, parentBName } = result.options;
    const header = [
      'Bates ID',
      'Date',
      'Category',
      'Description',
      'Paid By',
      'Amount',
      `${parentAName} Share %`,
      `${parentAName} Share`,
      `${parentBName} Share`,
      'Receipt Status',
      'Match Method',
      'Matched File',
      'Audit Flags'
    ];
    const lines = [header.map(csvEscape).join(',')];
    for (const r of result.rows) {
      lines.push([
        r.batesId,
        r.date,
        r.category,
        r.description,
        r.payerLabel,
        (r.amountCents / 100).toFixed(2),
        r.splitAPct,
        (r.shareACents / 100).toFixed(2),
        (r.shareBCents / 100).toFixed(2),
        r.matchStatus === 'matched' ? 'Matched' : 'Missing',
        r.matchMethod || '',
        r.matchedFile ? r.matchedFile.name : '',
        r.flags.join('; ')
      ].map(csvEscape).join(','));
    }
    return lines.join('\n') + '\n';
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toPrintablePacketHtml(result, opts) {
    const cfg = Object.assign({ maxRows: 5, fingerprint: '' }, opts || {});
    const s = result.summary;
    const sampleRows = result.rows.slice(0, cfg.maxRows);
    const omitted = Math.max(0, result.rows.length - sampleRows.length);
    const rowsHtml = sampleRows.map(r => `
      <tr>
        <td class="bates">${escapeHtml(r.batesId)}</td>
        <td>${escapeHtml(r.date)}</td>
        <td>${escapeHtml(r.category)}</td>
        <td>${escapeHtml(r.description)}</td>
        <td>${escapeHtml(r.payerLabel)}</td>
        <td class="num">${escapeHtml(formatMoney(r.amountCents))}</td>
        <td class="num">${r.splitAPct}% / ${100 - r.splitAPct}%</td>
        <td>${r.matchStatus === 'matched' ? `Matched (${escapeHtml(r.matchedFile.name)})` : escapeHtml(r.flags.join('; '))}</td>
      </tr>
    `).join('');

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Court Expense Exhibit Packet Sample — ${escapeHtml(result.options.caseLabel || 'Reconciliation Docket')}</title>
<style>
  body { font-family: Georgia, "Times New Roman", serif; color: #0f1b2d; margin: 32px auto; max-width: 920px; line-height: 1.45; }
  header { border-bottom: 2px solid #0f1b2d; padding-bottom: 14px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .meta { font-family: system-ui, sans-serif; font-size: 12px; color: #3d4e63; }
  .summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 20px; font-family: system-ui, sans-serif; }
  .box { background: #f4f6f9; padding: 12px; border: 1px solid #cbd5e1; }
  .box dt { font-size: 11px; color: #3d4e63; margin-bottom: 4px; }
  .box dd { margin: 0; font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .balance { background: #10243e; color: #ffffff; padding: 14px 18px; margin-bottom: 20px; font-family: system-ui, sans-serif; font-size: 16px; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; font-family: system-ui, sans-serif; font-size: 12px; }
  th, td { border-bottom: 1px solid #cbd5e1; padding: 8px 6px; text-align: left; vertical-align: top; }
  th { font-weight: 700; background: #e7ecf3; }
  .bates { font-weight: 700; white-space: nowrap; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .note { margin-top: 18px; padding: 12px 14px; background: #f4f6f9; font-family: system-ui, sans-serif; font-size: 12px; color: #3d4e63; }
  .print-btn { font-family: system-ui, sans-serif; background: #1d4ed8; color: #fff; border: 0; padding: 8px 14px; font-weight: 600; cursor: pointer; }
  @media print { .print-btn { display: none; } body { margin: 0; max-width: none; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Co-Parenting Expense Exhibit Index (5-Exhibit Sample)</h1>
      <div class="meta">${escapeHtml(result.options.caseLabel || 'Browser-Local Reconciliation Packet')} · Generated locally on ${new Date().toISOString().slice(0, 10)} · Zero server upload</div>
    </div>
    <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
  </header>
  <div class="balance">Net Reimbursement Summary: ${escapeHtml(s.balanceStatement)}</div>
  <dl class="summary">
    <div class="box"><dt>Total Logged (${s.rowCount} items)</dt><dd>${escapeHtml(formatMoney(s.totalCents))}</dd></div>
    <div class="box"><dt>${escapeHtml(result.options.parentAName)} Paid</dt><dd>${escapeHtml(formatMoney(s.parentAPaidCents))}</dd></div>
    <div class="box"><dt>${escapeHtml(result.options.parentBName)} Paid</dt><dd>${escapeHtml(formatMoney(s.parentBPaidCents))}</dd></div>
    <div class="box"><dt>Receipts Matched</dt><dd>${s.matchedCount} / ${s.rowCount}</dd></div>
  </dl>
  <table>
    <thead>
      <tr><th>Bates</th><th>Date</th><th>Category</th><th>Description</th><th>Paid By</th><th class="num">Amount</th><th class="num">Split</th><th>Receipt Verification</th></tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="note">
    <strong>Free 5-Exhibit Preview:</strong> Showing ${sampleRows.length} of ${result.rows.length} reconciled rows${omitted > 0 ? ` (${omitted} additional rows included in the full $39 Hearing Packet Pass with merged Bates-stamped receipt PDFs)` : ''}.
    ${cfg.fingerprint ? `<br><strong>Local SHA-256 Ledger Fingerprint:</strong> ${escapeHtml(cfg.fingerprint)}` : ''}
    <br>Prepared with Hearing Packet Pass (packet.heldandtold.com). Mathematical reconciliation and document formatting tool only — not legal advice.
  </div>
</body>
</html>`;
  }

  return {
    SAMPLE_RECEIPT_FILES,
    parseCsv,
    parseCents,
    formatMoney,
    parseDateISO,
    detectColumns,
    reconcile,
    toReconciledCsv,
    toPrintablePacketHtml
  };
});
