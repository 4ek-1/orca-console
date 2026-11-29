/*
 * department-card.js — การ์ดแผนก: คนทำ/คนตรวจ, ตั้งค่าขั้นสูง
 * (ยกระดับ, ผู้ประสานตัดสินเอง, Swarm, Auto-pick, รายการห้ามใช้เฉพาะแผนก)
 */
(function (global) {
  'use strict';

  var CL = null;
  var STANDARD_EFFORTS = ['low', 'medium', 'high'];

  function cl() {
    if (!CL) CL = global.OrcaChoiceList;
    return CL;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function number(value, fallback) {
    var parsed = Number(value);
    return isFinite(parsed) ? parsed : fallback;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function deptOf(app, key) {
    return app.profile.departments[key] || (app.profile.departments[key] = app.emptyDepartment());
  }

  function listOf(dept, name) {
    if (name === 'escalationWorkers') {
      var escalation = dept.escalation;
      if (!Array.isArray(escalation.escalationWorkers)) escalation.escalationWorkers = [];
      return escalation.escalationWorkers;
    }
    if (!Array.isArray(dept[name])) dept[name] = [];
    return dept[name];
  }

  function mainModel(app, dept) {
    var first = dept.workers && dept.workers[0];
    if (!first) return '';
    return first.model || '';
  }

  function maxEffortOptions(app, dept, current) {
    var first = dept.workers && dept.workers[0];
    var list = first ? cl().efforts(app.options, first.provider, first.model) : [];
    if (!list.length) list = STANDARD_EFFORTS.slice();
    if (current && list.indexOf(current) === -1) list = list.concat([current]);
    return list;
  }

  function toggleRow(checked, attrs, label, description) {
    return '<label class="check"><input type="checkbox" ' + attrs + (checked ? ' checked' : '') + '>' +
      '<span><strong>' + esc(label) + '</strong>' +
      (description ? '<br><span class="hint">' + esc(description) + '</span>' : '') +
      '</span></label>';
  }

  function blockedRules(app, dept) {
    var rules = dept.blocked || [];
    if (!rules.length) return '<p class="empty">ยังไม่มีกฎเฉพาะแผนก — ใช้รายการห้ามใช้ส่วนกลางร่วมด้วย</p>';
    return '<ul class="blocked-list">' + rules.map(function (rule, index) {
      return '<li>' +
        '<div class="rule-text"><strong>' + esc(rule.provider) + ' / ' + esc(rule.model || '*') +
        ' / ' + esc(rule.effort || '*') + '</strong>' +
        (rule.reason ? '<div class="reason">“' + esc(rule.reason) + '”</div>' : '') + '</div>' +
        '<button type="button" class="danger quiet small" data-remove-dept-rule="' + index + '">ลบกฎ</button>' +
        '</li>';
    }).join('') + '</ul>';
  }

  function renderChoiceSection(app, key, dept, listName, title) {
    return '<div class="subhead"><h3>' + esc(title) + '</h3>' +
      (listName === 'workers'
        ? '<span class="hint">ลำดับการใช้งาน หลัก 1 + สำรองสูงสุด 10</span>'
        : '') +
      '</div>' +
      cl().render({
        listName: listName,
        items: listOf(dept, listName),
        options: app.options,
        maxTotal: 11,
        minSlots: 3
      });
  }

  function summaryText(dept) {
    var escfg = dept.escalation || {};
    var swarm = dept.swarm || {};
    var auto = dept.autoPick || {};
    var parts = [];
    parts.push('ยกระดับ(' + number(escfg.failThreshold, 2) + ' รอบ → ' +
      (escfg.strategy === 'fallback_list' ? 'ใช้รายการคนทำเมื่อพลาด' : 'เพิ่ม effort สูงสุด ' + (escfg.maxEffort || 'high')) +
      (escfg.returnToDesignOnFailure ? ' → ส่งกลับแก้แบบ' : '') + ')');
    parts.push('ผู้ประสานตัดสินเอง: ' + (dept.coordinatorFallback ? 'เปิด' : 'ปิด'));
    parts.push('Swarm: ' + (swarm.enabled ? 'เปิด' : 'ปิด') + ' (' + number(swarm.maxWorkers, 3) + ', กันโควตา ' +
      number(swarm.quotaGuardMinRemainingPercent, 30) + '%)');
    parts.push('Auto-pick (จัดลำดับอัตโนมัติตามโควตา): ' + (auto.enabled ? 'เปิด' : 'ปิด'));
    parts.push('ห้ามใช้เฉพาะแผนก: ' + ((dept.blocked || []).length));
    return parts.join(' · ');
  }

  function render(app, key) {
    var dept = deptOf(app, key);
    var def = app.departmentDefinition(key);
    var collapsed = !!app.ui.collapsedDepts[key];
    var advancedOpen = !!app.ui.advancedDepts[key];
    var escfg = dept.escalation;
    var swarm = dept.swarm;
    var auto = dept.autoPick;
    var deptWarnings = app.warningsForDept(def.label);
    var maxEfforts = maxEffortOptions(app, dept, escfg.maxEffort);
    var main = mainModel(app, dept);

    return '<article class="dept-card' + (collapsed ? ' collapsed' : '') + '" data-dept-card="' + esc(key) + '">' +
      '<button type="button" class="dept-head" data-dept-toggle aria-expanded="' + (!collapsed) + '">' +
      '<span class="chevron" aria-hidden="true">' + (collapsed ? '▶' : '▼') + '</span>' +
      '<span><span class="dept-name">' + esc(def.label) + '</span>' +
      (def.bot ? ' <span class="dept-bot">(บอท: ' + esc(def.bot) + ')</span>' : '') + '</span>' +
      '<span class="pill' + (swarm.enabled ? ' ok' : '') + '">Swarm: ' + (swarm.enabled ? 'เปิด' : 'ปิด') + '</span>' +
      '<span class="pill' + (auto.enabled ? ' primary' : '') + '">Auto-pick: ' + (auto.enabled ? 'เปิด' : 'ปิด') + '</span>' +
      '<span class="dept-main">' + (main ? 'หลัก: ' + esc(main) : 'ยังไม่ได้เลือกคนทำ') + '</span>' +
      '</button>' +

      '<div class="dept-body">' +
      (deptWarnings.length
        ? '<div class="alert warn">' + deptWarnings.map(function (warning) { return '<div>⚠ ' + esc(warning) + '</div>'; }).join('') + '</div>'
        : '') +

      renderChoiceSection(app, key, dept, 'workers', 'คนทำ') +

      '<div class="subhead"><h3>คนตรวจ</h3>' +
      '<label class="check" style="min-height:auto;padding:0"><input type="checkbox" data-review-toggle' +
      (dept.reviewersEnabled ? ' checked' : '') + '> <span>เปิดใช้งาน</span></label></div>' +
      (dept.reviewersEnabled
        ? renderChoiceSection(app, key, dept, 'reviewers', 'รายการคนตรวจ')
        : '<p class="hint">ปิดอยู่ — เปิดใช้งานเพื่อกำหนดคนตรวจ (นโยบายแนะนำคนตรวจ 1:1 กับคนทำ)</p>') +

      '<details class="advanced"' + (advancedOpen ? ' open' : '') + ' data-advanced>' +
      '<summary><span aria-hidden="true">▸</span> ตั้งค่าขั้นสูงของแผนก <span class="summary-text">' +
      esc(summaryText(dept)) + '</span></summary>' +

      // 1. escalation
      '<div class="advanced-block">' +
      '<div class="block-head"><h4>1. ยกระดับคนทำเมื่อทำงานไม่ผ่าน</h4>' +
      '<label class="check" style="min-height:auto;padding:0"><input type="checkbox" data-escalation-enabled' +
      (escfg.enabled ? ' checked' : '') + '> <span>' + (escfg.enabled ? 'เปิด' : 'ปิด') + '</span></label></div>' +
      '<div class="inline-fields">' +
      '<div class="field"><span>จำนวนรอบไม่ผ่านก่อนยกระดับ</span><div class="stepper">' +
      '<button type="button" class="ghost small" data-step="failThreshold" data-delta="-1" aria-label="ลดจำนวนรอบ">−</button>' +
      '<output>' + number(escfg.failThreshold, 2) + '</output>' +
      '<button type="button" class="ghost small" data-step="failThreshold" data-delta="1" aria-label="เพิ่มจำนวนรอบ">+</button>' +
      '<span class="hint">รอบ (1–10)</span></div></div>' +
      '<div class="field"><span>effort สูงสุดที่อนุญาต</span><select data-field="maxEffort">' +
      maxEfforts.map(function (effort) {
        return '<option value="' + esc(effort) + '"' + (effort === escfg.maxEffort ? ' selected' : '') + '>' + esc(effort) + '</option>';
      }).join('') + '</select></div>' +
      '</div>' +
      '<div class="radio-line">' +
      '<label><input type="radio" name="strategy-' + esc(key) + '" value="increase_effort" data-escalation-strategy' +
      (escfg.strategy === 'increase_effort' ? ' checked' : '') + '> <span>เพิ่มระดับ effort ของโมเดลเดิม (เริ่มต้น)</span></label>' +
      '<label><input type="radio" name="strategy-' + esc(key) + '" value="fallback_list" data-escalation-strategy' +
      (escfg.strategy === 'fallback_list' ? ' checked' : '') + '> <span>เปลี่ยนไปใช้รายการ “คนทำเมื่อพลาด” (ถ้าว่างจะกลับไปเพิ่ม effort แทน)</span></label>' +
      '</div>' +
      (escfg.strategy === 'fallback_list'
        ? '<div style="margin-top:8px"><p class="hint">รายการคนทำเมื่อพลาด</p>' +
          cl().render({ listName: 'escalationWorkers', items: escfg.escalationWorkers || [], options: app.options, maxTotal: 11, minSlots: 1 }) + '</div>'
        : '') +
      '<label class="check"><input type="checkbox" data-return-design' + (escfg.returnToDesignOnFailure ? ' checked' : '') + '>' +
      '<span>ส่งกลับแก้แบบ เมื่อยกระดับแล้วยังไม่ผ่าน (ถ้าปิด = วนแก้ต่อในแผนก)</span></label>' +
      '</div>' +

      // 2. coordinator fallback
      '<div class="advanced-block">' +
      '<div class="block-head"><h4>2. ให้ผู้ประสานตัดสินเองเมื่อทุกตัวที่เลือกใช้ไม่ได้</h4></div>' +
      toggleRow(dept.coordinatorFallback, 'data-coordinator-fallback', 'เปิดใช้งาน',
        'อนุญาตให้ผู้ประสานเลือกตัวแทนได้เอง (ยังเคารพรายการห้ามใช้)') +
      '</div>' +

      // 3. swarm
      '<div class="advanced-block">' +
      '<div class="block-head"><h4>3. Swarm Mode (ทำงานพร้อมกันหลายตัว)</h4>' +
      '<label class="check" style="min-height:auto;padding:0"><input type="checkbox" data-swarm-enabled' +
      (swarm.enabled ? ' checked' : '') + '> <span>' + (swarm.enabled ? 'เปิด' : 'ปิด') + '</span></label></div>' +
      '<div class="inline-fields">' +
      '<div class="field"><span>จำนวนคนทำพร้อมกันสูงสุด</span><div class="stepper">' +
      '<button type="button" class="ghost small" data-step="maxWorkers" data-delta="-1" aria-label="ลดจำนวน">−</button>' +
      '<output>' + number(swarm.maxWorkers, 3) + '</output>' +
      '<button type="button" class="ghost small" data-step="maxWorkers" data-delta="1" aria-label="เพิ่มจำนวน">+</button>' +
      '<span class="hint">ตัว (2–5)</span></div></div>' +
      '<div class="field"><span>กฎคนตรวจ</span><div class="hint">คนตรวจ 1:1 กับคนทำ (ระบบจับคู่ให้อัตโนมัติ)</div></div>' +
      '<div class="field"><span>กันโควตาหมด: หยุดเมื่อเหลือต่ำกว่า (%)</span>' +
      '<input type="number" min="0" max="90" step="5" data-field="quotaGuard" value="' +
      number(swarm.quotaGuardMinRemainingPercent, 30) + '">' +
      '<span class="hint">0 = ปิดการกันโควตา</span></div>' +
      '</div></div>' +

      // 4. autoPick
      '<div class="advanced-block">' +
      '<div class="block-head"><h4>4. Auto-pick (จัดลำดับอัตโนมัติตามโควตา)</h4>' +
      '<label class="check" style="min-height:auto;padding:0"><input type="checkbox" data-autopick-enabled' +
      (auto.enabled ? ' checked' : '') + '> <span>' + (auto.enabled ? 'เปิด' : 'ปิด') + '</span></label></div>' +
      '<p class="hint">ใช้เกณฑ์จากไฟล์ซันเดย์โดยตรง (ค่ายผู้ประสานถึงเกณฑ์สำรองจะกันออกจากคนทำ/คนตรวจ และทุกค่ายหยุดที่เกณฑ์หยุด)</p>' +
      '<div style="margin-top:8px"><button type="button" class="ghost small" data-autopick-preview>ดูตัวอย่างลำดับคนทำตอนนี้</button></div>' +
      '<p class="faint">ตัวอย่างนี้จัดลำดับเฉพาะรายการคนทำ (worker) ตามเกณฑ์โควตาปัจจุบัน</p>' +
      '<div data-autopick-result aria-live="polite"></div>' +
      '</div>' +

      // 5. dept blocked
      '<div class="advanced-block">' +
      '<div class="block-head"><h4>5. รายการห้ามใช้เฉพาะแผนกนี้</h4>' +
      '<button type="button" class="ghost small" data-add-dept-rule>+ เพิ่มกฎแผนก</button></div>' +
      blockedRules(app, dept) +
      '</div>' +

      '</details></div></article>';
  }

  function listContext(target) {
    var holder = target.closest('[data-choice-list]');
    if (!holder) return null;
    return { listName: holder.getAttribute('data-choice-list'), holder: holder };
  }

  function firstAvailableChoice(app, provider, items) {
    var entry = app.options && app.options.optionsByProvider && app.options.optionsByProvider[provider];
    if (!entry) return null;
    var agents = entry.agentIds || [];
    var models = entry.models || [];
    for (var a = 0; a < agents.length; a++) {
      for (var m = 0; m < models.length; m++) {
        var effortList = (models[m].efforts && models[m].efforts.length) ? models[m].efforts : [''];
        for (var e = 0; e < effortList.length; e++) {
          var candidate = { provider: provider, agent: agents[a], model: models[m].id, effort: effortList[e] };
          if (cl().duplicateIndex(items, candidate, -1) === -1) return candidate;
        }
      }
    }
    return null;
  }

  function applyChoiceChange(app, key, target) {
    var dept = deptOf(app, key);
    var ctx = listContext(target);
    if (!ctx) return false;
    var field = target.getAttribute('data-field');
    if (!field) return false;
    var row = target.closest('.choice-row');
    if (!row) return false;
    var items = listOf(dept, ctx.listName);
    var index = Number(row.getAttribute('data-index'));
    var isPlaceholder = row.hasAttribute('data-placeholder');

    if (isPlaceholder) {
      var provider = row.querySelector('[data-field="provider"]').value;
      if (!provider) return false;
      var base = cl().defaultsFor(app.options, provider);
      var candidate = { provider: provider, agent: base.agent, model: base.model, effort: base.effort };
      var agentSelect = row.querySelector('[data-field="agent"]');
      var modelSel = row.querySelector('[data-field="model"]');
      var effortSel = row.querySelector('[data-field="effort"]');
      if (field === 'agent' && agentSelect.value) candidate.agent = agentSelect.value;
      if (field === 'model' && modelSel.value) {
        if (agentSelect.value) candidate.agent = agentSelect.value;
        candidate.model = modelSel.value;
        candidate.effort = (cl().efforts(app.options, provider, candidate.model)[0] || '');
      }
      if (field === 'effort' && effortSel.value) {
        if (agentSelect.value) candidate.agent = agentSelect.value;
        if (modelSel.value) candidate.model = modelSel.value;
        candidate.effort = effortSel.value;
      }
      if (cl().duplicateIndex(items, candidate, -1) !== -1) {
        var replacement = firstAvailableChoice(app, provider, items);
        if (!replacement) {
          app.toast('มีตัวเลือกครบทุกชุดของค่ายนี้แล้วในรายการ', 'danger');
          app.renderDepartmentCard(key);
          return true;
        }
        candidate = replacement;
      }
      items.push(candidate);
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }

    var item = items[index];
    if (!item) return false;
    if (field === 'provider' && !target.value) {
      app.renderDepartmentCard(key);
      return true;
    }
    var next = { provider: item.provider, agent: item.agent, model: item.model, effort: item.effort };
    next[field] = target.value;
    if (field === 'provider') {
      var defaults = cl().defaultsFor(app.options, next.provider);
      next.agent = defaults.agent;
      next.model = defaults.model;
      next.effort = defaults.effort;
    } else if (field === 'agent') {
      next.agent = target.value;
    } else if (field === 'model') {
      next.model = target.value;
      var effortList = cl().efforts(app.options, next.provider, next.model);
      if (effortList.indexOf(next.effort) === -1) next.effort = effortList[0] || '';
    }
    if (cl().duplicateIndex(items, next, index) !== -1) {
      app.toast('เลือกตัวเลือกซ้ำในรายการเดียวกันไม่ได้', 'danger');
      app.renderDepartmentCard(key);
      return true;
    }
    items[index] = next;
    app.touch();
    app.renderDepartmentCard(key);
    return true;
  }

  function handleClick(app, key, event) {
    var target = event.target.closest('button');
    if (!target) return false;
    var dept = deptOf(app, key);

    if (target.hasAttribute('data-dept-toggle')) {
      app.ui.collapsedDepts[key] = !app.ui.collapsedDepts[key];
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.hasAttribute('data-add-choice')) {
      var ctx = listContext(target);
      if (!ctx) return false;
      var items = listOf(dept, ctx.listName);
      if (items.length >= 11) return true;
      var defaults = null;
      var providerIds = cl().providers(app.options);
      for (var p = 0; p < providerIds.length && !defaults; p++) {
        defaults = firstAvailableChoice(app, providerIds[p], items);
      }
      if (!defaults) { app.toast('ไม่มีตัวเลือกใหม่ให้เพิ่มแล้ว', 'danger'); return true; }
      items.push(defaults);
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    var row = target.closest('.choice-row');
    if (row && target.hasAttribute('data-remove')) {
      var listName = row.closest('[data-choice-list]').getAttribute('data-choice-list');
      var index = Number(row.getAttribute('data-index'));
      listOf(dept, listName).splice(index, 1);
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (row && target.hasAttribute('data-move')) {
      var name = row.closest('[data-choice-list]').getAttribute('data-choice-list');
      var from = Number(row.getAttribute('data-index'));
      var to = from + Number(target.getAttribute('data-move'));
      var arr = listOf(dept, name);
      if (to >= 0 && to < arr.length) {
        var temp = arr[from];
        arr[from] = arr[to];
        arr[to] = temp;
        app.touch();
        app.renderDepartmentCard(key);
      }
      return true;
    }
    if (target.hasAttribute('data-step')) {
      var field = target.getAttribute('data-step');
      var delta = Number(target.getAttribute('data-delta'));
      var escfg = dept.escalation;
      var swarm = dept.swarm;
      if (field === 'failThreshold') escfg.failThreshold = clamp(number(escfg.failThreshold, 2) + delta, 1, 10);
      if (field === 'maxWorkers') swarm.maxWorkers = clamp(number(swarm.maxWorkers, 3) + delta, 2, 5);
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.hasAttribute('data-add-dept-rule')) {
      app.openBlockedRuleEditor({ scope: 'dept', deptKey: key });
      return true;
    }
    if (target.hasAttribute('data-remove-dept-rule')) {
      var ruleIndex = Number(target.getAttribute('data-remove-dept-rule'));
      dept.blocked.splice(ruleIndex, 1);
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.hasAttribute('data-autopick-preview')) {
      app.previewAutoPick(key, target);
      return true;
    }
    return false;
  }

  function handleChange(app, key, event) {
    var target = event.target;
    var dept = deptOf(app, key);

    if (target.matches('[data-review-toggle]')) {
      dept.reviewersEnabled = target.checked;
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.matches('[data-escalation-enabled]')) {
      dept.escalation.enabled = target.checked;
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.matches('[data-escalation-strategy]')) {
      dept.escalation.strategy = target.value;
      dept.escalation.effectiveStrategy = target.value === 'fallback_list' && (dept.escalation.escalationWorkers || []).length
        ? 'fallback_list'
        : 'increase_effort';
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.matches('[data-return-design]')) {
      dept.escalation.returnToDesignOnFailure = target.checked;
      app.touch();
      return true;
    }
    if (target.matches('[data-coordinator-fallback]')) {
      dept.coordinatorFallback = target.checked;
      app.touch();
      return true;
    }
    if (target.matches('[data-swarm-enabled]')) {
      dept.swarm.enabled = target.checked;
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.matches('[data-autopick-enabled]')) {
      dept.autoPick.enabled = target.checked;
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.getAttribute('data-field') === 'maxEffort') {
      dept.escalation.maxEffort = target.value;
      app.touch();
      app.renderDepartmentCard(key);
      return true;
    }
    if (target.getAttribute('data-field') === 'quotaGuard') {
      dept.swarm.quotaGuardMinRemainingPercent = clamp(number(target.value, 30), 0, 90);
      app.touch();
      return true;
    }
    if (target.matches('select[data-field]')) {
      return applyChoiceChange(app, key, target);
    }
    return false;
  }

  global.OrcaDepartmentCard = {
    render: render,
    bind: function (root, app) {
      if (!root.__orcaToggleBound) {
        root.addEventListener('toggle', function (event) {
          var details = event.target.closest && event.target.closest('[data-advanced]');
          if (!details) return;
          var card = details.closest('[data-dept-card]');
          if (!card) return;
          app.ui.advancedDepts[card.getAttribute('data-dept-card')] = details.open;
        }, true);
        root.__orcaToggleBound = true;
      }
      root.onclick = function (event) {
        var card = event.target.closest('[data-dept-card]');
        if (!card) return;
        handleClick(app, card.getAttribute('data-dept-card'), event);
      };
      root.onchange = function (event) {
        var card = event.target.closest('[data-dept-card]');
        if (!card) return;
        handleChange(app, card.getAttribute('data-dept-card'), event);
      };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
