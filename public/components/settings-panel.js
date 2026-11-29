/*
 * settings-panel.js — แท็บ "การตั้งค่า"
 * 1) แหล่งข้อมูลซันเดย์ & ค่ายผู้ประสาน
 * 2) ช่องทางเข้าถึงระยะไกล 4 โหมด (แก้ได้เฉพาะบนคอมหลัก) + ลิงก์/QR
 * 3) จับคู่มือถือ & รายชื่ออุปกรณ์ + เพิกถอนสิทธิ์
 * 4) โปรแกรม Windows (เฉพาะเมื่อเปิดผ่านแอปเดสก์ท็อป)
 * 5) ความปลอดภัย & สำรองข้อมูล
 */
(function (global) {
  'use strict';

  var MODE_ORDER = ['tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel', 'off'];
  var MODE_META = {
    'tailscale-funnel': {
      title: 'Tailscale Funnel',
      badge: 'ค่าเริ่มต้น · แนะนำ',
      desc: 'ฟรี · มือถือไม่ต้องลงแอป · TLS จบที่คอม (ลิงก์สาธารณะ ป้องกันด้วยระบบล็อกอิน + จับคู่ + rate limit/lockout)'
    },
    'tailscale-serve': {
      title: 'Tailscale ส่วนตัว (Serve)',
      badge: '',
      desc: 'ปลอดภัยสูงสุด ปิดจากสาธารณะ 100% · มือถือต้องลงแอป Tailscale'
    },
    'cloudflare-tunnel': {
      title: 'Cloudflare Tunnel (Named + Access)',
      badge: 'ยังไม่พร้อมใช้',
      desc: 'ต้องมีโดเมนส่วนตัว (~$11/ปี) + ลง cloudflared'
    },
    off: {
      title: 'ปิด (เฉพาะคอมหลัก)',
      badge: '',
      desc: 'ใช้งานเฉพาะบนเครื่องคอมหลักนี้ (127.0.0.1)'
    }
  };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function providerEntries(app) {
    return app.options && app.options.optionsByProvider ? app.options.optionsByProvider : {};
  }

  function coordinatorOptions(app, current) {
    var entries = providerEntries(app);
    var ids = Object.keys(entries);
    var html = ids.map(function (id) {
      return '<option value="' + esc(id) + '"' + (id === current ? ' selected' : '') + '>' +
        esc(entries[id].label || id) + '</option>';
    }).join('');
    if (current && ids.indexOf(current) === -1) {
      html += '<option value="' + esc(current) + '" selected>' + esc(current) + ' (ไม่มีในรายการ)</option>';
    }
    return html;
  }

  function modeOption(status, mode) {
    var options = (status && status.options) || [];
    for (var i = 0; i < options.length; i++) if (options[i].mode === mode) return options[i];
    return null;
  }

  function modeAvailable(mode, option, status) {
    if (mode === 'off') return true;
    if (option && typeof option.available === 'boolean') return option.available;
    if (mode === 'cloudflare-tunnel') return !!(status && status.cloudflare && status.cloudflare.configured);
    return true;
  }

  function modeUrl(mode, option, status) {
    if (option && option.url) return option.url;
    if (status && status.mode === mode && status.activeUrl) return status.activeUrl;
    return '';
  }

  var CLOUDFLARE_STEPS = [
    'ซื้อ/เชื่อมโดเมนส่วนตัวกับ Cloudflare (~$11/ปี)',
    'ติดตั้ง cloudflared บนเครื่องคอมหลัก',
    'สร้าง Named Tunnel (ไม่ใช้ Quick Tunnel ลิงก์สุ่ม) และผูก hostname',
    'เปิด Protect with Access ใน cloudflared ให้ตรวจ JWT ของแอป แล้วบังคับ HTTPS ที่ Cloudflare',
    'กลับมากด “ตรวจสถานะ” แล้วจึงเลือกโหมดนี้'
  ];

  function modeCards(app, status, selected) {
    var canManage = app.canManage();
    return MODE_ORDER.map(function (mode) {
      var meta = MODE_META[mode];
      var option = modeOption(status, mode);
      var available = modeAvailable(mode, option, status);
      var url = modeUrl(mode, option, status);
      var selectedMode = selected === mode;
      var disabled = !canManage || !available;
      var reason = option && option.reason;
      var steps = (option && option.setupSteps) || [];
      if (!steps.length && mode === 'cloudflare-tunnel' && !available) steps = CLOUDFLARE_STEPS;
      var body = '<label class="mode-card' + (selectedMode ? ' selected' : '') + (available ? '' : ' disabled') + '">' +
        '<input type="radio" name="remoteMode" value="' + esc(mode) + '" data-mode' +
        (selectedMode ? ' checked' : '') + (disabled ? ' disabled' : '') + '>' +
        '<span><span class="mode-title">' + esc(meta.title) +
        (mode === 'tailscale-funnel' ? ' <span class="pill primary">' + esc(meta.badge) + '</span>' : '') +
        (mode === 'cloudflare-tunnel' && !available ? ' <span class="pill warn">' + esc(meta.badge) + '</span>' : '') +
        (mode === status.mode ? ' <span class="pill ok">เปิดอยู่</span>' : '') +
        '</span><span class="mode-desc">' + esc(meta.desc) + '</span>' +
        (url ? '<span class="hint mono">' + esc(url) + '</span>' : '') +
        (mode === 'off' ? '<span class="hint">127.0.0.1:' + esc(status.port || '') + '</span>' : '') +
        (reason ? '<span class="mode-reason">' + esc(reason) + '</span>' : '') +
        (steps.length
          ? '<details><summary>ดูขั้นตอนตั้งค่า</summary><ol>' + steps.map(function (step) {
            return '<li>' + esc(step) + '</li>';
          }).join('') + '</ol></details>'
          : '') +
        '</span></label>';
      return body;
    }).join('');
  }

  function remoteFailureBox(app, status) {
    var failure = app.remoteError;
    if (!failure) return '';
    if (failure.mode !== 'tailscale-funnel' && failure.mode !== 'tailscale-serve') return '';
    var tailscale = (status && status.tailscale) || {};
    // กรณี logged out มีกล่องขั้นตอนด้านล่างอยู่แล้ว
    if (tailscale.loggedIn === false) return '';
    var title = failure.mode === 'tailscale-funnel'
      ? 'เปิด Tailscale Funnel ไม่สำเร็จ'
      : 'เปิด Tailscale ส่วนตัว (Serve) ไม่สำเร็จ';
    var steps = failure.mode === 'tailscale-funnel'
      ? [
        'เปิด Tailscale Admin Console แล้วไปที่ Access Controls (ACL): https://login.tailscale.com/admin/acls',
        'อนุญาต Funnel ให้เครื่องนี้ใน nodeAttrs (เพิ่ม attr “funnel” ให้เครื่องหรือ tag ที่ใช้)',
        'เปิด MagicDNS และ HTTPS Certificates ของ tailnet นี้',
        'ตรวจว่าคอมหลักล็อกอิน Tailscale อยู่ จากนั้นกด “ตรวจสถานะ”',
        'กลับมากด “บันทึกและสลับโหมด” อีกครั้ง'
      ]
      : [
        'ตรวจว่าโปรแกรม Tailscale บนคอมหลักล็อกอินบัญชีของคุณอยู่',
        'เปิด MagicDNS และ HTTPS Certificates ของ tailnet นี้',
        'ตรวจสิทธิ์การเข้าถึง tailnet ของอุปกรณ์นี้ใน Tailscale Admin Console',
        'กด “ตรวจสถานะ” แล้วกลับมาเลือกโหมดนี้ใหม่'
      ];
    return '<div class="steps" role="alert">' +
      '<strong>' + esc(title) + '</strong>' +
      '<p>' + esc(failure.message) + '</p>' +
      '<ol>' + steps.map(function (step) { return '<li>' + esc(step) + '</li>'; }).join('') + '</ol>' +
      '</div>';
  }

  function remoteSection(app, status) {
    var canManage = app.canManage();
    var selected = app.ui.selectedMode || (status && status.mode) || 'off';
    var activeUrl = status && status.activeUrl;
    var activeMode = (status && status.mode) || 'off';
    var activeMeta = MODE_META[activeMode] || MODE_META.off;
    var tailscale = (status && status.tailscale) || {};
    var qr = activeUrl
      ? '<div class="qr-box">' + global.OrcaQR.toSvg(activeUrl, { size: 168, label: 'QR ลิงก์เข้าถึงระยะไกล' }) + '</div>'
      : '<div class="qr-box empty">ยังไม่มีลิงก์ที่ใช้งาน<br>(โหมดปัจจุบัน: ' + esc(activeMeta.title) + ')</div>';

    return '<section class="settings-section" aria-labelledby="remoteTitle">' +
      '<div class="card-head"><h2 id="remoteTitle">2. ช่องทางเข้าถึงจากมือถือระยะไกล</h2>' +
      '<span class="pill">bind 127.0.0.1 เสมอ</span></div>' +
      '<p class="hint">เลือกช่องทางที่ต้องการ · เปิด/ปิดหรือเปลี่ยนโหมดการเข้าถึงระยะไกลได้เฉพาะบนเครื่องคอมหลักเท่านั้น</p>' +

      (canManage ? '' : '<div class="readonly-note">เพื่อความปลอดภัย การสร้างรหัสจับคู่มือถือและการเปิด/ปิดช่องทางระยะไกลทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น</div>') +

      '<div class="mode-list" role="radiogroup" aria-label="ช่องทางเข้าถึงระยะไกล">' + modeCards(app, status, selected) + '</div>' +
      remoteFailureBox(app, status) +

      (canManage
        ? '<div class="form-actions">' +
          '<button type="button" class="primary" data-save-mode' + (selected === activeMode ? ' disabled' : '') + '>บันทึกและสลับโหมด</button>' +
          '<button type="button" class="ghost" data-refresh-remote>↻ ตรวจสถานะ</button>' +
          '</div>'
        : '<div class="form-actions"><button type="button" class="ghost" data-refresh-remote>↻ ตรวจสถานะ</button></div>') +

      '<div class="remote-result">' + qr +
      '<div class="remote-info">' +
      '<div class="hint">ลิงก์ของโหมดที่เปิดอยู่ (' + esc(activeMeta.title) + '):</div>' +
      (activeUrl
        ? '<div class="link-box"><span class="link-value">' + esc(activeUrl) + '</span>' +
          '<button type="button" class="ghost small" data-copy-value="' + esc(activeUrl) + '">คัดลอกลิงก์</button></div>' +
          '<p class="faint">• สร้าง QR ในเครื่อง ไม่ส่งข้อมูลออก ไม่ใช้ CDN</p>'
        : '<p class="hint">' + (activeMode === 'off'
          ? 'โหมดปัจจุบันปิดอยู่ — เปิด Tailscale Funnel หรือ Serve เพื่อให้มือถือจากนอกบ้านเชื่อมต่อได้'
          : 'ยังไม่มีลิงก์สำหรับโหมดนี้ — กด “ตรวจสถานะ” อีกครั้ง') + '</p>') +
      (tailscale.installed && !tailscale.loggedIn
        ? '<div class="steps"><strong>Tailscale ติดตั้งแล้วแต่ยังไม่ได้ล็อกอิน</strong>' +
          '<ol>' +
          '<li>กดเปิด Tailscale ที่ System Tray เพื่อล็อกอินบัญชีของคุณ</li>' +
          '<li>เปิด MagicDNS ใน Tailscale Admin Console</li>' +
          '<li>เปิด HTTPS Certificates</li>' +
          '<li>เปิด Funnel ใน Tailscale ACL</li>' +
          '<li>กลับมากด “ตรวจสถานะ” อีกครั้ง</li>' +
          '</ol></div>'
        : '') +
      '</div></div>' +
      '</section>';
  }

  function devicesSection(app) {
    var canManage = app.canManage();
    var devices = app.devices();
    var list = devices.length
      ? '<ul class="device-list">' + devices.map(function (device) {
        return '<li>' +
          '<div><div class="device-name">' + esc(device.name || 'อุปกรณ์ไม่มีชื่อ') +
          (device.isCurrent ? ' <span class="pill ok">(เครื่องนี้)</span>' : '') + '</div>' +
          '<div class="device-meta">ใช้งานล่าสุด: ' + esc(app.formatRelative(device.lastUsedAt)) + '</div></div>' +
          '<div class="spacer"></div>' +
          (canManage || device.isCurrent
            ? '<button type="button" class="danger quiet small" data-revoke-device="' + esc(device.id) + '">เพิกถอนสิทธิ์</button>'
            : '') +
          '</li>';
      }).join('') + '</ul>'
      : '<p class="empty">ยังไม่มีอุปกรณ์ที่จับคู่ไว้</p>';

    return '<section class="settings-section" aria-labelledby="pairTitle">' +
      '<div class="card-head"><h2 id="pairTitle">3. การจับคู่มือถือ & อุปกรณ์ที่เชื่อมต่อไว้</h2>' +
      '<button type="button" class="ghost small" data-refresh-devices>↻ รีเฟรชรายชื่อ</button></div>' +
      '<p class="hint">จับคู่มือถือแบบ Orca (สแกน QR หรือวางรหัส ไม่ต้องพิมพ์รหัสผ่าน)</p>' +
      '<div class="form-actions">' +
      '<button type="button" class="primary" data-open-pairing' + (canManage ? '' : ' disabled') + '>+ จับคู่มือถือ' +
      (canManage ? ' (เฉพาะบนคอมหลัก)' : '') + '</button>' +
      (canManage ? '' : '<span class="hint">เปิดได้เฉพาะบนเครื่องคอมหลักเท่านั้น</span>') +
      '</div>' +
      '<h3 style="margin-top:16px">อุปกรณ์ที่จับคู่แล้ว (' + devices.length + ' เครื่อง)</h3>' +
      list +
      (canManage && devices.length
        ? '<div class="form-actions"><button type="button" class="danger quiet" data-revoke-all>เพิกถอนอุปกรณ์ที่จับคู่ทั้งหมด</button></div>'
        : '') +
      '</section>';
  }

  function windowsSection(app) {
    if (!app.isDesktop()) return '';
    var desktop = app.desktopSettings();
    var dataDir = (app.state && app.state.dataDir) || (app.health && app.health.dataDir) || '%USERPROFILE%\\.orca\\console-data';
    return '<section class="settings-section" aria-labelledby="winTitle">' +
      '<div class="card-head"><h2 id="winTitle">4. โปรแกรม Windows</h2></div>' +
      '<div class="card panel sub">' +
      '<div class="inline-fields">' +
      '<div class="field"><span>เวอร์ชันปัจจุบัน</span><div>' + esc(app.desktopVersion()) + '</div></div>' +
      '<button type="button" class="ghost small" data-check-updates>ตรวจหาอัปเดต</button>' +
      '</div>' +
      '<label class="check"><input type="checkbox" data-desktop-autostart' + (desktop.autoStart ? ' checked' : '') + '>' +
      '<span>เปิดอัตโนมัติพร้อม Windows (พับลง System Tray)</span></label>' +
      '<div class="inline-fields">' +
      '<div class="field" style="flex:1"><span>ตำแหน่งโฟลเดอร์ข้อมูล</span><code dir="ltr">' + esc(dataDir) + '</code></div>' +
      '<button type="button" class="ghost small" data-open-data-dir>เปิดโฟลเดอร์</button>' +
      '</div></div></section>';
  }

  function securitySection(app) {
    var canManage = app.canManage();
    var settings = (app.state && app.state.settings) || {};
    var requireOnPc = !(settings.auth && settings.auth.requirePasswordOnPc === false);
    var hasPassword = !(app.auth && app.auth.hasPassword === false);
    var policyControl = '<label class="check">' +
      '<input type="checkbox" data-pc-password-policy' +
      (requireOnPc ? ' checked' : '') + (canManage ? '' : ' disabled') + '>' +
      '<span>ต้องใช้รหัสผ่านเมื่อเปิดบนเครื่องคอมหลัก' +
      (canManage ? '' : ' (ปรับได้เฉพาะบนเครื่องคอมหลัก)') +
      '<br><span class="hint">เมื่อปิด คอมหลักเข้าได้อัตโนมัติ (การเข้าจากมือถือและช่องทางระยะไกลยังบังคับยืนยันตัวตนเสมอ); การปิดต้องกรอกรหัสผ่านปัจจุบันยืนยัน</span></span></label>';
    var missingPasswordBanner = canManage && !hasPassword
      ? '<div class="alert" role="status">ยังไม่ได้ตั้งรหัสผ่านสำรอง — มือถือที่ยังไม่ได้จับคู่จะล็อกอินด้วยรหัสผ่านไม่ได้จนกว่าจะตั้งรหัสผ่าน ' +
        '<button type="button" class="primary small" data-setup-backup-password style="margin-left:8px">ตั้งรหัสผ่านสำรอง</button></div>'
      : '';

    return '<section class="settings-section" aria-labelledby="secTitle">' +
      '<div class="card-head"><h2 id="secTitle">5. ความปลอดภัย & การสำรองข้อมูล</h2></div>' +
      policyControl +
      missingPasswordBanner +
      '<div class="form-actions">' +
      '<button type="button" class="ghost" data-change-password>เปลี่ยนรหัสผ่าน</button>' +
      '<button type="button" class="ghost" data-logout-password-sessions>ออกจากระบบทุกเซสชันรหัสผ่าน</button>' +
      '</div>' +
      '<p class="hint">ลืมรหัสผ่าน? รีเซ็ตได้เฉพาะที่เครื่องคอมหลักผ่านเมนู System Tray “รีเซ็ตรหัสผ่าน…” (หรือหยุดเซิร์ฟเวอร์ก่อนแล้วรัน <code>npm run reset-password</code> ใน Terminal)</p>' +
      '<div class="form-actions">' +
      '<button type="button" class="ghost" data-export-backup>ส่งออกข้อมูลสำรอง (.json)</button>' +
      '<button type="button" class="ghost" data-import-backup>นำเข้าข้อมูลสำรอง</button>' +
      '<input type="file" accept="application/json,.json" class="hidden" data-backup-file>' +
      '</div>' +
      '<p class="faint">ไฟล์สำรองไม่รวมรหัสอุปกรณ์ (devices.json), เซสชัน (sessions.json) และบันทึกความปลอดภัย (security-audit.jsonl)</p>' +
      '</section>';
  }

  // Section headings are written as "N. title"; renumber them by visible order so the
  // web build (no desktop-only "Windows" section) shows 1..N without a gap.
  function numberSections(html) {
    var n = 0;
    return html.replace(/(<h2[^>]*>)\d+\. /g, function (match, open) { n += 1; return open + n + '. '; });
  }

  function render(app) {
    var settings = app.state.settings || {};
    var status = app.remoteStatus();
    var providers = providerEntries(app);
    // Owner decision: the three data-source paths are editable on the PC only.
    var canEditPaths = app.canManage();
    return numberSections('<section aria-labelledby="settingsTitle">' +
      '<div class="section-title"><h2 id="settingsTitle">การตั้งค่า</h2></div>' +

      '<div class="card settings-section">' +
      '<div class="card-head"><h2>1. แหล่งข้อมูลและผู้ประสาน</h2>' +
      '<span class="hint">อ่านได้เฉพาะในโฟลเดอร์ที่อนุญาต ห้าม UNC</span></div>' +
      (canEditPaths ? '' : '<p class="hint">ไฟล์แหล่งข้อมูลทั้งสามเปลี่ยนได้เฉพาะบนเครื่องคอมหลักเท่านั้น</p>') +
      '<form data-settings-form novalidate>' +
      '<div class="settings-grid">' +
      (canEditPaths ? '<label class="field wide"><span>ไฟล์รายการตัวเลือก</span>' +
      '<input name="optionsPath" dir="ltr" value="' + esc(settings.optionsPath || '') + '" placeholder="%USERPROFILE%\\.orca\\bots\\sunday\\data\\departments.json"></label>' +
      '<label class="field"><span>ไฟล์เกณฑ์โควตา</span>' +
      '<input name="sundayThresholdsPath" dir="ltr" value="' + esc(settings.sundayThresholdsPath || '') + '"></label>' +
      '<label class="field"><span>ไฟล์ผลอ่านโควตาล่าสุด</span>' +
      '<input name="sundayLatestReadingPath" dir="ltr" value="' + esc(settings.sundayLatestReadingPath || '') + '"></label>' : '') +
      '<label class="field"><span>ค่ายของผู้ประสาน</span><select name="coordinatorProvider">' +
      coordinatorOptions(app, settings.coordinatorProvider) + '</select></label>' +
      '</div>' +
      '<div class="form-actions"><button type="submit" class="primary">บันทึกการตั้งค่า</button></div>' +
      '</form></div>' +

      '<div class="card settings-section">' + remoteSection(app, status) + '</div>' +
      '<div class="card settings-section">' + devicesSection(app) + '</div>' +
      (app.isDesktop() ? '<div class="card settings-section">' + windowsSection(app) + '</div>' : '') +
      '<div class="card settings-section">' + securitySection(app) + '</div>' +
      '</section>');
  }

  function openChangePassword(app) {
    // Owner decision: signing out every paired device is a PC-only action.
    var canSignOutAllDevices = !!app.isLoopbackDirect;
    var body = '<form data-change-password-form novalidate>' +
      '<label class="field"><span>รหัสผ่านปัจจุบัน</span>' +
      '<input type="password" data-current-password autocomplete="current-password" required></label>' +
      '<label class="field"><span>รหัสผ่านใหม่ (8–128 ตัวอักษร)</span>' +
      '<input type="password" data-new-password autocomplete="new-password" minlength="8" maxlength="128" required></label>' +
      '<label class="field"><span>ยืนยันรหัสผ่านใหม่</span>' +
      '<input type="password" data-confirm-password autocomplete="new-password" minlength="8" maxlength="128" required></label>' +
      (canSignOutAllDevices
        ? '<label class="check"><input type="checkbox" data-revoke-paired>' +
          '<span>ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย<br><span class="hint">ถ้าไม่ติ๊ก มือถือที่จับคู่ไว้จะใช้งานต่อได้ตามเดิม</span></span></label>'
        : '<p class="hint">การออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วยทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น ' +
          'จากมือถือคุณยังเปลี่ยนรหัสผ่านได้ แต่ต้องไม่เลือกตัวเลือกนี้</p>') +
      '<p class="form-error hidden" data-password-error></p>' +
      '</form>';

    return app.modal({
      title: 'เปลี่ยนรหัสผ่าน',
      bodyHtml: body,
      actions: [
        { label: 'ยกเลิก', value: null },
        { label: 'บันทึกรหัสผ่านใหม่', value: 'save', primary: true }
      ],
      beforeClose: function (value, root) {
        if (value !== 'save') return value;
        var form = root.querySelector('[data-change-password-form]');
        var currentPassword = form.querySelector('[data-current-password]').value;
        var newPassword = form.querySelector('[data-new-password]').value;
        var confirmPassword = form.querySelector('[data-confirm-password]').value;
        var error = root.querySelector('[data-password-error]');
        var revokePaired = form.querySelector('[data-revoke-paired]');
        function fail(message) { error.textContent = message; error.classList.remove('hidden'); return false; }
        if (!currentPassword) return fail('กรุณากรอกรหัสผ่านปัจจุบัน');
        if (newPassword.length < 8 || newPassword.length > 128) return fail('รหัสผ่านใหม่ต้องมี 8–128 ตัวอักษร');
        if (newPassword !== confirmPassword) return fail('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน');
        return {
          currentPassword: currentPassword,
          newPassword: newPassword,
          signOutAllDevices: !!revokePaired && revokePaired.checked
        };
      }
    }).then(function (payload) {
      if (!payload) return;
      return app.changePassword(payload);
    });
  }

  function openDisablePcPassword(app) {
    var body = '<form data-pc-policy-form novalidate>' +
      '<p class="hint">การปิดการถามรหัสผ่านบนเครื่องคอมหลักช่วยให้คอมเครื่องนี้เข้าใช้งานอัตโนมัติ (มือถือและช่องทางระยะไกลยังบังคับยืนยันตัวตนเสมอ) กรุณากรอกรหัสผ่านปัจจุบันเพื่อยืนยัน</p>' +
      '<label class="field"><span>รหัสผ่านปัจจุบัน</span>' +
      '<input type="password" data-pc-policy-password autocomplete="current-password" required></label>' +
      '<p class="form-error hidden" data-pc-policy-error></p>' +
      '</form>';

    var ctx = null;
    var busy = false;
    return app.modal({
      title: 'ยืนยันการปิดรหัสผ่านบนเครื่องคอมหลัก',
      bodyHtml: body,
      actions: [
        { label: 'ยกเลิก', value: null },
        { label: 'ยืนยันปิดการถามรหัสผ่านบนคอม', value: 'confirm', primary: true }
      ],
      onMount: function (dialog, api) { ctx = api; },
      // The dialog stays open until the server accepts the password; every failure
      // (wrong password, lockout, rate limit) is shown inline and the field is cleared.
      // While the request is pending nothing can dismiss it (Cancel, X, Esc, backdrop
      // all pass through here), so a late success can never land after the dialog is gone.
      beforeClose: function (value, root) {
        if (busy) return false;
        if (value !== 'confirm') return value;
        var input = root.querySelector('[data-pc-policy-password]');
        var error = root.querySelector('[data-pc-policy-error]');
        function setBusy(on) {
          busy = on;
          var controls = root.querySelectorAll('button, input');
          for (var i = 0; i < controls.length; i++) controls[i].disabled = on;
          if (typeof root.setAttribute === 'function') root.setAttribute('aria-busy', on ? 'true' : 'false');
        }
        function fail(message) {
          error.textContent = message;
          error.classList.remove('hidden');
          if (input) { input.value = ''; }
        }
        var password = input ? input.value : '';
        if (!password) { fail('กรุณากรอกรหัสผ่านปัจจุบัน'); if (input) input.focus(); return false; }
        error.classList.add('hidden');
        setBusy(true);
        app.setPcPasswordPolicy(false, password, fail).catch(function (e) {
          fail((e && e.message) || 'ปิดการถามรหัสผ่านไม่สำเร็จ');
          return false;
        }).then(function (ok) {
          setBusy(false);
          if (ok && ctx) ctx.close('done');
          else if (input) input.focus();
        });
        return false;
      }
    }).then(function (result) {
      if (result !== 'done') app.renderView();
    });
  }

  function openSetupBackupPassword(app) {
    var body = '<form data-setup-backup-password-form novalidate>' +
      '<label class="field"><span>รหัสผ่านใหม่ (8–128 ตัวอักษร)</span>' +
      '<input type="password" data-backup-new-password autocomplete="new-password" minlength="8" maxlength="128" required></label>' +
      '<label class="field"><span>ยืนยันรหัสผ่านใหม่</span>' +
      '<input type="password" data-backup-confirm-password autocomplete="new-password" minlength="8" maxlength="128" required></label>' +
      '<p class="form-error hidden" data-backup-password-error></p>' +
      '</form>';

    return app.modal({
      title: 'ตั้งรหัสผ่านสำรอง',
      bodyHtml: body,
      actions: [
        { label: 'ยกเลิก', value: null },
        { label: 'ตั้งรหัสผ่าน', value: 'save', primary: true }
      ],
      beforeClose: function (value, root) {
        if (value !== 'save') return value;
        var newPass = root.querySelector('[data-backup-new-password]').value;
        var confirmPass = root.querySelector('[data-backup-confirm-password]').value;
        var error = root.querySelector('[data-backup-password-error]');
        if (newPass.length < 8 || newPass.length > 128) {
          error.textContent = 'รหัสผ่านต้องมี 8–128 ตัวอักษร';
          error.classList.remove('hidden');
          return false;
        }
        if (newPass !== confirmPass) {
          error.textContent = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
          error.classList.remove('hidden');
          return false;
        }
        return newPass;
      }
    }).then(function (password) {
      if (!password) return;
      return app.setupBackupPassword(password);
    });
  }

  global.OrcaSettingsPanel = {
    render: render,
    bind: function (root, app) {
      root.onclick = function (event) {
        var button = event.target.closest('button');
        if (!button) return;
        if (button.hasAttribute('data-copy-value')) {
          app.copy(button.getAttribute('data-copy-value'));
          return;
        }
        if (button.hasAttribute('data-refresh-remote')) { app.refreshRemote(); return; }
        if (button.hasAttribute('data-save-mode')) {
          var checkedMode = root.querySelector('input[data-mode]:checked');
          app.applyRemoteMode(checkedMode ? checkedMode.value : app.ui.selectedMode);
          return;
        }
        if (button.hasAttribute('data-open-pairing')) { app.openPairing(); return; }
        if (button.hasAttribute('data-refresh-devices')) { app.refreshDevices(); return; }
        if (button.hasAttribute('data-revoke-device')) { app.revokeDevice(button.getAttribute('data-revoke-device')); return; }
        if (button.hasAttribute('data-revoke-all')) { app.revokeAllDevices(); return; }
        if (button.hasAttribute('data-change-password')) { openChangePassword(app); return; }
        if (button.hasAttribute('data-setup-backup-password')) { openSetupBackupPassword(app); return; }
        if (button.hasAttribute('data-logout-password-sessions')) { app.logoutPasswordSessions(); return; }
        if (button.hasAttribute('data-export-backup')) { app.exportBackup(); return; }
        if (button.hasAttribute('data-import-backup')) {
          var input = root.querySelector('[data-backup-file]');
          if (input) input.click();
          return;
        }
        if (button.hasAttribute('data-check-updates')) { app.checkUpdates(); return; }
        if (button.hasAttribute('data-open-data-dir')) { app.openDataDir(); return; }
      };

      root.onchange = function (event) {
        var target = event.target;
        if (target.matches('[data-mode]')) {
          app.ui.selectedMode = target.value;
          app.renderView();
          return;
        }
        if (target.matches('[data-desktop-autostart]')) {
          app.saveDesktopSettings({ autoStart: target.checked });
          return;
        }
        if (target.matches('[data-pc-password-policy]')) {
          if (!app.canManage()) { app.renderView(); return; }
          if (!target.checked) {
            target.checked = true;
            openDisablePcPassword(app);
          } else {
            app.setPcPasswordPolicy(true);
          }
          return;
        }
        if (target.matches('[data-backup-file]')) {
          var file = target.files && target.files[0];
          if (file) app.importBackup(file);
          target.value = '';
        }
      };

      root.onsubmit = function (event) {
        var form = event.target.closest('[data-settings-form]');
        if (!form) return;
        event.preventDefault();
        var patch = { coordinatorProvider: form.elements.coordinatorProvider.value };
        if (app.canManage()) {
          patch.optionsPath = form.elements.optionsPath.value.trim();
          patch.sundayThresholdsPath = form.elements.sundayThresholdsPath.value.trim();
          patch.sundayLatestReadingPath = form.elements.sundayLatestReadingPath.value.trim();
        }
        app.saveSettings(patch);
      };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
