/*
 * departments-panel.js — แท็บ "จัดการแผนก"
 * ดึงรายชื่ออัตโนมัติจาก Orca (ผ่าน GET /api/departments) + เปลี่ยนชื่อ/ซ่อน/เพิ่มแผนกเอง
 */
(function (global) {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function render(app) {
    var config = app.departmentsConfig();
    var list = app.departmentList();
    return '<section aria-labelledby="deptTitle">' +
      '<div class="section-title"><h2 id="deptTitle">จัดการแผนก</h2>' +
      '<button type="button" class="ghost" data-sync-departments>↻ ซิงก์จาก Orca</button></div>' +
      '<div class="card">' +
      '<p class="hint">ดึงจากรายชื่อบอทใน Orca อัตโนมัติ (บอทใหม่จะขึ้นเอง)' +
      (config.syncedAt ? ' — ซิงก์ล่าสุด ' + esc(app.formatRelative(config.syncedAt)) : '') + '</p>' +
      (list.length
        ? '<ul class="dept-manage-list">' + list.map(function (dept) {
          return '<li data-dept-key="' + esc(dept.key) + '" data-hidden="' + (dept.hidden ? 'true' : 'false') + '">' +
            '<div><strong>' + esc(dept.label) + '</strong>' +
            '<div class="meta">' + (dept.bot ? 'บอท: ' + esc(dept.bot) + ' · ' : '') +
            (dept.custom ? 'เพิ่มเอง' : 'จาก Orca') + '</div></div>' +
            '<div class="spacer"></div>' +
            '<button type="button" class="ghost small" data-rename-dept="' + esc(dept.key) + '">แก้ชื่อ</button>' +
            '<button type="button" class="' + (dept.hidden ? 'ghost' : 'quiet') + ' small" data-toggle-dept="' + esc(dept.key) + '">' +
            (dept.hidden ? '○ ซ่อนอยู่' : '● แสดง') + '</button>' +
            '</li>';
        }).join('') + '</ul>'
        : '<p class="empty">ยังไม่พบรายชื่อแผนก — กด “ซิงก์จาก Orca” หรือเพิ่มแผนกเองด้านล่าง</p>') +
      '</div>' +

      '<div class="card">' +
      '<div class="card-head"><h3>+ เพิ่มแผนกเอง</h3>' +
      '<span class="hint">เก็บใน %USERPROFILE%\\.orca\\console-data เท่านั้น</span></div>' +
      '<form data-add-dept-form novalidate>' +
      '<div class="add-dept-form">' +
      '<label class="field"><span>ชื่อแผนก</span><input name="label" maxlength="60" placeholder="แผนกทดสอบพิเศษ" required></label>' +
      '<label class="field"><span>รหัส</span><input name="key" maxlength="40" placeholder="qa-custom" pattern="[A-Za-z0-9_-]+" required></label>' +
      '<button type="submit" class="primary">+ เพิ่ม</button>' +
      '</div></form>' +
      '</div></section>';
  }

  function bind(root, app) {
    root.onclick = function (event) {
      var button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-sync-departments')) {
        app.syncDepartments();
        return;
      }
      if (button.hasAttribute('data-toggle-dept')) {
        var key = button.getAttribute('data-toggle-dept');
        var config = app.departmentsConfig();
        var hidden = config.hidden.slice();
        var index = hidden.indexOf(key);
        if (index === -1) hidden.push(key); else hidden.splice(index, 1);
        app.saveDepartmentsConfig({ hidden: hidden });
        return;
      }
      if (button.hasAttribute('data-rename-dept')) {
        var renameKey = button.getAttribute('data-rename-dept');
        var def = app.departmentDefinition(renameKey);
        app.prompt({
          title: 'แก้ชื่อแผนก',
          label: 'ชื่อที่แสดง',
          value: def.label,
          maxlength: 60,
          placeholder: def.label,
          confirmLabel: 'บันทึกชื่อ'
        }).then(function (name) {
          if (name == null) return;
          var trimmed = String(name).trim();
          if (!trimmed) { app.toast('กรุณากรอกชื่อแผนก', 'danger'); return; }
          var config2 = app.departmentsConfig();
          var overrides = Object.assign({}, config2.overrides);
          overrides[renameKey] = Object.assign({}, overrides[renameKey] || {}, { label: trimmed });
          app.saveDepartmentsConfig({ overrides: overrides });
        });
      }
    };

    root.onsubmit = function (event) {
      var form = event.target.closest('[data-add-dept-form]');
      if (!form) return;
      event.preventDefault();
      var label = form.elements.label.value.trim();
      var key = form.elements.key.value.trim();
      if (!label) { app.toast('กรุณากรอกชื่อแผนก', 'danger'); return; }
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(key)) { app.toast('รหัสแผนกใช้ได้เฉพาะ A–Z, 0–9, - และ _', 'danger'); return; }
      if (app.departmentDefinition(key) && app.departmentList().some(function (dept) { return dept.key === key; })) {
        app.toast('มีรหัสแผนกนี้อยู่แล้ว', 'danger');
        return;
      }
      var config = app.departmentsConfig();
      var custom = (config.custom || []).slice();
      custom.push({ key: key, label: label, bot: '' });
      app.saveDepartmentsConfig({ custom: custom }).then(function (ok) {
        if (ok) form.reset();
      });
    };
  }

  global.OrcaDepartmentsPanel = { render: render, bind: bind };
})(typeof window !== 'undefined' ? window : globalThis);
