/*
 * quota-strip.js — แถบโควตาปัจจุบัน
 * แสดงสถานะ ready / high / reserve (สำรองผู้ประสาน — ห้ามคนทำ) / stop (หยุดรอรีเซ็ต)
 * และหน้าต่างเดือน (monthly) สำหรับค่ายที่มี
 */
(function (global) {
  'use strict';

  var PROVIDER_LABELS = {
    claude: 'Claude',
    codex: 'Codex',
    opencodeGo: 'OpenCode Go',
    antigravity: 'Antigravity'
  };

  var POOL_LABELS = {
    flash: 'AG Gemini',
    argon: 'AG Claude/GPT'
  };

  var STATUS = {
    ready: { label: 'พร้อม', cls: 'ok' },
    high: { label: 'สูง', cls: 'warn' },
    reserve: { label: 'สำรองผู้ประสาน', cls: 'warn', unit: 'reserve' },
    stop: { label: 'ถึงเกณฑ์หยุด (รอรีเซ็ต)', cls: 'danger', unit: 'stop' },
    unreadable: { label: 'อ่านไม่ได้', cls: 'danger', unit: 'stop' }
  };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function pct(window) {
    if (!window || typeof window.usedPercent !== 'number') return null;
    return Math.round(window.usedPercent * 10) / 10 + '%';
  }

  function unitName(unit) {
    if (unit.provider === 'antigravity' && unit.pool) {
      return POOL_LABELS[unit.pool] || ('AG ' + unit.pool);
    }
    return PROVIDER_LABELS[unit.provider] || unit.provider;
  }

  function windowsText(unit) {
    var parts = [];
    var five = pct(unit.fiveHour);
    var weekly = pct(unit.weekly);
    var monthly = pct(unit.monthly);
    if (five != null) parts.push('5ชม. ' + five);
    if (weekly != null) parts.push('สัปดาห์ ' + weekly);
    if (monthly != null) parts.push('เดือน ' + monthly);
    return parts.length ? parts.join(' | ') : 'ยังไม่มีข้อมูลหน้าต่างโควตา';
  }

  function render(app) {
    var quota = app.quota();
    var head = '<div class="quota-inner">';
    if (!quota) {
      return '<div class="quota-inner"><span class="quota-empty">ยังไม่มีข้อมูลโควตา</span></div>';
    }
    var units = quota.units || [];
    var status = quota.source === 'unavailable' ? 'danger' : (quota.stale ? 'warn' : 'ok');
    var sourceLabel = quota.source === 'sunday-file' ? 'ซันเดย์' : quota.source === 'orca-cli' ? 'Orca CLI' : 'ไม่พร้อม';
    var headHtml = '<div class="quota-head" style="flex:1 0 100%">' +
      '<span class="pill ' + status + '">โควตา · ' + esc(sourceLabel) + '</span>' +
      '<span class="quota-empty">อัปเดตเมื่อ ' + esc(app.formatRelative(quota.fetchedAt)) + '</span>' +
      (quota.stale ? ' <span class="pill warn">ข้อมูลเก่า</span>' : '') +
      '<span class="spacer"></span>' +
      '<button type="button" class="ghost small" data-quota-refresh>↻ รีเฟรช</button>' +
      '</div>';

    if (!quota.thresholdsLoaded) {
      headHtml += '<div class="alert warn" style="flex:1 0 100%;margin:6px 0">อ่านไฟล์เกณฑ์โควตาของซันเดย์ไม่ได้ — Auto-pick จะคงลำดับที่ตั้งไว้เดิม</div>';
    }
    if (quota.error) {
      headHtml += '<div class="alert danger" style="flex:1 0 100%;margin:6px 0">' + esc(quota.error) + '</div>';
    }
    var unitsHtml = units.length ? units.map(function (unit) {
      var meta = STATUS[unit.status] || { label: unit.status, cls: '' };
      var title = unit.status === 'reserve'
        ? 'สำรองผู้ประสาน (คนทำ/คนตรวจห้ามใช้ · ผู้ประสานทำงานต่อได้)'
        : meta.label;
      var note = unit.status === 'reserve'
        ? '<div class="quota-note">คนทำ/คนตรวจห้ามใช้ · ผู้ประสานทำงานต่อได้</div>'
        : '';
      return '<div class="quota-unit ' + esc(meta.unit || unit.status || '') + '">' +
        '<div class="unit-head"><span class="unit-name">' + esc(unitName(unit)) + '</span>' +
        '<span class="pill ' + esc(meta.cls) + '" title="' + esc(title) + '">' + esc(meta.label) + '</span></div>' +
        '<div class="windows">' + esc(windowsText(unit)) + '</div>' +
        note +
        '</div>';
    }).join('') : '<span class="quota-empty">ยังไม่มีข้อมูลค่ายในโควตา</span>';

    return head + headHtml + unitsHtml + '</div>';
  }

  function bind(root, app) {
    root.onclick = function (event) {
      var button = event.target.closest('[data-quota-refresh]');
      if (!button) return;
      app.refreshQuota(button);
    };
  }

  global.OrcaQuotaStrip = { render: render, bind: bind };
})(typeof window !== 'undefined' ? window : globalThis);
