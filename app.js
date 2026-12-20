'use strict';

(function () {
  const Engine = window.HearingPacketEngine;
  if (!Engine) return;

  document.documentElement.classList.add('js-ready');

  const ATTRIBUTION_KEYS = [
    'gclid',
    'fbclid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
    'utm_content'
  ];
  const STORAGE_KEY = 'hpp_first_touch';
  const LIFETIME_SEC = 30 * 86400;

  const EMBEDDED_SAMPLE_CSV = [
    'Date,Category,Description,Paid By,Amount,Parent A Share %,Receipt Filename,Status',
    '2026-06-14,Medical EOB,Pediatric urgent care copay and strep panel (EOB #4419),Parent A,185.00,50,2026-06-14_pediatric-eob-4419.pdf,Unpaid',
    '2026-06-22,Childcare,Summer day camp week 2 deposit - Oakridge Rec,Parent A,340.00,50,oakridge-camp-wk2-receipt.pdf,Unpaid',
    '2026-07-03,Dental,Orthodontic bracket adjustment monthly payment,Parent B,210.00,50,2026-07-03_ortho-invoice.jpg,Approved',
    '2026-07-18,Medical EOB,Pediatric asthma inhaler refill - CVS #0821,Parent A,64.50,50,cvs-rx-inhaler-0718.png,Unpaid',
    '2026-08-05,Extracurricular,Fall youth soccer registration and jersey kit,Parent A,195.00,50,fall-soccer-2026-reg.pdf,Unpaid',
    '2026-08-06,Extracurricular,Fall youth soccer registration and jersey kit,Parent A,195.00,50,,Unpaid',
    '2026-08-19,School,Third grade supply pack and Chromebook protection plan,Parent B,128.00,50,2026-08-19_school-supplies.pdf,Approved',
    '2026-09-04,Medical EOB,Pediatric ophthalmology exam and lens prescription,Parent A,275.00,50,missing_eye_exam_eob.pdf,Disputed',
    '2026-09-17,Childcare,September after-school care tuition - Maple Elementary,Parent A,420.00,50,maple-aftercare-sept-2026.pdf,Unpaid',
    '2026-10-02,Dental,Six-month cleaning and fluoride treatment (EOB #7812),Parent A,142.00,50,2026-10-02_dental-eob-7812.pdf,Unpaid',
    '2026-10-15,Medical EOB,Physical therapy evaluation for ankle sprain,Parent B,160.00,50,pt-eval-1015-receipt.pdf,Approved',
    '2026-11-01,Childcare,November after-school care tuition - Maple Elementary,Parent A,420.00,50,maple-aftercare-nov-2026.pdf,Unpaid'
  ].join('\n');

  const state = {
    csvText: EMBEDDED_SAMPLE_CSV,
    csvFileName: 'sample-ofw-expenses.csv',
    receiptFiles: Engine.SAMPLE_RECEIPT_FILES.slice(),
    realCsvLoaded: false,
    realReceiptCount: 0,
    runMode: 'sample', // 'none' | 'sample' | 'real_file'
    filter: 'all',
    result: null,
    fingerprint: '',
    objectUrls: [],
    touchParams: {},
    realRunTrackedSignature: '',
    sampleRunTracked: false,
    passIntentClicked: false
  };

  function isSyntheticProbe() {
    const q = new URLSearchParams(location.search);
    return q.has('probe') || q.has('is_probe') || q.has('synthetic');
  }

  function readFirstTouch() {
    const saved = [];
    try { saved.push(localStorage.getItem(STORAGE_KEY)); } catch {}
    try { saved.push(sessionStorage.getItem(STORAGE_KEY)); } catch {}
    try {
      const pair = document.cookie.split('; ').find(item => item.startsWith(STORAGE_KEY + '='));
      if (pair) saved.push(decodeURIComponent(pair.slice(STORAGE_KEY.length + 1)));
    } catch {}

    const now = Date.now();
    const query = new URLSearchParams(location.search);
    const incoming = {};
    for (const k of ATTRIBUTION_KEYS) {
      const v = (query.get(k) || '').trim();
      if (v) incoming[k] = v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200);
    }

    let existing = null;
    for (const raw of saved) {
      if (!raw) continue;
      try {
        const obj = JSON.parse(raw);
        if (obj && obj.expires > now && obj.params && typeof obj.params === 'object') {
          existing = obj;
          break;
        }
      } catch {}
    }

    const hasFreshClickId = Boolean(incoming.gclid || incoming.fbclid);
    const hasIncomingPaid = Boolean(incoming.gclid || incoming.fbclid || incoming.utm_campaign);
    const hasExistingPaid = Boolean(existing && (existing.params.gclid || existing.params.fbclid || existing.params.utm_campaign));

    let chosen;
    if (!existing || hasFreshClickId || (hasIncomingPaid && !hasExistingPaid)) {
      const params = Object.assign({}, incoming);
      if (document.referrer) {
        try {
          if (new URL(document.referrer).host !== location.host) {
            params.referrer = document.referrer.slice(0, 240);
          }
        } catch {}
      }
      params.landing_path = location.pathname.slice(0, 180);
      chosen = { params, expires: now + LIFETIME_SEC * 1000 };
    } else {
      chosen = existing;
    }

    const raw = JSON.stringify(chosen);
    try { localStorage.setItem(STORAGE_KEY, raw); } catch {}
    try { sessionStorage.setItem(STORAGE_KEY, raw); } catch {}
    try {
      const secureFlag = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${STORAGE_KEY}=${encodeURIComponent(raw)}; Path=/; SameSite=Lax${secureFlag}; Max-Age=${Math.max(60, Math.floor((chosen.expires - now) / 1000))}`;
    } catch {}

    return chosen.params;
  }

  function pushEvent(eventName, detail) {
    if (isSyntheticProbe()) return;
    window.dataLayer = window.dataLayer || [];
    const payload = Object.assign({
      event: eventName,
      page_path: location.pathname,
      run_mode: state.runMode
    }, detail || {});
    if (state.touchParams.gclid) payload.gclid = state.touchParams.gclid;
    if (state.touchParams.utm_source) payload.utm_source = state.touchParams.utm_source;
    if (state.touchParams.utm_campaign) payload.utm_campaign = state.touchParams.utm_campaign;
    window.dataLayer.push(payload);
  }

  function rowBucket(n) {
    if (!n || n <= 0) return '0';
    if (n <= 5) return '1-5';
    if (n <= 20) return '6-20';
    if (n <= 50) return '21-50';
    return '51+';
  }

  async function computeFingerprint(text) {
    try {
      if (window.crypto && window.crypto.subtle) {
        const enc = new TextEncoder().encode(text);
        const buf = await window.crypto.subtle.digest('SHA-256', enc);
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
      }
    } catch {}
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return 'fnv1a-' + (hash >>> 0).toString(16).padStart(8, '0');
  }

  function clearObjectUrls() {
    while (state.objectUrls.length) {
      try { URL.revokeObjectURL(state.objectUrls.pop()); } catch {}
    }
  }

  function getOptions() {
    const parentA = (document.getElementById('input-parent-a').value || 'Parent A').trim() || 'Parent A';
    const parentB = (document.getElementById('input-parent-b').value || 'Parent B').trim() || 'Parent B';
    const rawSplit = parseFloat(document.getElementById('input-split').value);
    const defaultParentASharePct = Number.isFinite(rawSplit) ? Math.max(0, Math.min(100, rawSplit)) : 50;
    const batesPrefix = (document.getElementById('input-bates').value || 'EX-').trim() || 'EX-';
    const caseLabel = (document.getElementById('input-case-label').value || '').trim();
    return { parentAName: parentA, parentBName: parentB, defaultParentASharePct, batesPrefix, caseLabel };
  }

  function updateFileChips() {
    const csvHost = document.getElementById('csv-file-status');
    csvHost.innerHTML = '';
    if (state.csvFileName) {
      const chip = document.createElement('span');
      chip.className = 'file-chip';
      chip.textContent = state.realCsvLoaded ? `Local CSV: ${state.csvFileName}` : `Sample CSV: ${state.csvFileName}`;
      csvHost.appendChild(chip);
    }

    const recHost = document.getElementById('receipt-files-status');
    recHost.innerHTML = '';
    if (state.receiptFiles.length > 0) {
      const countChip = document.createElement('span');
      countChip.className = 'file-chip num';
      countChip.textContent = state.realReceiptCount > 0
        ? `${state.realReceiptCount} local receipt file${state.realReceiptCount === 1 ? '' : 's'} loaded`
        : `${state.receiptFiles.length} sample receipt files loaded`;
      recHost.appendChild(countChip);
      for (const f of state.receiptFiles.slice(0, 3)) {
        const c = document.createElement('span');
        c.className = 'file-chip';
        c.textContent = f.name;
        recHost.appendChild(c);
      }
      if (state.receiptFiles.length > 3) {
        const more = document.createElement('span');
        more.className = 'file-chip num';
        more.textContent = `+${state.receiptFiles.length - 3} more`;
        recHost.appendChild(more);
      }
    }
  }

  function updateReserveContext() {
    const ctx = document.getElementById('reserve-run-context');
    if (!ctx) return;
    if (state.runMode === 'real_file' && state.result && state.result.summary) {
      const s = state.result.summary;
      ctx.textContent = `Active local run: ${s.rowCount} expense rows (${s.matchedCount} matched, ${s.missingCount} missing receipts). Your $39 pass unlocks the full merged Bates-stamped PDF binder for this file set.`;
    } else if (state.runMode === 'sample' && state.result && state.result.summary) {
      ctx.textContent = 'Currently viewing the 12-row sample OFW export. Drop your own CSV/receipts above or reserve the $39 one-time Hearing Packet Pass now.';
    } else {
      ctx.textContent = 'Session status: Ready to reserve the $39 one-time Hearing Packet Pass.';
    }
  }

  function openLocalReceiptPreview(fileRec) {
    const drawer = document.getElementById('receipt-drawer');
    const title = document.getElementById('receipt-drawer-title');
    const body = document.getElementById('receipt-drawer-body');
    clearObjectUrls();
    body.innerHTML = '';
    title.textContent = `Local receipt preview: ${fileRec.name}`;

    if (!fileRec.fileObj) {
      const p = document.createElement('p');
      p.style.margin = '0';
      p.textContent = `Sample placeholder file (${Math.round((fileRec.size || 0) / 1024)} KB). Drop your own JPG, PNG, or PDF receipts above to inspect real images locally inside this panel.`;
      body.appendChild(p);
      drawer.hidden = false;
      return;
    }

    const url = URL.createObjectURL(fileRec.fileObj);
    state.objectUrls.push(url);
    const mime = (fileRec.type || '').toLowerCase();
    const nameLower = fileRec.name.toLowerCase();

    if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(nameLower)) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = `Local receipt preview for ${fileRec.name}`;
      body.appendChild(img);
    } else if (mime === 'application/pdf' || nameLower.endsWith('.pdf')) {
      const frame = document.createElement('iframe');
      frame.src = url;
      frame.title = `Local PDF preview for ${fileRec.name}`;
      body.appendChild(frame);
    } else {
      const p = document.createElement('p');
      p.textContent = `Loaded locally (${Math.round(fileRec.size / 1024)} KB). Browser inline preview is unavailable for this file format, but it is indexed and ready for export.`;
      body.appendChild(p);
    }
    drawer.hidden = false;
  }

  function renderTable() {
    const tbody = document.getElementById('docket-tbody');
    tbody.innerHTML = '';
    if (!state.result || !state.result.rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = 'No expense rows loaded. Drop a CSV/TSV file or click "Load sample OFW export".';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    const filtered = state.result.rows.filter(r => {
      if (state.filter === 'matched') return r.matchStatus === 'matched';
      if (state.filter === 'missing') return r.matchStatus !== 'matched';
      if (state.filter === 'duplicate') return Boolean(r.isDuplicate);
      return true;
    });

    if (!filtered.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = 'No rows match this filter.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const r of filtered) {
      const tr = document.createElement('tr');

      const tdBates = document.createElement('td');
      tdBates.className = 'bates-cell num';
      tdBates.textContent = r.batesId;
      tr.appendChild(tdBates);

      const tdDate = document.createElement('td');
      tdDate.className = 'num';
      tdDate.textContent = r.date;
      tr.appendChild(tdDate);

      const tdDesc = document.createElement('td');
      const strong = document.createElement('strong');
      strong.textContent = r.category;
      tdDesc.appendChild(strong);
      tdDesc.appendChild(document.createElement('br'));
      tdDesc.appendChild(document.createTextNode(r.description));
      tr.appendChild(tdDesc);

      const tdPayer = document.createElement('td');
      tdPayer.textContent = r.payerLabel;
      tr.appendChild(tdPayer);

      const tdAmt = document.createElement('td');
      tdAmt.className = 'num';
      tdAmt.textContent = Engine.formatMoney(r.amountCents);
      tr.appendChild(tdAmt);

      const tdSplit = document.createElement('td');
      tdSplit.className = 'num';
      tdSplit.textContent = `${r.splitAPct}% / ${100 - r.splitAPct}%`;
      tr.appendChild(tdSplit);

      const tdStatus = document.createElement('td');
      if (r.isDuplicate) {
        const span = document.createElement('span');
        span.className = 'match-dup';
        span.textContent = r.flags.find(f => f.startsWith('Possible duplicate')) || 'Possible duplicate';
        tdStatus.appendChild(span);
      } else if (r.matchStatus === 'matched') {
        const span = document.createElement('span');
        span.className = 'match-ok';
        span.textContent = `Matched (${r.matchMethod})`;
        tdStatus.appendChild(span);
      } else {
        const span = document.createElement('span');
        span.className = 'match-missing';
        span.textContent = r.flags[0] || 'Missing receipt';
        tdStatus.appendChild(span);
      }

      if (r.matchedFile) {
        const note = document.createElement('span');
        note.className = 'flag-note';
        note.textContent = r.matchedFile.name;
        tdStatus.appendChild(note);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'receipt-preview-btn';
        btn.textContent = r.matchedFile.fileObj ? 'Preview local file' : 'Inspect match';
        btn.addEventListener('click', () => openLocalReceiptPreview(r.matchedFile));
        tdStatus.appendChild(btn);
      } else if (r.isDuplicate && r.flags.length > 1) {
        const note = document.createElement('span');
        note.className = 'flag-note';
        note.textContent = r.flags[0];
        tdStatus.appendChild(note);
      }

      tr.appendChild(tdStatus);
      tbody.appendChild(tr);
    }
  }

  async function runReconciliation(triggerSource) {
    const errBox = document.getElementById('assembler-error');
    const orphanBox = document.getElementById('orphan-box');
    const modeBadge = document.getElementById('run-mode-badge');

    if (state.realCsvLoaded || state.realReceiptCount > 0) {
      state.runMode = 'real_file';
    } else if (state.csvText) {
      state.runMode = 'sample';
    } else {
      state.runMode = 'none';
    }

    modeBadge.classList.toggle('is-real', state.runMode === 'real_file');
    modeBadge.textContent = state.runMode === 'real_file'
      ? 'Your local files (0 B uploaded)'
      : state.runMode === 'sample'
        ? 'Sample OFW data loaded'
        : 'Waiting for CSV export';

    updateFileChips();

    if (!state.csvText || !state.csvText.trim()) {
      state.result = null;
      errBox.hidden = true;
      orphanBox.hidden = true;
      document.getElementById('out-balance').textContent = 'Drop an expense CSV to reconcile';
      document.getElementById('out-match-ratio').textContent = '0 / 0';
      document.getElementById('out-total').textContent = '$0.00';
      document.getElementById('out-parent-a').textContent = '$0.00';
      document.getElementById('out-parent-b').textContent = '$0.00';
      document.getElementById('out-flags').textContent = '0 flags';
      document.getElementById('count-all').textContent = '0';
      document.getElementById('count-matched').textContent = '0';
      document.getElementById('count-missing').textContent = '0';
      document.getElementById('count-duplicate').textContent = '0';
      document.getElementById('ledger-fingerprint').textContent = 'waiting for input';
      renderTable();
      updateReserveContext();
      return;
    }

    const opts = getOptions();
    const res = Engine.reconcile(state.csvText, state.receiptFiles, opts);
    if (res.error) {
      state.result = null;
      errBox.textContent = res.error;
      errBox.hidden = false;
      renderTable();
      updateReserveContext();
      return;
    }

    errBox.hidden = true;
    state.result = res;
    const s = res.summary;

    document.getElementById('out-balance').textContent = s.balanceStatement;
    document.getElementById('out-match-ratio').textContent = `${s.matchedCount} / ${s.rowCount}`;
    document.getElementById('out-total').textContent = Engine.formatMoney(s.totalCents);
    document.getElementById('out-parent-a-lbl').textContent = `${opts.parentAName} paid`;
    document.getElementById('out-parent-b-lbl').textContent = `${opts.parentBName} paid`;
    document.getElementById('out-parent-a').textContent = Engine.formatMoney(s.parentAPaidCents);
    document.getElementById('out-parent-b').textContent = Engine.formatMoney(s.parentBPaidCents);

    const flagEl = document.getElementById('out-flags');
    flagEl.textContent = `${s.missingCount} missing · ${s.duplicateCount} dup`;
    flagEl.className = 'num ' + (s.missingCount > 0 || s.duplicateCount > 0 ? 'is-warn' : 'is-ok');

    document.getElementById('count-all').textContent = String(s.rowCount);
    document.getElementById('count-matched').textContent = String(s.matchedCount);
    document.getElementById('count-missing').textContent = String(s.missingCount);
    document.getElementById('count-duplicate').textContent = String(s.duplicateCount);

    if (res.orphanReceipts.length > 0) {
      orphanBox.hidden = false;
      orphanBox.innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = `${res.orphanReceipts.length} unlinked receipt${res.orphanReceipts.length === 1 ? '' : 's'} in folder: `;
      orphanBox.appendChild(strong);
      orphanBox.appendChild(document.createTextNode(
        res.orphanReceipts.slice(0, 4).map(f => f.name).join(', ') +
        (res.orphanReceipts.length > 4 ? ` (+${res.orphanReceipts.length - 4} more)` : '') +
        ' — found in your folder but not listed in the CSV ledger.'
      ));
    } else {
      orphanBox.hidden = true;
    }

    renderTable();
    updateReserveContext();

    const csvOut = Engine.toReconciledCsv(res);
    state.fingerprint = await computeFingerprint(csvOut);
    document.getElementById('ledger-fingerprint').textContent = state.fingerprint;

    // Track real-file runs vs sample runs with ZERO PII (counts only!)
    if (state.runMode === 'real_file' && triggerSource !== 'init') {
      const sig = `${s.rowCount}:${state.realReceiptCount}:${s.matchedCount}:${s.missingCount}:${state.realCsvLoaded}`;
      if (sig !== state.realRunTrackedSignature) {
        state.realRunTrackedSignature = sig;
        pushEvent('hp_real_file_run', {
          trigger: triggerSource || 'file_drop',
          real_csv: state.realCsvLoaded,
          real_receipt_count: state.realReceiptCount,
          row_count: s.rowCount,
          matched_count: s.matchedCount,
          missing_count: s.missingCount,
          duplicate_count: s.duplicateCount
        });
      }
    } else if (state.runMode === 'sample' && triggerSource === 'sample_click' && !state.sampleRunTracked) {
      state.sampleRunTracked = true;
      pushEvent('hp_sample_run', {
        row_count: s.rowCount,
        receipt_count: s.receiptFileCount
      });
    }
  }

  function loadSampleExport(scrollToTool) {
    clearObjectUrls();
    state.csvText = EMBEDDED_SAMPLE_CSV;
    state.csvFileName = 'sample-ofw-expenses.csv';
    state.receiptFiles = Engine.SAMPLE_RECEIPT_FILES.slice();
    state.realCsvLoaded = false;
    state.realReceiptCount = 0;
    state.filter = 'all';
    document.getElementById('csv-file-input').value = '';
    document.getElementById('receipt-files-input').value = '';
    document.getElementById('receipt-drawer').hidden = true;
    syncFilterButtons();
    runReconciliation('sample_click');
    if (scrollToTool) {
      document.getElementById('assembler').scrollIntoView({ behavior: 'smooth' });
    }
  }

  function clearWorkspace() {
    clearObjectUrls();
    state.csvText = '';
    state.csvFileName = '';
    state.receiptFiles = [];
    state.realCsvLoaded = false;
    state.realReceiptCount = 0;
    state.filter = 'all';
    document.getElementById('csv-file-input').value = '';
    document.getElementById('receipt-files-input').value = '';
    document.getElementById('csv-paste-input').value = '';
    document.getElementById('receipt-drawer').hidden = true;
    syncFilterButtons();
    runReconciliation('clear');
  }

  function handleCsvFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.csvText = String(reader.result || '');
      state.csvFileName = file.name;
      state.realCsvLoaded = true;
      // If receipts were still sample placeholders, clear them so we don't mix real CSV with sample receipts
      if (state.realReceiptCount === 0) {
        state.receiptFiles = [];
      }
      state.filter = 'all';
      syncFilterButtons();
      runReconciliation('csv_file');
    };
    reader.readAsText(file);
  }

  function handleReceiptFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    clearObjectUrls();
    state.receiptFiles = incoming.map(f => ({
      name: f.name,
      size: f.size,
      type: f.type,
      isSample: false,
      fileObj: f
    }));
    state.realReceiptCount = incoming.length;
    document.getElementById('receipt-drawer').hidden = true;
    runReconciliation('receipt_files');
  }

  function syncFilterButtons() {
    document.querySelectorAll('.tab-btn[data-filter]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.filter === state.filter));
    });
  }

  function wireDropzone(el, onFiles) {
    ['dragenter', 'dragover'].forEach(ev => {
      el.addEventListener(ev, e => {
        e.preventDefault();
        el.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      el.addEventListener(ev, e => {
        e.preventDefault();
        el.classList.remove('is-dragover');
      });
    });
    el.addEventListener('drop', e => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        onFiles(e.dataTransfer.files);
      }
    });
  }

  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openPrintableSample() {
    if (!state.result) return;
    const html = Engine.toPrintablePacketHtml(state.result, { maxRows: 5, fingerprint: state.fingerprint });
    const win = window.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    } else {
      triggerDownload('hearing-packet-5-exhibit-sample.html', html, 'text/html;charset=utf-8');
    }
    pushEvent('hp_packet_download', {
      format: 'pdf_sample',
      row_count: state.result.summary.rowCount,
      real_receipt_count: state.realReceiptCount
    });
  }

  function setupCaptureAttribution() {
    const host = document.getElementById('reserve-widget-host');
    if (!host) return;

    // Before the shared widget submits, attach ONLY non-PII attribution + run_mode + intent to location.search
    // so the Income Engine capture table records gclid/utm_* AND whether the $39 lead ran real files.
    host.addEventListener('submit', () => {
      const prev = location.href;
      const target = new URL('/#reserve-pass', prev);
      for (const key of ATTRIBUTION_KEYS) {
        if (state.touchParams[key]) target.searchParams.set(key, state.touchParams[key]);
      }
      target.searchParams.set('run_mode', state.runMode);
      target.searchParams.set('intent', 'pass_39');
      target.searchParams.set('rows', rowBucket(state.result && state.result.summary ? state.result.summary.rowCount : 0));
      if (target.href.length <= 300) {
        try {
          history.replaceState(history.state, '', target);
          setTimeout(() => history.replaceState(history.state, '', prev), 0);
        } catch {}
      }
    }, true);

    new MutationObserver((_, observer) => {
      if (host.querySelector('.ie-cap-ok:not(:empty)') && !host.textContent.includes('previously unsubscribed')) {
        pushEvent('generate_lead', {
          offer: 'hearing_packet_pass_39',
          price_usd: 39,
          row_bucket: rowBucket(state.result && state.result.summary ? state.result.summary.rowCount : 0),
          real_receipt_count: state.realReceiptCount
        });
        observer.disconnect();
      }
    }).observe(host, { subtree: true, childList: true });
  }

  function setupRevealsAndTracking() {
    state.touchParams = readFirstTouch();
    pushEvent('hp_landing', { has_gclid: Boolean(state.touchParams.gclid) });

    // Scroll reveals (progressive, never traps elements hidden)
    const nodes = document.querySelectorAll('[data-reveal]');
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
          }
        }
      }, { threshold: 0.08 });
      nodes.forEach(n => io.observe(n));
    } else {
      nodes.forEach(n => n.classList.add('is-visible'));
    }

    // Pricing visibility tracking
    const pricingEl = document.getElementById('pricing');
    if (pricingEl && 'IntersectionObserver' in window) {
      const pio = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting)) {
          pushEvent('hp_pricing_view', { price_usd: 39 });
          pio.disconnect();
        }
      }, { threshold: 0.15 });
      pio.observe(pricingEl);
    }

    // Track $39 Pass Intent CTA clicks
    document.querySelectorAll('#btn-assembler-upgrade, [data-pass-intent]').forEach(el => {
      el.addEventListener('click', () => {
        state.passIntentClicked = true;
        pushEvent('hp_pass_intent', {
          price_usd: 39,
          source: el.dataset.passIntent || el.id || 'cta',
          row_count: state.result && state.result.summary ? state.result.summary.rowCount : 0,
          real_receipt_count: state.realReceiptCount
        });
        setTimeout(() => {
          const emailInput = document.querySelector('#reserve-widget-host input[type="email"]');
          if (emailInput) emailInput.focus({ preventScroll: true });
        }, 350);
      });
    });

    const checklistBtn = document.getElementById('btn-download-checklist');
    if (checklistBtn) {
      checklistBtn.addEventListener('click', () => {
        pushEvent('hp_checklist_download', { asset: 'court-expense-readiness-checklist.csv' });
      });
    }
  }

  function init() {
    setupRevealsAndTracking();
    setupCaptureAttribution();

    document.getElementById('hero-load-sample').addEventListener('click', () => loadSampleExport(true));
    const mobSampleBtn = document.getElementById('hero-mobile-sample');
    if (mobSampleBtn) mobSampleBtn.addEventListener('click', () => loadSampleExport(true));
    document.getElementById('btn-load-sample').addEventListener('click', () => loadSampleExport(false));
    document.getElementById('btn-clear-all').addEventListener('click', clearWorkspace);
    document.getElementById('btn-close-drawer').addEventListener('click', () => {
      document.getElementById('receipt-drawer').hidden = true;
    });

    document.getElementById('csv-file-input').addEventListener('change', e => {
      if (e.target.files && e.target.files[0]) handleCsvFile(e.target.files[0]);
    });

    document.getElementById('receipt-files-input').addEventListener('change', e => {
      if (e.target.files && e.target.files.length) handleReceiptFiles(e.target.files);
    });

    document.getElementById('btn-parse-paste').addEventListener('click', () => {
      const text = (document.getElementById('csv-paste-input').value || '').trim();
      if (!text) return;
      state.csvText = text;
      state.csvFileName = 'pasted-expenses.csv';
      state.realCsvLoaded = true;
      if (state.realReceiptCount === 0) state.receiptFiles = [];
      state.filter = 'all';
      syncFilterButtons();
      runReconciliation('csv_paste');
    });

    wireDropzone(document.getElementById('csv-dropzone'), files => handleCsvFile(files[0]));
    wireDropzone(document.getElementById('receipt-dropzone'), files => handleReceiptFiles(files));

    ['input-parent-a', 'input-parent-b', 'input-split', 'input-bates', 'input-case-label'].forEach(id => {
      document.getElementById(id).addEventListener('input', () => runReconciliation('rule_edit'));
    });

    document.querySelectorAll('.tab-btn[data-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.filter = btn.dataset.filter;
        syncFilterButtons();
        renderTable();
      });
    });

    document.getElementById('btn-download-csv').addEventListener('click', () => {
      if (!state.result) return;
      const csv = Engine.toReconciledCsv(state.result);
      triggerDownload('reconciled-hearing-ledger.csv', csv, 'text/csv;charset=utf-8');
      pushEvent('hp_packet_download', {
        format: 'csv',
        row_count: state.result.summary.rowCount,
        real_receipt_count: state.realReceiptCount
      });
    });

    document.getElementById('btn-open-pdf-sample').addEventListener('click', openPrintableSample);

    // Run initial sample render without counting it as an active user run
    runReconciliation('init');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
