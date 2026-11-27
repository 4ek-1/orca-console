/*
 * choice-list.js — รายการตัวเลือก หลัก 1 + สำรอง (เริ่ม 3 ช่อง เพิ่มได้ถึง 11)
 * - กันเลือกซ้ำภายในรายการเดียวกัน
 * - คงตัวเลือกเดิมไว้แม้จะไม่มีในรายการล่าสุด (แสดงป้าย "ไม่มีในรายการ")
 */
(function (global) {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function providers(options) {
    return Object.keys((options && options.optionsByProvider) || {});
  }

  function providerEntry(options, id) {
    return ((options && options.optionsByProvider) || {})[id] || null;
  }

  function models(options, providerId) {
    var entry = providerEntry(options, providerId);
    return (entry && entry.models) || [];
  }

  function modelEntry(options, providerId, modelId) {
    var list = models(options, providerId);
    for (var i = 0; i < list.length; i++) if (list[i].id === modelId) return list[i];
    return null;
  }

  function efforts(options, providerId, modelId) {
    var model = modelEntry(options, providerId, modelId);
    return (model && model.efforts) || [];
  }

  function choiceKey(choice) {
    return [choice.provider, choice.agent, choice.model, choice.effort].join('\u0000');
  }

  function duplicateIndex(items, candidate, skipIndex) {
    var key = choiceKey(candidate);
    for (var i = 0; i < items.length; i++) {
      if (i === skipIndex) continue;
      if (choiceKey(items[i]) === key) return i;
    }
    return -1;
  }

  function defaultsFor(options, providerId) {
    var entry = providerEntry(options, providerId);
    if (!entry) return { provider: '', agent: '', model: '', effort: '' };
    var model = (entry.models || [])[0];
    return {
      provider: providerId,
      agent: (entry.agentIds || [])[0] || '',
      model: model ? model.id : '',
      effort: model && model.efforts && model.efforts.length ? model.efforts[0] : ''
    };
  }

  function option(value, label, selected, disabled) {
    return '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + (disabled ? ' disabled' : '') + '>' + esc(label) + '</option>';
  }

  function providerSelect(options, item, index, disabled) {
    var ids = providers(options);
    var html = '<select data-field="provider" aria-label="ค่าย"' + (disabled ? ' disabled' : '') + '>' +
      option('', '— เลือกค่าย —', !item.provider) +
      ids.map(function (id) {
        var entry = providerEntry(options, id);
        return option(id, (entry && entry.label) || id, item.provider === id, false);
      }).join('');
    if (item.provider && ids.indexOf(item.provider) === -1) {
      html += option(item.provider, item.provider + ' (ไม่มีในรายการ)', true, false);
    }
    return html + '</select>';
  }

  function agentSelect(options, item, index, disabled) {
    var entry = providerEntry(options, item.provider);
    var ids = (entry && entry.agentIds) || [];
    var html = '<select data-field="agent" aria-label="Agent"' + (disabled || !item.provider ? ' disabled' : '') + '>' +
      option('', '— เลือก Agent —', !item.agent) +
      ids.map(function (id) { return option(id, id, item.agent === id, false); }).join('');
    if (item.agent && ids.indexOf(item.agent) === -1) {
      html += option(item.agent, item.agent + ' (ไม่มีในรายการ)', true, false);
    }
    return html + '</select>';
  }

  function modelSelect(options, item, index, list, disabled) {
    var entries = models(options, item.provider);
    var ids = entries.map(function (m) { return m.id; });
    var html = '<select data-field="model" aria-label="โมเดล"' + (disabled || !item.provider ? ' disabled' : '') + '>' +
      option('', '— เลือกโมเดล —', !item.model) +
      entries.map(function (m) { return option(m.id, m.id, item.model === m.id, false); }).join('');
    if (item.model && ids.indexOf(item.model) === -1) {
      html += option(item.model, item.model + ' (ไม่มีในรายการ)', true, false);
    }
    return html + '</select>';
  }

  function effortSelect(options, item, index, list, disabled) {
    var values = efforts(options, item.provider, item.model);
    var html = '<select data-field="effort" aria-label="Effort"' + (disabled ? ' disabled' : '') + '>' +
      (values.length ? option('', '— เลือก effort —', !item.effort) : option('', 'ไม่ระบุ', !item.effort)) +
      values.map(function (value) { return option(value, value, item.effort === value, false); }).join('');
    if (item.effort && values.indexOf(item.effort) === -1) {
      html += option(item.effort, item.effort + ' (ไม่มีในรายการ)', true, false);
    }
    return html + '</select>';
  }

  function rowHtml(options, item, index, list, total, placeholder) {
    var disabled = !!placeholder;
    var label = index === 0 ? 'ตัวหลัก' : 'สำรอง ' + index;
    return '<div class="choice-row' + (placeholder ? ' placeholder' : '') + '" data-index="' + index + '"' +
      (placeholder ? ' data-placeholder="1"' : '') + '>' +
      '<div class="row-label">' + esc(label) + '</div>' +
      '<label><span>ค่าย</span>' + providerSelect(options, item, index, disabled) + '</label>' +
      '<label><span>Agent</span>' + agentSelect(options, item, index, disabled) + '</label>' +
      '<label><span>โมเดล</span>' + modelSelect(options, item, index, list, disabled) + '</label>' +
      '<label><span>Effort</span>' + effortSelect(options, item, index, list, disabled) + '</label>' +
      '<div class="row-buttons">' +
      '<button type="button" class="quiet" data-move="-1" aria-label="เลื่อนขึ้น"' + (placeholder || index === 0 ? ' disabled' : '') + '>↑</button>' +
      '<button type="button" class="quiet" data-move="1" aria-label="เลื่อนลง"' + (placeholder || index === total - 1 ? ' disabled' : '') + '>↓</button>' +
      '<button type="button" class="danger quiet" data-remove' + (placeholder ? ' disabled' : '') + '>ลบ</button>' +
      '</div></div>';
  }

  var api = {
    esc: esc,
    providers: providers,
    providerEntry: providerEntry,
    models: models,
    modelEntry: modelEntry,
    efforts: efforts,
    choiceKey: choiceKey,
    duplicateIndex: duplicateIndex,
    defaultsFor: defaultsFor,

    /**
     * @param {object} opts
     * @param {string} opts.listName  'workers' | 'reviewers'
     * @param {Array} opts.items      รายการ Choice จริง
     * @param {object} opts.options   optionsByProvider
     * @param {number} [opts.maxTotal=11]
     * @param {number} [opts.minSlots=3]
     * @param {number} [opts.materializeFrom] ถ้ากำหนด จะแสดงเฉพาะช่องว่างตั้งแต่ index นี้
     */
    render: function (opts) {
      var items = opts.items || [];
      var maxTotal = typeof opts.maxTotal === 'number' ? opts.maxTotal : 11;
      var minSlots = typeof opts.minSlots === 'number' ? opts.minSlots : 3;
      var placeholders = Math.max(0, minSlots - items.length);
      var html = '<div data-choice-list="' + esc(opts.listName) + '"><div class="rows">';
      items.forEach(function (item, index) {
        html += rowHtml(opts.options, item, index, items, items.length, false);
      });
      for (var slot = 0; slot < placeholders; slot++) {
        var index = items.length + slot;
        html += rowHtml(opts.options, { provider: '', agent: '', model: '', effort: '' }, index, items, items.length, true);
      }
      html += '</div>';
      var label = items.length >= maxTotal
        ? 'ครบ ' + maxTotal + ' รายการแล้ว'
        : '+ เพิ่มตัวสำรอง (' + items.length + '/' + maxTotal + ')';
      html += '<div style="margin-top:8px"><button type="button" class="ghost small" data-add-choice ' +
        (items.length >= maxTotal ? 'disabled' : '') + '>' + esc(label) + '</button></div></div>';
      return html;
    },

    /** สร้าง Choice เริ่มต้นสำหรับช่องที่ยังว่าง */
    defaultsForProvider: function (options) {
      var ids = providers(options);
      if (!ids.length) return null;
      return defaultsFor(options, ids[0]);
    }
  };

  global.OrcaChoiceList = api;
})(typeof window !== 'undefined' ? window : globalThis);
