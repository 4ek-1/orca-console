/*
 * blocked-panel.js — แท็บ "รายการห้ามใช้"
 * - รายการห้ามใช้ส่วนกลาง (settings.globalBlocked) มีผลกับทุกแผนกและบอทผู้ประสาน
 * - สรุปรายการห้ามใช้เฉพาะแผนก (แก้ไขได้ในการ์ดแผนก)
 */
(function (global) {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function providerIds(app) {
    return Object.keys((app.options && app.options.optionsByProvider) || {});
  }

  function providerLabel(app, id) {
    var entry = app.options && app.options.optionsByProvider && app.options.optionsByProvider[id];
    return (entry && entry.label) || id;
  }

  function modelOptions(app, provider) {
    var entry = app.options && app.options.optionsByProvider && app.options.optionsByProvider[provider];
    var models = ((entry && entry.models) || []).map(function (model) { return model.id; });
    return ['*'].concat(models);
  }

  function effortOptions(app, provider) {
    var entry = app.options && app.options.optionsByProvider && app.options.optionsByProvider[provider];
    var values = {};
    ((entry && entry.models) || []).forEach(function (model) {
      (model.efforts || []).forEach(function (effort) { values[effort] = true; });
    });
    return ['*'].concat(Object.keys(values));
  }

  function ruleText(rule) {
    return '<strong>' + esc(rule.provider) + ' / ' + (rule.model === '*' ? 'ทุกโมเดล (*)' : esc(rule.model)) +
      ' / ' + (rule.effort === '*' ? 'ทุก effort (*)' : esc(rule.effort)) + '</strong>' +
      (rule.reason ? '<div class="reason">“' + esc(rule.reason) + '”</div>' : '');
  }

  function globalRules(app) {
    var rules = (app.state.settings && app.state.settings.globalBlocked) || [];
    if (!rules.length) return '<p class="empty">ยังไม่มีกฎส่วนกลาง</p>';
    return '<ul class="blocked-list">' + rules.map(function (rule, index) {
      return '<li><div class="rule-text">' + ruleText(rule) + '</div>' +
        '<button type="button" class="danger quiet small" data-remove-global-rule="' + index + '">ลบกฎ</button></li>';
    }).join('') + '</ul>';
  }

  function deptSummary(app) {
    var groups = [];
    Object.keys(app.profile.departments || {}).forEach(function (key) {
      var rules = app.profile.departments[key].blocked || [];
      if (!rules.length) return;
      var def = app.departmentDefinition(key);
      groups.push('<li><div class="rule-text"><strong>' + esc(def.label) + '</strong>' +
        '<ul class="blocked-list" style="margin-top:6px">' + rules.map(function (rule) {
          return '<li><div class="rule-text">' + ruleText(rule) + '</div></li>';
        }).join('') + '</ul></div></li>');
    });
    if (!groups.length) return '<p class="empty">(ยังไม่มีกฎเฉพาะแผนก)</p>';
    return '<ul class="blocked-list">' + groups.join('') + '</ul>';
  }

  function render(app) {
    var providers = providerIds(app);
    var firstProvider = providers[0] || '';
    return '<section aria-labelledby="blockedTitle">' +
      '<div class="section-title"><h2 id="blockedTitle">รายการห้ามใช้</h2></div>' +
      '<div class="card">' +
      '<div class="card-head"><h3>รายการห้ามใช้ส่วนกลาง</h3></div>' +
      '<p class="hint">ห้ามบอทหรือระบบ Auto-pick (จัดลำดับอัตโนมัติตามโควตา) เลือกตัวเลือกเหล่านี้เอง — มีผลกับทุกแผนกและบอทผู้ประสาน</p>' +
      '<form data-global-rule-form novalidate>' +
      '<div class="rule-form">' +
      '<label class="field"><span>ค่าย</span><select name="provider" data-rule-provider>' +
      providers.map(function (id) {
        return '<option value="' + esc(id) + '"' + (id === firstProvider ? ' selected' : '') + '>' + esc(providerLabel(app, id)) + '</option>';
      }).join('') + '</select></label>' +
      '<label class="field"><span>โมเดล</span><select name="model" data-rule-model>' +
      modelOptions(app, firstProvider).map(function (model) {
        return '<option value="' + esc(model) + '">' + esc(model === '*' ? 'ทั้งหมด (*)' : model) + '</option>';
      }).join('') + '</select></label>' +
      '<label class="field"><span>Effort</span><select name="effort" data-rule-effort>' +
      effortOptions(app, firstProvider).map(function (effort) {
        return '<option value="' + esc(effort) + '">' + esc(effort === '*' ? 'ทั้งหมด (*)' : effort) + '</option>';
      }).join('') + '</select></label>' +
      '<label class="field reason-field"><span>เหตุผล (ไม่บังคับ)</span><input name="reason" data-rule-reason maxlength="160" placeholder="เช่น AI Harness ห้ามใช้ ultra"></label>' +
      '<button type="submit" class="primary">+ เพิ่มกฎ</button>' +
      '</div></form>' +
      globalRules(app) +
      '</div>' +

      '<div class="card">' +
      '<div class="card-head"><h3>สรุปรายการห้ามใช้เฉพาะแผนก</h3>' +
      '<span class="hint">ตั้งค่าเพิ่ม/ลบได้ในแผง “ตั้งค่าขั้นสูง” ของแต่ละการ์ดแผนก</span></div>' +
      deptSummary(app) +
      '</div></section>';
  }

  function updateModelSelects(root, app, provider) {
    var model = root.querySelector('[data-rule-model]');
    var effort = root.querySelector('[data-rule-effort]');
    if (model) {
      model.innerHTML = modelOptions(app, provider).map(function (value) {
        return '<option value="' + esc(value) + '">' + esc(value === '*' ? 'ทั้งหมด (*)' : value) + '</option>';
      }).join('');
    }
    if (effort) {
      effort.innerHTML = effortOptions(app, provider).map(function (value) {
        return '<option value="' + esc(value) + '">' + esc(value === '*' ? 'ทั้งหมด (*)' : value) + '</option>';
      }).join('');
    }
  }

  function newRuleId() {
    return 'blk-' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36);
  }

  function openRuleEditor(app, opts) {
    var provider = providerIds(app)[0] || '';
    var body = '<form data-dept-rule-form novalidate>' +
      '<label class="field"><span>ค่าย</span><select data-rule-provider>' +
      providerIds(app).map(function (id) {
        return '<option value="' + esc(id) + '"' + (id === provider ? ' selected' : '') + '>' + esc(providerLabel(app, id)) + '</option>';
      }).join('') + '</select></label>' +
      '<div class="settings-grid">' +
      '<label class="field"><span>โมเดล</span><select data-rule-model>' +
      modelOptions(app, provider).map(function (value) {
        return '<option value="' + esc(value) + '">' + esc(value === '*' ? 'ทั้งหมด (*)' : value) + '</option>';
      }).join('') + '</select></label>' +
      '<label class="field"><span>Effort</span><select data-rule-effort>' +
      effortOptions(app, provider).map(function (value) {
        return '<option value="' + esc(value) + '">' + esc(value === '*' ? 'ทั้งหมด (*)' : value) + '</option>';
      }).join('') + '</select></label>' +
      '</div>' +
      '<label class="field"><span>เหตุผล (ไม่บังคับ)</span><input data-rule-reason maxlength="160" placeholder="เช่น AI Harness ห้ามใช้ ultra"></label>' +
      '<p class="form-error hidden" data-rule-error>กรุณาเลือกค่ายก่อน</p>' +
      '</form>';

    return app.modal({
      title: 'เพิ่มกฎห้ามใช้เฉพาะแผนก',
      bodyHtml: body,
      actions: [
        { label: 'ยกเลิก', value: null },
        { label: '+ เพิ่มกฎ', value: 'save', primary: true }
      ],
      onMount: function (root) {
        var providerSelect = root.querySelector('[data-rule-provider]');
        providerSelect.addEventListener('change', function () {
          updateModelSelects(root, app, providerSelect.value);
        });
      },
      beforeClose: function (value, root) {
        if (value !== 'save') return value;
        var form = root.querySelector('[data-dept-rule-form]');
        var rule = {
          id: newRuleId(),
          provider: form.querySelector('[data-rule-provider]').value,
          model: form.querySelector('[data-rule-model]').value || '*',
          effort: form.querySelector('[data-rule-effort]').value || '*',
          reason: form.querySelector('[data-rule-reason]').value.trim()
        };
        if (!rule.provider) {
          root.querySelector('[data-rule-error]').classList.remove('hidden');
          return false;
        }
        return { rule: rule };
      }
    }).then(function (result) {
      if (!result || !result.rule) return;
      var dept = app.profile.departments[opts.deptKey];
      if (!dept) return;
      dept.blocked = dept.blocked || [];
      dept.blocked.push(result.rule);
      app.touch();
      app.renderDepartmentCard(opts.deptKey);
      app.renderView();
      app.toast('เพิ่มกฎห้ามใช้เฉพาะแผนกแล้ว (ยังไม่บันทึกโปรไฟล์)');
    });
  }

  global.OrcaBlockedPanel = {
    render: render,
    openRuleEditor: openRuleEditor,
    bind: function (root, app) {
      root.onchange = function (event) {
        var providerSelect = event.target.closest('[data-rule-provider]');
        if (!providerSelect) return;
        updateModelSelects(root, app, providerSelect.value);
      };
      root.onclick = function (event) {
        var button = event.target.closest('button');
        if (!button) return;
        if (button.hasAttribute('data-remove-global-rule')) {
          var index = Number(button.getAttribute('data-remove-global-rule'));
          var rules = ((app.state.settings && app.state.settings.globalBlocked) || []).slice();
          rules.splice(index, 1);
          app.saveGlobalBlocked(rules);
          return;
        }
        if (button.hasAttribute('data-remove-dept-rule')) {
          var deptKey = button.getAttribute('data-dept');
          var dept = app.profile.departments[deptKey];
          if (!dept) return;
          dept.blocked.splice(Number(button.getAttribute('data-remove-dept-rule')), 1);
          app.touch();
          app.renderView();
        }
      };
      root.onsubmit = function (event) {
        var form = event.target.closest('[data-global-rule-form]');
        if (!form) return;
        event.preventDefault();
        var provider = form.querySelector('[data-rule-provider]').value;
        var rule = {
          id: newRuleId(),
          provider: provider,
          model: form.querySelector('[data-rule-model]').value || '*',
          effort: form.querySelector('[data-rule-effort]').value || '*',
          reason: form.querySelector('[data-rule-reason]').value.trim()
        };
        if (!provider) { app.toast('กรุณาเลือกค่าย', 'danger'); return; }
        var rules = ((app.state.settings && app.state.settings.globalBlocked) || []).slice();
        rules.push(rule);
        app.saveGlobalBlocked(rules).then(function (saved) {
          if (!saved) return;
          form.reset();
          var providerSelect = form.querySelector('[data-rule-provider]');
          if (providerSelect) updateModelSelects(root, app, providerSelect.value);
        });
      };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
