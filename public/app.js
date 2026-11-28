/*
 * app.js — Orca Console frontend controller
 * - State management, routing แท็บ, API client
 * - หน้าล็อกอิน 2 แท็บ (จับคู่มือถือด้วยรหัส / รหัสผ่านสำรอง จำ 30 วัน)
 * - #pair=<code> fragment handler (ล้าง hash ทันที)
 * - 429 lockout countdown ภาษาไทย
 * - จัดการโปรไฟล์/แผนก/รายการห้ามใช้/การตั้งค่า/โควตา/อุปกรณ์
 */
(function (global) {
  'use strict';

  // ---------------------------------------------------------------- helpers
  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, Number(value) || 0));
  }

  function number(value, fallback) {
    var parsed = Number(value);
    return isFinite(parsed) ? parsed : fallback;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  var MODE_LABELS = {
    off: 'เฉพาะเครื่องนี้',
    'tailscale-funnel': 'Tailscale Funnel',
    'tailscale-serve': 'Tailscale ส่วนตัว',
    'cloudflare-tunnel': 'Cloudflare Tunnel'
  };

  var DEFAULT_DEPARTMENT = function () {
    return {
      workers: [],
      reviewersEnabled: false,
      reviewers: [],
      escalation: {
        enabled: true,
        failThreshold: 2,
        strategy: 'increase_effort',
        effectiveStrategy: 'increase_effort',
        maxEffort: 'high',
        returnToDesignOnFailure: true,
        escalationWorkers: []
      },
      coordinatorFallback: false,
      swarm: {
        enabled: false,
        maxWorkers: 3,
        reviewerRatio: '1:1',
        quotaGuardMinRemainingPercent: 30
      },
      autoPick: { enabled: false },
      blocked: []
    };
  };

  function normalizeChoice(choice) {
    return {
      provider: String(choice && choice.provider || ''),
      agent: String(choice && choice.agent || ''),
      model: String(choice && choice.model || ''),
      effort: String(choice && choice.effort || '')
    };
  }

  function normalizeDepartment(input) {
    var dept = input || {};
    var defaults = DEFAULT_DEPARTMENT();
    var escalation = dept.escalation || {};
    var swarm = dept.swarm || {};
    return {
      workers: (Array.isArray(dept.workers) ? dept.workers : []).map(normalizeChoice),
      reviewersEnabled: !!dept.reviewersEnabled,
      reviewers: (Array.isArray(dept.reviewers) ? dept.reviewers : []).map(normalizeChoice),
      escalation: {
        enabled: escalation.enabled !== false,
        failThreshold: clamp(number(escalation.failThreshold, 2), 1, 10),
        strategy: escalation.strategy === 'fallback_list' ? 'fallback_list' : 'increase_effort',
        effectiveStrategy: escalation.effectiveStrategy === 'fallback_list' ? 'fallback_list' : 'increase_effort',
        maxEffort: String(escalation.maxEffort || defaults.escalation.maxEffort),
        returnToDesignOnFailure: escalation.returnToDesignOnFailure !== false,
        escalationWorkers: (Array.isArray(escalation.escalationWorkers) ? escalation.escalationWorkers : []).map(normalizeChoice)
      },
      coordinatorFallback: !!dept.coordinatorFallback,
      swarm: {
        enabled: !!swarm.enabled,
        maxWorkers: clamp(number(swarm.maxWorkers, 3), 2, 5),
        reviewerRatio: '1:1',
        quotaGuardMinRemainingPercent: clamp(number(swarm.quotaGuardMinRemainingPercent, 30), 0, 90)
      },
      autoPick: { enabled: !!(dept.autoPick && dept.autoPick.enabled) },
      blocked: (Array.isArray(dept.blocked) ? dept.blocked : []).map(function (rule) {
        return {
          id: String(rule.id || ''),
          provider: String(rule.provider || ''),
          model: String(rule.model || '*'),
          effort: String(rule.effort || '*'),
          reason: String(rule.reason || '')
        };
      })
    };
  }

  function normalizeProfile(input) {
    var profile = input || {};
    var departments = {};
    Object.keys(profile.departments || {}).forEach(function (key) {
      departments[key] = normalizeDepartment(profile.departments[key]);
    });
    return {
      id: String(profile.id || ''),
      name: String(profile.name || 'โปรไฟล์ใหม่'),
      departments: departments,
      blocked: Array.isArray(profile.blocked) ? profile.blocked : [],
      savedAt: profile.savedAt
    };
  }

  function defaultDeviceName() {
    var ua = (global.navigator && global.navigator.userAgent) || '';
    if (/Android/i.test(ua)) return 'มือถือหลัก (Android)';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'มือถือหลัก (iOS)';
    if (/Windows|Macintosh|Linux/i.test(ua)) return 'เบราว์เซอร์บนคอม';
    return 'อุปกรณ์ของฉัน';
  }

  function parseJsonSafely(text) {
    if (!text) return {};
    try { return JSON.parse(text); } catch (error) { return {}; }
  }

  // ---------------------------------------------------------------- App
  var App = {
    authenticated: false,
    isLoopbackDirect: false,
    auth: null,
    state: null,
    profile: null,
    options: {},
    warnings: [],
    tab: 'profile',
    dirty: false,
    setupMode: false,
    canManageRemoteAccess: false,
    remote: null,
    remoteError: null,
    health: null,
    deptBots: {},
    deptRecords: [],
    deptSync: null,
    pendingPairCode: null,
    ui: { collapsedDepts: {}, advancedDepts: {}, selectedMode: null },
    lockoutTimer: null,
    lockoutUntil: 0,
    warningsTimer: null
  };

  // ---------------------------------------------------------------- modal / toast / utils
  App.toast = function (text, kind) {
    var el = $('toast');
    if (!el) return;
    el.textContent = text;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.classList.remove('hidden');
    clearTimeout(App._toastTimer);
    App._toastTimer = setTimeout(function () {
      el.classList.add('hidden');
    }, 3000);
  };

  App.copy = function (text) {
    var value = String(text == null ? '' : text);
    function done(ok) {
      App.toast(ok ? 'คัดลอกแล้ว' : 'คัดลอกไม่สำเร็จ — กรุณาคัดลอกด้วยตนเอง', ok ? 'ok' : 'danger');
    }
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function' && global.isSecureContext !== false) {
      global.navigator.clipboard.writeText(value).then(function () { done(true); }).catch(function () { fallback(); });
      return;
    }
    fallback();
    function fallback() {
      try {
        var area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', 'readonly');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, value.length);
        var ok = document.execCommand('copy');
        area.remove();
        done(ok);
      } catch (error) {
        done(false);
      }
    }
  };

  App.formatRelative = function (value) {
    if (!value) return 'ไม่ทราบเวลา';
    var time = typeof value === 'number' ? value : new Date(value).getTime();
    if (!isFinite(time)) return 'ไม่ทราบเวลา';
    var diff = Date.now() - time;
    if (diff < 0) return 'เมื่อสักครู่';
    var minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'เมื่อสักครู่';
    if (minutes < 60) return minutes + ' นาทีที่แล้ว';
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' ชั่วโมงที่แล้ว';
    var date = new Date(time);
    var now = new Date();
    var yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate()) {
      return 'เมื่อวาน ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    }
    try {
      return date.toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    } catch (error) {
      return pad2(date.getDate()) + '/' + pad2(date.getMonth() + 1) + ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    }
  };

  function pad2(value) { return (value < 10 ? '0' : '') + value; }

  App.modal = function (options) {
    var root = $('modalRoot');
    if (!root) return Promise.resolve(null);
    var previousFocus = document.activeElement;
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    var dialog = document.createElement('div');
    dialog.className = 'modal' + (options.wide ? ' wide' : '');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    var titleId = 'modal-title-' + Math.random().toString(36).slice(2, 8);
    dialog.setAttribute('aria-labelledby', titleId);
    dialog.innerHTML = '<div class="modal-head"><h2 id="' + titleId + '">' + esc(options.title || '') + '</h2>' +
      '<button type="button" class="ghost small" data-modal-close aria-label="ปิด">✕</button></div>' +
      (options.bodyHtml || '') +
      (options.actions && options.actions.length ? '<div class="modal-actions"></div>' : '');
    backdrop.appendChild(dialog);
    root.appendChild(backdrop);
    document.body.style.overflow = 'hidden';

    return new Promise(function (resolve) {
      var settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        document.body.style.overflow = '';
        if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
        resolve(value);
      }
      function attempt(value) {
        var result = value;
        if (typeof options.beforeClose === 'function') result = options.beforeClose(value, dialog);
        if (result === false) return;
        finish(result);
      }
      function onKey(event) {
        if (event.key === 'Escape') { event.preventDefault(); attempt(null); }
      }
      document.addEventListener('keydown', onKey, true);
      backdrop.addEventListener('mousedown', function (event) {
        if (event.target === backdrop) attempt(null);
      });
      var closeButton = dialog.querySelector('[data-modal-close]');
      if (closeButton) closeButton.addEventListener('click', function () { attempt(null); });

      var actionsHost = dialog.querySelector('.modal-actions');
      if (actionsHost && options.actions) {
        options.actions.forEach(function (action) {
          var button = document.createElement('button');
          button.type = 'button';
          button.className = action.primary ? 'primary' : action.danger ? 'danger' : 'ghost';
          button.textContent = action.label;
          button.addEventListener('click', function () { attempt(action.value); });
          actionsHost.appendChild(button);
        });
      }
      if (typeof options.onMount === 'function') {
        options.onMount(dialog, { close: finish, attempt: attempt });
      }
      var first = dialog.querySelector('input, select, textarea, button.primary, button');
      if (first && typeof first.focus === 'function') first.focus();
    });
  };

  App.prompt = function (options) {
    var inputId = 'prompt-' + Math.random().toString(36).slice(2, 8);
    return App.modal({
      title: options.title || 'กรอกข้อมูล',
      bodyHtml: '<label class="field"><span>' + esc(options.label || '') + '</span>' +
        '<input id="' + inputId + '" maxlength="' + number(options.maxlength, 120) + '" value="' + esc(options.value || '') + '"' +
        ' placeholder="' + esc(options.placeholder || '') + '"></label>' +
        '<p class="form-error hidden" data-prompt-error></p>',
      actions: [
        { label: 'ยกเลิก', value: null },
        { label: options.confirmLabel || 'บันทึก', value: 'ok', primary: true }
      ],
      onMount: function (root) {
        var input = root.querySelector('#' + inputId);
        if (input) { input.focus(); input.select(); }
      },
      beforeClose: function (value, root) {
        if (value !== 'ok') return value;
        var input = root.querySelector('#' + inputId);
        var text = input ? input.value.trim() : '';
        var error = root.querySelector('[data-prompt-error]');
        if (!text && options.required !== false) {
          if (error) { error.textContent = 'กรุณากรอกข้อมูล'; error.classList.remove('hidden'); }
          return false;
        }
        return text;
      }
    });
  };

  App.confirm = function (options) {
    return App.modal({
      title: options.title || 'ยืนยัน',
      bodyHtml: '<p>' + esc(options.message || '') + '</p>',
      actions: [
        { label: options.cancelLabel || 'ยกเลิก', value: false },
        { label: options.confirmLabel || 'ยืนยัน', value: true, danger: !!options.danger, primary: !options.danger }
      ]
    }).then(function (value) { return value === true; });
  };

  // ---------------------------------------------------------------- API
  function ApiError(message, status, data, retryAfterSec) {
    var error = new Error(message);
    error.name = 'ApiError';
    error.status = status;
    error.data = data;
    error.retryAfterSec = retryAfterSec;
    return error;
  }

  function isAuthEndpoint(url) {
    return url.indexOf('/api/auth-state') === 0 || url.indexOf('/api/login') === 0 ||
      url.indexOf('/api/setup') === 0 || url.indexOf('/api/pairing/redeem') === 0;
  }

  function retryAfterFrom(response, data) {
    if (data && typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0) return data.retryAfterSec;
    var header = response && response.headers ? response.headers.get('retry-after') : null;
    if (header) {
      var seconds = Number(header);
      if (isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
      var date = new Date(header).getTime();
      if (isFinite(date)) return Math.max(1, Math.ceil((date - Date.now()) / 1000));
    }
    return null;
  }

  App.api = async function (url, options) {
    var opts = options || {};
    var init = { method: opts.method || 'GET', headers: Object.assign({}, opts.headers || {}) };
    if (opts.body !== undefined && opts.body !== null) {
      if (typeof opts.body === 'string') init.body = opts.body;
      else { init.body = JSON.stringify(opts.body); init.headers['content-type'] = 'application/json'; }
    }
    var response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      throw ApiError('เชื่อมต่อกับเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบว่าตัวโปรแกรมยังทำงานอยู่', 0, null, null);
    }
    var text = await response.text();
    var data = parseJsonSafely(text);
    if (!response.ok) {
      var message = data && data.error ? data.error : 'เกิดข้อผิดพลาด (HTTP ' + response.status + ')';
      var retryAfter = response.status === 429 ? retryAfterFrom(response, data) : null;
      var apiError = ApiError(message, response.status, data, retryAfter);
      if (response.status === 401 && App.authenticated && !isAuthEndpoint(url)) {
        handleUnauthorized(message);
      }
      throw apiError;
    }
    return data;
  };

  // ---------------------------------------------------------------- auth UI
  function setAuthTab(tab) {
    var pairTab = $('tabPair');
    var passwordTab = $('tabPassword');
    if (!pairTab || !passwordTab) return;
    var isPair = tab === 'pair';
    pairTab.setAttribute('aria-selected', String(isPair));
    passwordTab.setAttribute('aria-selected', String(!isPair));
    $('pairForm').classList.toggle('hidden', !isPair);
    $('passwordForm').classList.toggle('hidden', isPair);
    clearFormError('pair');
    clearFormError('password');
  }

  function clearFormError(which) {
    var el = $(which + 'Error');
    if (el) { el.textContent = ''; el.classList.add('hidden'); }
  }

  function setFormError(which, message) {
    var el = $(which + 'Error');
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function showAuthNotice(message) {
    var el = $('authNotice');
    if (!el) return;
    if (!message) { el.textContent = ''; el.classList.add('hidden'); return; }
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function showAuth() {
    $('boot').classList.add('hidden');
    $('shell').classList.add('hidden');
    $('auth').classList.remove('hidden');
  }

  function showShell() {
    $('boot').classList.add('hidden');
    $('auth').classList.add('hidden');
    $('shell').classList.remove('hidden');
  }

  function showLockout(seconds) {
    var el = $('authLockout');
    if (!el) return;
    var secs = Math.max(1, Math.ceil(seconds || 300));
    App.lockoutUntil = Date.now() + secs * 1000;
    el.classList.remove('hidden');
    if (App.lockoutTimer) clearInterval(App.lockoutTimer);
    function tick() {
      var remaining = Math.ceil((App.lockoutUntil - Date.now()) / 1000);
      if (remaining <= 0) {
        clearInterval(App.lockoutTimer);
        App.lockoutTimer = null;
        el.classList.add('hidden');
        el.textContent = '';
        enableAuthButtons(true);
        return;
      }
      var mm = Math.floor(remaining / 60);
      var ss = remaining % 60;
      el.textContent = 'มีการลองผิดหลายครั้ง ระบบล็อกการเข้าสู่ระบบชั่วคราว กรุณารอ ' +
        (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss + ' แล้วลองใหม่อีกครั้ง';
      enableAuthButtons(false);
    }
    tick();
    App.lockoutTimer = setInterval(tick, 1000);
  }

  function enableAuthButtons(enabled) {
    var blocked = !enabled || !!(App.auth && App.auth.needsSetup && !App.isLoopbackDirect);
    var pair = $('pairSubmit');
    var password = $('passwordSubmit');
    if (pair) pair.disabled = blocked;
    if (password) password.disabled = blocked;
  }

  function configureAuth(authState) {
    App.auth = authState || {};
    App.isLoopbackDirect = !!App.auth.isLoopbackDirect;
    var errorBox = $('settingsErrorBox');
    var card = document.querySelector('.auth-card');
    showAuth();
    if (errorBox) errorBox.classList.toggle('hidden', !App.auth.settingsError);
    if (card) card.classList.toggle('hidden', !!App.auth.settingsError);
    if (App.auth.settingsError) {
      showAuthNotice('');
      return;
    }
    showAuthNotice('');
    var pairTab = $('tabPair');
    var rememberRow = $('rememberRow');
    var confirmRow = $('confirmRow');
    var setupPcNoPasswordRow = $('setupPcNoPasswordRow');
    var setupPcNoPassword = $('setupPcNoPassword');
    var forgotWrap = $('forgotPasswordWrap');

    if (App.auth.needsSetup) {
      App.setupMode = true;
      if (forgotWrap) forgotWrap.classList.add('hidden');
      if (!App.isLoopbackDirect) {
        if (setupPcNoPasswordRow) setupPcNoPasswordRow.classList.add('hidden');
        showAuthNotice('กรุณาตั้งรหัสผ่านครั้งแรกที่หน้าเครื่องคอมหลักก่อนเข้าใช้งานจากอุปกรณ์อื่น');
        if (pairTab) pairTab.classList.add('hidden');
        setAuthTab('password');
        $('passwordForm').classList.add('hidden');
        return;
      }
      if (pairTab) pairTab.classList.add('hidden');
      setAuthTab('password');
      $('passwordRules').textContent = 'ตั้งรหัสผ่าน 8–128 ตัวอักษร (ใช้สำหรับเข้าสู่ระบบสำรอง)';
      if (rememberRow) rememberRow.classList.add('hidden');
      if (confirmRow) confirmRow.classList.remove('hidden');
      if (setupPcNoPasswordRow) setupPcNoPasswordRow.classList.remove('hidden');
      if (setupPcNoPassword) setupPcNoPassword.checked = false;
      $('passwordSubmit').textContent = 'ตั้งรหัสผ่าน';
      $('passwordSubmit').disabled = false;
      $('password').autocomplete = 'new-password';
      if (App.pendingPairCode) App.pendingPairCode = null;
      return;
    }

    App.setupMode = false;
    if (pairTab) pairTab.classList.remove('hidden');
    if (rememberRow) rememberRow.classList.remove('hidden');
    if (confirmRow) confirmRow.classList.add('hidden');
    if (setupPcNoPasswordRow) setupPcNoPasswordRow.classList.add('hidden');
    if (forgotWrap) forgotWrap.classList.toggle('hidden', !App.isLoopbackDirect);
    $('passwordSubmit').textContent = 'เข้าสู่ระบบ';
    $('passwordRules').textContent = 'รหัสผ่าน 8–128 ตัวอักษร';
    $('passwordSubmit').disabled = false;
    $('password').autocomplete = 'current-password';

    if (App.pendingPairCode) {
      $('pairCode').value = App.pendingPairCode;
      if (!$('pairDeviceName').value) $('pairDeviceName').value = defaultDeviceName();
      setAuthTab('pair');
      App.pendingPairCode = null;
    } else {
      setAuthTab(App.isLoopbackDirect ? 'password' : 'pair');
      if (!$('pairDeviceName').value) $('pairDeviceName').value = defaultDeviceName();
    }
    var focusTarget = App.isLoopbackDirect ? $('password') : $('pairCode');
    if (focusTarget) setTimeout(function () { focusTarget.focus(); }, 30);
  }

  function handleUnauthorized(message) {
    if (!App.authenticated) return;
    App.authenticated = false;
    App.state = null;
    App.profile = null;
    App.dirty = false;
    showAuth();
    configureAuth({ needsSetup: false, settingsError: false, isLoopbackDirect: App.isLoopbackDirect });
    showAuthNotice(message && message !== 'กรุณาเข้าสู่ระบบ'
      ? message
      : 'สิทธิ์ของอุปกรณ์นี้ถูกเพิกถอนแล้ว หรือเซสชันหมดอายุ กรุณาจับคู่ใหม่จากเครื่องคอมหลัก หรือเข้าสู่ระบบด้วยรหัสผ่าน');
    setAuthTab(App.isLoopbackDirect ? 'password' : 'pair');
  }

  // ---------------------------------------------------------------- state loading
  App.emptyDepartment = DEFAULT_DEPARTMENT;

  App.departmentsConfig = function () {
    var config = App.config || {};
    return {
      version: number(config.version, 1),
      hidden: Array.isArray(config.hidden) ? config.hidden.slice() : [],
      overrides: config.overrides && typeof config.overrides === 'object' ? config.overrides : {},
      custom: Array.isArray(config.custom) ? config.custom.slice() : [],
      discoveredBotsCache: config.discoveredBotsCache || null,
      syncedAt: (App.deptSync && App.deptSync.syncedAt) || config.syncedAt || null
    };
  };

  App.departmentList = function () {
    var config = App.departmentsConfig();
    var overrides = config.overrides || {};
    var seen = {};
    var list = [];
    function hiddenFor(key, recordHidden) {
      var override = overrides[key];
      return !!recordHidden || config.hidden.indexOf(key) !== -1 || !!(override && override.hidden);
    }
    // W3 ส่งรายการแผนกที่รวมจากซันเดย์ + Orca CLI + custom แล้ว (source of truth)
    (App.deptRecords || []).forEach(function (record) {
      if (!record || !record.key || seen[record.key]) return;
      seen[record.key] = true;
      var override = overrides[record.key] || {};
      list.push({
        key: record.key,
        label: override.label || record.label || record.key,
        bot: record.bot || '',
        custom: record.source === 'custom',
        hidden: hiddenFor(record.key, record.hidden),
        available: record.available !== false
      });
    });
    var optionsDepts = (App.options && App.options.departments) || {};
    Object.keys(optionsDepts).forEach(function (key) {
      if (seen[key]) return;
      seen[key] = true;
      var def = optionsDepts[key] || {};
      list.push({
        key: key,
        label: (overrides[key] && overrides[key].label) || def.label || key,
        bot: def.bot || App.deptBots[key] || '',
        custom: false,
        hidden: hiddenFor(key, false)
      });
    });
    (config.custom || []).forEach(function (entry) {
      if (!entry || !entry.key || seen[entry.key]) return;
      seen[entry.key] = true;
      list.push({
        key: entry.key,
        label: (overrides[entry.key] && overrides[entry.key].label) || entry.label || entry.key,
        bot: entry.bot || App.deptBots[entry.key] || '',
        custom: true,
        hidden: hiddenFor(entry.key, false)
      });
    });
    Object.keys((App.profile && App.profile.departments) || {}).forEach(function (key) {
      if (seen[key]) return;
      seen[key] = true;
      list.push({
        key: key,
        label: (overrides[key] && overrides[key].label) || key,
        bot: App.deptBots[key] || '',
        custom: false,
        hidden: hiddenFor(key, false)
      });
    });
    list.forEach(function (item) {
      if (overrides[item.key] && overrides[item.key].label) item.label = overrides[item.key].label;
    });
    return list;
  };

  App.departmentDefinition = function (key) {
    var list = App.departmentList();
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return { key: key, label: key, bot: '', custom: false, hidden: false };
  };

  App.quota = function () {
    return (App.state && App.state.quota) || App.quotaCache || null;
  };

  App.devices = function () {
    if (App.state && Array.isArray(App.state.devices)) return App.state.devices;
    return [];
  };

  App.remoteStatus = function () {
    if (App.remote) return App.remote;
    var settings = (App.state && App.state.settings) || {};
    var remote = settings.remoteAccess || {};
    var mode = remote.mode || 'off';
    var preferred = remote.preferredMode || 'tailscale-funnel';
    var urls = {
      'tailscale-funnel': remote.tailscaleFunnel && remote.tailscaleFunnel.url,
      'tailscale-serve': remote.tailscaleServe && remote.tailscaleServe.url,
      'cloudflare-tunnel': remote.cloudflareTunnel && remote.cloudflareTunnel.hostname
        ? 'https://' + remote.cloudflareTunnel.hostname : ''
    };
    var options = ['tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel', 'off'].map(function (optionMode) {
      return {
        mode: optionMode,
        available: optionMode === 'cloudflare-tunnel' ? !!(remote.cloudflareTunnel && remote.cloudflareTunnel.configured) : true,
        active: optionMode === mode,
        url: urls[optionMode] || (optionMode === mode ? null : null),
        reason: optionMode === 'cloudflare-tunnel' && !(remote.cloudflareTunnel && remote.cloudflareTunnel.configured)
          ? 'ต้องมีโดเมนส่วนตัว, ติดตั้ง cloudflared, สร้าง Named Tunnel และตั้ง Cloudflare Access Policy บนคอมก่อนเปิดใช้งาน (ไม่ใช้ Quick Tunnel ลิงก์สุ่ม)'
          : undefined
      };
    });
    return {
      mode: mode,
      preferredMode: preferred,
      bindHost: (settings.server && settings.server.bindHost) || '127.0.0.1',
      port: (settings.server && settings.server.port) || 3000,
      activeUrl: urls[mode] || null,
      tailscale: { installed: false, version: null, loggedIn: false, funnelEnabled: false, serveEnabled: false, dnsName: null },
      cloudflare: {
        installed: false,
        configured: !!(remote.cloudflareTunnel && remote.cloudflareTunnel.configured),
        hostname: (remote.cloudflareTunnel && remote.cloudflareTunnel.hostname) || '',
        tunnelName: (remote.cloudflareTunnel && remote.cloudflareTunnel.tunnelName) || '',
        accessConfigured: !!(remote.cloudflareTunnel && remote.cloudflareTunnel.accessConfigured),
        running: false
      },
      options: options
    };
  };

  App.canManage = function () {
    return !!App.canManageRemoteAccess;
  };

  App.isDesktop = function () {
    return !!(global.__ORCA_DESKTOP__ || global.__TAURI__ ||
      /Tauri/i.test((global.navigator && global.navigator.userAgent) || ''));
  };

  // Tauri v2 IPC for the shell commands. The injected desktop bootstrap exposes
  // `__TAURI_INTERNALS__`; `__TAURI__.core` is kept as a fallback.
  App.desktopInvoke = function (command, args) {
    var internals = global.__TAURI_INTERNALS__;
    if (internals && typeof internals.invoke === 'function') {
      return internals.invoke(command, args || {});
    }
    if (global.__TAURI__ && global.__TAURI__.core && typeof global.__TAURI__.core.invoke === 'function') {
      return global.__TAURI__.core.invoke(command, args || {});
    }
    return Promise.reject(new Error('desktop bridge unavailable'));
  };

  // Keep settings.desktop.autoStart and the real HKCU Run entry aligned: the
  // shell owns the OS state, so the checkbox reflects what the registry says.
  App.syncAutostart = async function () {
    if (!App.isDesktop()) return false;
    var enabled;
    try {
      enabled = await App.desktopInvoke('desktop_autostart_get', {});
    } catch (error) {
      return false;
    }
    if (typeof enabled !== 'boolean') return false;
    var settings = App.desktopSettings();
    if (settings.autoStart === enabled) return false;
    try {
      var response = await App.api('/api/settings', {
        method: 'POST',
        body: { desktop: Object.assign({}, settings, { autoStart: enabled }) }
      });
      if (response && response.settings) App.state.settings = mergeSettings(response.settings);
      else if (App.state && App.state.settings) App.state.settings.desktop.autoStart = enabled;
      App.renderView();
    } catch (error) {
      // เก็บค่าที่บันทึกไว้เดิมถ้าซิงก์ไม่ได้ — ไม่ทำให้หน้าจอพัง
    }
    return true;
  };

  App.desktopVersion = function () {
    return global.__ORCA_APP_VERSION__ || (App.health && App.health.version) || 'ไม่ทราบเวอร์ชัน';
  };

  App.desktopSettings = function () {
    var desktop = (App.state && App.state.settings && App.state.settings.desktop) || {};
    return {
      autoStart: desktop.autoStart !== false,
      minimizeToTray: desktop.minimizeToTray !== false,
      autoCheckUpdates: desktop.autoCheckUpdates !== false
    };
  };

  App.warningsForDept = function (label) {
    if (!label) return [];
    return (App.warnings || []).filter(function (warning) {
      return String(warning).indexOf('แผนก' + label) === 0 || String(warning).indexOf(label) !== -1;
    });
  };

  function mergeSettings(input) {
    var settings = input || {};
    var defaults = {
      schemaVersion: 2,
      optionsPath: '',
      sundayThresholdsPath: '',
      sundayLatestReadingPath: '',
      coordinatorProvider: '',
      auth: { requirePasswordOnPc: true },
      server: { port: 3000, bindHost: '127.0.0.1' },
      remoteAccess: {
        mode: 'off',
        preferredMode: 'tailscale-funnel',
        tailscaleFunnel: { url: '' },
        tailscaleServe: { url: '' },
        cloudflareTunnel: { configured: false, hostname: '', tunnelName: '', accessConfigured: false }
      },
      desktop: { autoStart: true, minimizeToTray: true, autoCheckUpdates: true },
      globalBlocked: []
    };
    var merged = Object.assign({}, defaults, settings);
    merged.auth = {
      requirePasswordOnPc: settings.auth && typeof settings.auth.requirePasswordOnPc === 'boolean'
        ? settings.auth.requirePasswordOnPc : true
    };
    merged.server = Object.assign({}, defaults.server, settings.server || {});
    merged.remoteAccess = Object.assign({}, defaults.remoteAccess, settings.remoteAccess || {});
    merged.remoteAccess.tailscaleFunnel = Object.assign({}, defaults.remoteAccess.tailscaleFunnel, (settings.remoteAccess && settings.remoteAccess.tailscaleFunnel) || {});
    merged.remoteAccess.tailscaleServe = Object.assign({}, defaults.remoteAccess.tailscaleServe, (settings.remoteAccess && settings.remoteAccess.tailscaleServe) || {});
    merged.remoteAccess.cloudflareTunnel = Object.assign({}, defaults.remoteAccess.cloudflareTunnel, (settings.remoteAccess && settings.remoteAccess.cloudflareTunnel) || {});
    merged.desktop = Object.assign({}, defaults.desktop, settings.desktop || {});
    merged.globalBlocked = Array.isArray(settings.globalBlocked) ? settings.globalBlocked : [];
    return merged;
  }

  function makeDepartmentsConfig(input) {
    var raw = input || {};
    return {
      version: number(raw.version, 1),
      hidden: Array.isArray(raw.hidden) ? raw.hidden.slice() : [],
      overrides: raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides) ? raw.overrides : {},
      custom: Array.isArray(raw.custom) ? raw.custom.slice() : [],
      discoveredBotsCache: raw.discoveredBotsCache && typeof raw.discoveredBotsCache === 'object'
        ? raw.discoveredBotsCache : null
    };
  }

  function normalizeDeptRecord(record) {
    if (!record || !record.key) return null;
    return {
      key: String(record.key),
      label: String(record.label || record.key),
      bot: record.bot ? String(record.bot) : '',
      source: record.source || 'sunday',
      hidden: !!record.hidden,
      available: record.available !== false
    };
  }

  function normalizeDepartmentsPayload(data) {
    if (!data) return;
    if (Array.isArray(data)) {
      App.deptRecords = data.map(normalizeDeptRecord).filter(Boolean);
      App.deptRecords.forEach(function (record) { App.deptBots[record.key] = record.bot || ''; });
      return;
    }
    // W3: { departments: DepartmentRecord[], warnings, usedCache, syncedAt, config } จาก
    // GET /api/state, GET /api/departments และ POST /api/departments/config
    if (data.config && typeof data.config === 'object') {
      App.config = makeDepartmentsConfig(data.config);
    } else if (data.hidden !== undefined || data.overrides !== undefined || data.custom !== undefined || data.discoveredBotsCache !== undefined) {
      App.config = makeDepartmentsConfig(data);
    }
    if (Array.isArray(data.departments)) {
      App.deptRecords = data.departments.map(normalizeDeptRecord).filter(Boolean);
      App.deptRecords.forEach(function (record) { App.deptBots[record.key] = record.bot || ''; });
    } else if (data.departments && typeof data.departments === 'object') {
      // โครงสร้างไฟล์ options ของซันเดย์ (fallback สำหรับเซิร์ฟเวอร์รุ่นเก่า)
      Object.keys(data.departments).forEach(function (key) {
        if (data.departments[key] && data.departments[key].bot) App.deptBots[key] = data.departments[key].bot;
      });
    }
    App.deptSync = {
      syncedAt: data.syncedAt || null,
      warnings: Array.isArray(data.warnings) ? data.warnings : [],
      usedCache: !!data.usedCache
    };
  }

  App.ensureProfileDepartments = function (profile) {
    var list = App.departmentList();
    list.forEach(function (dept) {
      if (!profile.departments[dept.key]) profile.departments[dept.key] = App.emptyDepartment();
    });
  };

  App.load = async function (options) {
    var opts = options || {};
    var state = await App.api('/api/state');
    App.state = state;
    App.state.settings = mergeSettings(state.settings);
    App.options = state.options || {};
    App.warnings = Array.isArray(state.warnings) ? state.warnings : [];
    App.deptBots = {};
    App.deptRecords = [];
    App.deptSync = null;
    App.config = makeDepartmentsConfig(null);
    normalizeDepartmentsPayload(state.departments);
    if (!state.departments) normalizeDepartmentsPayload(state.departmentsConfig);
    if (state.remoteAccess && state.remoteAccess.options) {
      App.remote = state.remoteAccess;
    } else {
      App.remote = null;
    }
    if (typeof state.canManageRemoteAccess === 'boolean') App.canManageRemoteAccess = state.canManageRemoteAccess;
    App.ui.selectedMode = null;
    if (App.state.settings && App.state.settings.auth) {
      App.auth = Object.assign({}, App.auth || {}, {
        requirePasswordOnPc: App.state.settings.auth.requirePasswordOnPc !== false
      });
    }
    App.authenticated = true;

    var profiles = Array.isArray(state.profiles) ? state.profiles.map(normalizeProfile) : [];
    state.profiles = profiles;

    var target = null;
    var unsavedTarget = false;
    if (opts.keepProfile !== false && App.profile && profiles.some(function (p) { return p.id === App.profile.id; })) {
      target = profiles.filter(function (p) { return p.id === App.profile.id; })[0];
      target = normalizeProfile(target);
    } else if (opts.keepProfile !== false && App.profile) {
      target = normalizeProfile(App.profile);
      unsavedTarget = true;
    } else if (state.active) {
      target = normalizeProfile(state.active);
    } else if (profiles.length) {
      target = normalizeProfile(profiles[0]);
    }
    if (!target) {
      var created = await App.api('/api/profiles/new', { method: 'POST', body: { name: 'โปรไฟล์ใหม่' } });
      target = normalizeProfile(created.profile);
      unsavedTarget = true;
    }
    App.profile = target;
    App.unsavedIds = unsavedTarget ? new Set([target.id]) : new Set();
    App.ensureProfileDepartments(App.profile);
    App.dirty = false;
    App.state.activeId = state.active ? state.active.id : null;

    showShell();
    renderAll();
    updateDirtyBar();
    refreshSupplementary();
    loadHealth();
    if (App.isDesktop()) {
      App.syncAutostart();
    }
  };

  function refreshSupplementary() {
    var state = App.state || {};
    var jobs = [];
    if (!state.quota) jobs.push(App.refreshQuota(null, true));
    if (!App.remote) jobs.push(App.refreshRemote(null, true));
    if (!Array.isArray(state.devices)) jobs.push(App.refreshDevices(true));
    jobs.push(App.refreshDepartments(true));
    Promise.allSettled(jobs).then(function () { renderAll(); });
  }

  async function loadHealth() {
    try {
      var health = await App.api('/api/health');
      if (health && health.ok) { App.health = health; renderRemoteBadge(); }
    } catch (error) { /* ไม่ใช่ direct loopback — ไม่เป็นไร */ }
  }

  // ---------------------------------------------------------------- rendering
  function renderAll() {
    renderQuota();
    renderRemoteBadge();
    renderTopbarAuth();
    renderNav();
    App.renderView();
  }

  function renderTopbarAuth() {
    var logoutButton = $('logout');
    var autoBadge = $('pcAutoLoginBadge');
    var requireOnPc = !(App.state && App.state.settings && App.state.settings.auth &&
      App.state.settings.auth.requirePasswordOnPc === false);
    var autoLogin = !!App.isLoopbackDirect && !requireOnPc;
    if (logoutButton) logoutButton.classList.toggle('hidden', autoLogin);
    if (autoBadge) autoBadge.classList.toggle('hidden', !autoLogin);
  }

  function renderQuota() {
    var host = $('quotaStrip');
    if (!host) return;
    host.innerHTML = global.OrcaQuotaStrip.render(App);
    global.OrcaQuotaStrip.bind(host, App);
  }

  function renderRemoteBadge() {
    var el = $('remoteBadge');
    if (!el) return;
    var status = App.remoteStatus();
    var label = MODE_LABELS[status.mode] || status.mode;
    el.textContent = label;
    el.className = 'pill' + (status.mode === 'off' ? '' : ' ok');
    el.classList.remove('hidden');
  }

  function renderNav() {
    var buttons = document.querySelectorAll('[data-tab]');
    Array.prototype.forEach.call(buttons, function (button) {
      var active = button.getAttribute('data-tab') === App.tab;
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
  }

  App.renderView = function () {
    var view = $('view');
    if (!view || !App.state || !App.profile) return;
    if (App.tab === 'profile') {
      view.innerHTML = renderProfileView();
      bindProfileBar();
      var deptList = $('deptList');
      if (deptList) global.OrcaDepartmentCard.bind(deptList, App);
    } else if (App.tab === 'blocked') {
      view.innerHTML = global.OrcaBlockedPanel.render(App);
      global.OrcaBlockedPanel.bind(view, App);
    } else if (App.tab === 'departments') {
      view.innerHTML = global.OrcaDepartmentsPanel.render(App);
      global.OrcaDepartmentsPanel.bind(view, App);
    } else if (App.tab === 'settings') {
      view.innerHTML = global.OrcaSettingsPanel.render(App);
      global.OrcaSettingsPanel.bind(view, App);
    }
    updateDirtyBar();
  };

  function renderProfileView() {
    var profiles = profileChoices();
    var select = '<select id="profileSelect" aria-label="เลือกโปรไฟล์">' + profiles.map(function (p) {
      var suffix = '';
      if (App.state.activeId === p.id && !App.unsavedIds.has(p.id)) suffix = ' · ใช้งานอยู่';
      if (App.unsavedIds.has(p.id)) suffix += ' · ยังไม่บันทึก';
      return '<option value="' + esc(p.id) + '"' + (p.id === App.profile.id ? ' selected' : '') + '>' +
        esc(p.name + suffix) + '</option>';
    }).join('') + '</select>';

    var warnings = warningsHtml();
    var optionsError = App.state.optionsError
      ? '<div class="alert danger" role="status">' + esc(App.state.optionsError) + '</div>' : '';
    var departments = visibleDepartments();
    var cards = departments.length
      ? departments.map(function (dept) {
        return global.OrcaDepartmentCard.render(App, dept.key);
      }).join('')
      : '<div class="card"><p class="empty">ยังไม่มีแผนกที่แสดงอยู่ — เพิ่มหรือเปิดแผนกได้ในแท็บ “แผนก”</p></div>';

    return '<div id="profileBar" class="card">' +
      '<div class="profile-toolbar">' +
      '<label class="field grow"><span>โปรไฟล์</span>' + select + '</label>' +
      '<button type="button" class="ghost" data-profile="new">+ ใหม่</button>' +
      '<button type="button" class="ghost" data-profile="copy">ทำสำเนา</button>' +
      '<button type="button" class="ghost" data-profile="rename">เปลี่ยนชื่อ</button>' +
      '<button type="button" class="danger quiet" data-profile="delete">ลบ</button>' +
      '</div>' +
      '<div class="row-actions" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
      '<button type="button" class="ghost" data-profile="activate">★ ใช้โปรไฟล์นี้</button>' +
      '<button type="button" class="primary" data-profile="save">บันทึกโปรไฟล์</button>' +
      '</div>' +
      '<div id="dirtyFlag" class="dirty-flag hidden"><span class="dot" aria-hidden="true"></span>' +
      '<span>มีการแก้ไขที่ยังไม่บันทึก</span><span class="spacer"></span>' +
      '<button type="button" class="ghost small" data-profile="revert">ยกเลิกการแก้</button></div>' +
      '</div>' +
      optionsError +
      '<div id="warnings" class="warnings">' + warnings + '</div>' +
      '<div id="deptList" class="dept-list">' + cards + '</div>';
  }

  function profileChoices() {
    var list = (App.state.profiles || []).slice();
    if (!list.some(function (p) { return p.id === App.profile.id; })) list.unshift(App.profile);
    else list = list.map(function (p) { return p.id === App.profile.id ? App.profile : p; });
    return list;
  }

  App.unsavedIds = App.unsavedIds || new Set();

  function visibleDepartments() {
    return App.departmentList().filter(function (dept) { return !dept.hidden; });
  }

  function warningsHtml() {
    var warnings = App.warnings || [];
    if (!warnings.length) return '';
    return '<div class="card"><div class="card-head"><h3>⚠ คำเตือน (' + warnings.length +
      ' รายการ — เตือนเพื่อให้ทราบ ยังบันทึกได้)</h3></div><ul>' +
      warnings.map(function (warning) { return '<li>' + esc(warning) + '</li>'; }).join('') + '</ul></div>';
  }

  function updateWarningsPanel() {
    var host = $('warnings');
    if (!host) return;
    host.innerHTML = warningsHtml();
  }

  function bindProfileBar() {
    var bar = $('profileBar');
    if (!bar) return;
    bar.onchange = function (event) {
      if (event.target && event.target.id === 'profileSelect') {
        switchProfile(event.target.value);
      }
    };
    bar.onclick = function (event) {
      var button = event.target.closest('button[data-profile]');
      if (!button) return;
      var action = button.getAttribute('data-profile');
      if (action === 'new') newProfile();
      else if (action === 'copy') copyProfile();
      else if (action === 'rename') renameProfile();
      else if (action === 'delete') deleteProfile();
      else if (action === 'activate') activateProfile();
      else if (action === 'save') saveProfile().catch(function () { /* แจ้งเตือนแล้ว */ });
      else if (action === 'revert') revertProfile();
    };
  }

  App.renderDepartmentCard = function (key) {
    var host = document.getElementById('deptList');
    if (!host) return;
    var cards = host.querySelectorAll('[data-dept-card]');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-dept-card') === key) {
        cards[i].outerHTML = global.OrcaDepartmentCard.render(App, key);
        return;
      }
    }
  };

  function updateDirtyBar() {
    var el = $('dirtyFlag');
    if (el) el.classList.toggle('hidden', !App.dirty);
  }

  // ---------------------------------------------------------------- profile actions
  function switchProfile(id) {
    var candidate = (App.state.profiles || []).filter(function (p) { return p.id === id; })[0];
    if (!candidate) return;
    function apply() {
      App.profile = normalizeProfile(candidate);
      App.ensureProfileDepartments(App.profile);
      App.dirty = false;
      App.ui.collapsedDepts = {};
      App.ui.advancedDepts = {};
      renderAll();
      updateDirtyBar();
      refreshWarnings();
    }
    if (App.dirty) {
      App.confirm({
        title: 'เปลี่ยนโปรไฟล์',
        message: 'มีการแก้ไขที่ยังไม่บันทึก ถ้าเปลี่ยนโปรไฟล์ตอนนี้ การแก้ไขจะหายไป',
        confirmLabel: 'เปลี่ยนโปรไฟล์',
        danger: true
      }).then(function (ok) { if (ok) apply(); });
      return;
    }
    apply();
  }

  function newProfile() {
    App.prompt({ title: 'สร้างโปรไฟล์ใหม่', label: 'ชื่อโปรไฟล์', placeholder: 'โปรไฟล์ทำงานปกติ', confirmLabel: '+ สร้าง' })
      .then(async function (name) {
        if (name == null) return;
        try {
          var created = await App.api('/api/profiles/new', { method: 'POST', body: { name: name } });
          var profile = normalizeProfile(created.profile);
          profile.name = name;
          App.profile = profile;
          App.ensureProfileDepartments(App.profile);
          App.unsavedIds.add(profile.id);
          App.dirty = true;
          App.ui.collapsedDepts = {};
          renderAll();
          updateDirtyBar();
          scheduleWarnings();
          App.toast('สร้างโปรไฟล์ใหม่แล้ว — อย่าลืมกดบันทึก');
        } catch (error) { App.toast(error.message, 'danger'); }
      });
  }

  function copyProfile() {
    App.prompt({ title: 'ทำสำเนาโปรไฟล์', label: 'ชื่อสำเนา', value: App.profile.name + ' (สำเนา)', confirmLabel: 'ทำสำเนา' })
      .then(async function (name) {
        if (name == null) return;
        try {
          var created = await App.api('/api/profiles/new', { method: 'POST', body: { name: name } });
          var copy = clone(App.profile);
          copy.id = created.profile.id;
          copy.name = name;
          copy.savedAt = undefined;
          App.profile = normalizeProfile(copy);
          App.ensureProfileDepartments(App.profile);
          App.unsavedIds.add(copy.id);
          App.dirty = true;
          renderAll();
          updateDirtyBar();
          scheduleWarnings();
          App.toast('สร้างสำเนาแล้ว — อย่าลืมกดบันทึก');
        } catch (error) { App.toast(error.message, 'danger'); }
      });
  }

  function renameProfile() {
    App.prompt({ title: 'เปลี่ยนชื่อโปรไฟล์', label: 'ชื่อใหม่', value: App.profile.name, confirmLabel: 'บันทึกชื่อ' })
      .then(function (name) {
        if (name == null) return;
        App.profile.name = name;
        App.touch();
        renderAll();
      });
  }

  async function deleteProfile() {
    var saved = (App.state.profiles || []).some(function (p) { return p.id === App.profile.id; });
    var ok = await App.confirm({
      title: 'ลบโปรไฟล์',
      message: 'ลบโปรไฟล์ “' + App.profile.name + '” หรือไม่',
      confirmLabel: 'ลบโปรไฟล์',
      danger: true
    });
    if (!ok) return;
    try {
      if (saved) await App.api('/api/profiles/' + encodeURIComponent(App.profile.id), { method: 'DELETE' });
      App.state.profiles = (App.state.profiles || []).filter(function (p) { return p.id !== App.profile.id; });
      App.unsavedIds.delete(App.profile.id);
      if (App.state.activeId === App.profile.id) App.state.activeId = null;
      var next = App.state.profiles[0];
      if (!next) {
        var created = await App.api('/api/profiles/new', { method: 'POST', body: { name: 'โปรไฟล์ใหม่' } });
        next = normalizeProfile(created.profile);
        App.state.profiles = [next];
      }
      App.profile = normalizeProfile(next);
      App.ensureProfileDepartments(App.profile);
      App.dirty = false;
      renderAll();
      updateDirtyBar();
      refreshWarnings();
      App.toast('ลบโปรไฟล์แล้ว');
    } catch (error) { App.toast(error.message, 'danger'); }
  }

  async function activateProfile() {
    try {
      await saveProfile(true);
      await App.api('/api/active', { method: 'POST', body: { id: App.profile.id } });
      App.state.activeId = App.profile.id;
      renderAll();
      App.toast('ตั้งเป็นโปรไฟล์ที่ใช้งานแล้ว', 'ok');
    } catch (error) { App.toast(error.message, 'danger'); }
  }

  async function revertProfile() {
    var savedProfile = (App.state.profiles || []).filter(function (p) { return p.id === App.profile.id; })[0];
    if (!savedProfile) {
      var ok = await App.confirm({
        title: 'ยกเลิกการแก้ไข',
        message: 'โปรไฟล์นี้ยังไม่เคยบันทึก — ต้องการทิ้งการแก้ไขหรือไม่',
        confirmLabel: 'ทิ้งการแก้ไข',
        danger: true
      });
      if (!ok) return;
      App.unsavedIds.delete(App.profile.id);
      var next = (App.state.profiles || []).filter(function (p) { return p.id !== App.profile.id; })[0];
      if (!next) {
        var created = await App.api('/api/profiles/new', { method: 'POST', body: { name: 'โปรไฟล์ใหม่' } });
        next = normalizeProfile(created.profile);
        App.state.profiles = [next];
      }
      App.profile = normalizeProfile(next);
      App.ensureProfileDepartments(App.profile);
      App.dirty = false;
      renderAll();
      updateDirtyBar();
      refreshWarnings();
      return;
    }
    App.profile = normalizeProfile(savedProfile);
    App.ensureProfileDepartments(App.profile);
    App.dirty = false;
    renderAll();
    updateDirtyBar();
    refreshWarnings();
    App.toast('ยกเลิกการแก้ไขแล้ว');
  }

  async function saveProfile(silent) {
    if (!App.profile) return;
    try {
      var response = await App.api('/api/profiles', { method: 'POST', body: App.profile });
      App.profile = normalizeProfile(response.profile || App.profile);
      App.ensureProfileDepartments(App.profile);
      App.unsavedIds.delete(App.profile.id);
      var profiles = (App.state.profiles || []).filter(function (p) { return p.id !== App.profile.id; });
      profiles.push(App.profile);
      App.state.profiles = profiles;
      App.dirty = false;
      renderAll();
      updateDirtyBar();
      await refreshWarnings();
      if (!silent) App.toast('บันทึกโปรไฟล์แล้ว', 'ok');
    } catch (error) {
      App.toast(error.message, 'danger');
      throw error;
    }
  }

  App.touch = function () {
    App.dirty = true;
    updateDirtyBar();
    scheduleWarnings();
  };

  function scheduleWarnings() {
    if (App.warningsTimer) clearTimeout(App.warningsTimer);
    App.warningsTimer = setTimeout(function () {
      refreshWarnings();
    }, 600);
  }

  async function refreshWarnings() {
    if (!App.profile) return;
    try {
      var response = await App.api('/api/warnings', { method: 'POST', body: App.profile });
      var next = Array.isArray(response.warnings) ? response.warnings : [];
      var changed = JSON.stringify(next) !== JSON.stringify(App.warnings);
      App.warnings = next;
      if (changed) {
        updateWarningsPanel();
        if (App.tab === 'profile') {
          var host = document.getElementById('deptList');
          if (host) {
            var cards = host.querySelectorAll('[data-dept-card]');
            Array.prototype.forEach.call(cards, function (card) {
              card.outerHTML = global.OrcaDepartmentCard.render(App, card.getAttribute('data-dept-card'));
            });
          }
        }
      }
    } catch (error) { /* คำเตือนเป็นแบบไม่บังคับ */ }
  }

  // ---------------------------------------------------------------- global blocked / settings
  App.saveGlobalBlocked = async function (rules) {
    try {
      var response = await App.api('/api/settings', { method: 'POST', body: { globalBlocked: rules } });
      App.state.settings = mergeSettings(response.settings || Object.assign({}, App.state.settings, { globalBlocked: rules }));
      renderAll();
      refreshWarnings();
      App.toast('บันทึกรายการห้ามใช้ส่วนกลางแล้ว', 'ok');
      return true;
    } catch (error) {
      App.toast(error.message, 'danger');
      return false;
    }
  };

  App.saveSettings = async function (patch) {
    try {
      var response = await App.api('/api/settings', { method: 'POST', body: patch });
      App.state.settings = mergeSettings(response.settings || Object.assign({}, App.state.settings, patch));
      await App.load({ keepProfile: true });
      App.toast('บันทึกการตั้งค่าแล้ว', 'ok');
    } catch (error) {
      App.toast(error.message, 'danger');
    }
  };

  App.saveDesktopSettings = async function (patch) {
    var desktop = Object.assign({}, App.desktopSettings(), patch);
    if (App.isDesktop() && patch && typeof patch.autoStart === 'boolean') {
      try {
        var actual = await App.desktopInvoke('desktop_autostart_set', { enabled: patch.autoStart });
        if (typeof actual === 'boolean') desktop.autoStart = actual;
      } catch (error) {
        var detail = error && error.message ? error.message : String(error || '');
        App.toast('ปรับการเปิดอัตโนมัติพร้อม Windows ไม่สำเร็จ' + (detail ? ': ' + detail : ''), 'danger');
        App.renderView();
        return;
      }
    }
    try {
      var response = await App.api('/api/settings', { method: 'POST', body: { desktop: desktop } });
      if (response.settings) App.state.settings = mergeSettings(response.settings);
      else App.state.settings.desktop = desktop;
      App.toast('บันทึกการตั้งค่าโปรแกรมแล้ว', 'ok');
    } catch (error) {
      App.toast(error.message, 'danger');
      App.renderView();
    }
  };

  App.saveDepartmentsConfig = async function (patch) {
    var current = App.departmentsConfig();
    var next = {
      version: number(current.version, 1),
      hidden: patch.hidden !== undefined ? patch.hidden : current.hidden,
      overrides: patch.overrides !== undefined ? patch.overrides : current.overrides,
      custom: patch.custom !== undefined ? patch.custom : current.custom,
      discoveredBotsCache: current.discoveredBotsCache || null
    };
    App.config = makeDepartmentsConfig(next);
    try {
      // สัญญา REST ที่ตกลงกับ W3: { config: { version, hidden, overrides, custom, discoveredBotsCache } }
      // W3 ตอบกลับ { ok, departments, warnings, usedCache, syncedAt, config }
      var response = await App.api('/api/departments/config', { method: 'POST', body: { config: next } });
      normalizeDepartmentsPayload(response);
      App.ensureProfileDepartments(App.profile);
      renderAll();
      App.toast('บันทึกการจัดการแผนกแล้ว', 'ok');
      return true;
    } catch (error) {
      App.toast(error.message, 'danger');
      await App.refreshDepartments(true);
      renderAll();
      return false;
    }
  };

  App.syncDepartments = async function () {
    try {
      App.toast('กำลังซิงก์รายชื่อแผนก…');
      var response = await App.api('/api/departments?refresh=1');
      normalizeDepartmentsPayload(response);
      App.ensureProfileDepartments(App.profile);
      renderAll();
      App.toast('ซิงก์รายชื่อแผนกแล้ว', 'ok');
    } catch (error) {
      App.toast(error.message, 'danger');
    }
  };

  App.refreshDepartments = async function (silent) {
    try {
      var response = await App.api('/api/departments');
      normalizeDepartmentsPayload(response);
      if (!silent) { App.ensureProfileDepartments(App.profile); renderAll(); }
    } catch (error) {
      if (!silent) App.toast(error.message, 'danger');
    }
  };

  // ---------------------------------------------------------------- quota / remote / devices
  App.refreshQuota = async function (button, silent) {
    if (button) { button.disabled = true; button.textContent = 'กำลังรีเฟรช…'; }
    try {
      var quota = await App.api('/api/quota?refresh=1');
      App.quotaCache = quota;
      if (!App.state) App.state = {};
      App.state.quota = quota;
      renderQuota();
      if (!silent) App.toast('รีเฟรชโควตาแล้ว', 'ok');
    } catch (error) {
      if (!silent) App.toast(error.message, 'danger');
    } finally {
      if (button) { button.disabled = false; button.textContent = '↻ รีเฟรช'; }
    }
  };

  App.refreshRemote = async function (button, silent) {
    if (button) button.disabled = true;
    try {
      var response = await App.api('/api/remote-access');
      if (response.status) App.remote = response.status;
      else if (response.mode) App.remote = response;
      if (typeof response.canManageRemoteAccess === 'boolean') App.canManageRemoteAccess = response.canManageRemoteAccess;
      if (App.remote && App.remote.mode) App.state.settings.remoteAccess.mode = App.remote.mode;
      renderAll();
    } catch (error) {
      if (!silent) App.toast(error.message, 'danger');
    } finally {
      if (button) button.disabled = false;
    }
  };

  App.applyRemoteMode = async function (mode) {
    if (!mode) { App.toast('กรุณาเลือกโหมดการเข้าถึงระยะไกล', 'danger'); return; }
    if (!App.canManage()) {
      App.toast('เพื่อความปลอดภัย การเปิด/ปิดหรือเปลี่ยนโหมดการเข้าถึงระยะไกลทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น', 'danger');
      return;
    }
    try {
      var response = await App.api('/api/remote-access/mode', { method: 'POST', body: { mode: mode } });
      if (response.status) App.remote = response.status;
      else if (response.remoteAccess) App.remote = null;
      if (!App.remote) await App.refreshRemote(null, true);
      App.remoteError = null;
      App.ui.selectedMode = App.remote ? App.remote.mode : mode;
      if (App.remote) {
        App.state.settings.remoteAccess.mode = App.remote.mode;
        App.ui.selectedMode = App.remote.mode;
      }
      renderAll();
      App.toast('สลับโหมดการเข้าถึงระยะไกลแล้ว', 'ok');
    } catch (error) {
      var status = error && error.data && error.data.status ? error.data.status : null;
      if (status) App.remote = status;
      App.remoteError = { mode: mode, message: error.message, status: status };
      App.ui.selectedMode = mode;
      renderAll();
      App.toast(error.message, 'danger');
    }
  };

  App.refreshDevices = async function (silent) {
    try {
      var response = await App.api('/api/devices');
      var devices = Array.isArray(response.devices) ? response.devices : [];
      if (!App.state) App.state = {};
      App.state.devices = devices;
      if (!silent && App.tab === 'settings') renderAll();
    } catch (error) {
      if (!silent) App.toast(error.message, 'danger');
    }
  };

  App.revokeDevice = async function (deviceId) {
    var devices = App.devices();
    var device = devices.filter(function (entry) { return entry.id === deviceId; })[0];
    var ok = await App.confirm({
      title: 'เพิกถอนสิทธิ์อุปกรณ์',
      message: 'เพิกถอนสิทธิ์ “' + (device ? device.name : deviceId) + '” หรือไม่ — อุปกรณ์นั้นจะใช้งานไม่ได้ทันที',
      confirmLabel: 'เพิกถอนสิทธิ์',
      danger: true
    });
    if (!ok) return;
    try {
      await App.api('/api/devices/' + encodeURIComponent(deviceId), { method: 'DELETE' });
      if (device && device.isCurrent) {
        handleUnauthorized('สิทธิ์ของอุปกรณ์นี้ถูกเพิกถอนแล้ว กรุณาจับคู่ใหม่จากเครื่องคอมหลัก หรือเข้าสู่ระบบด้วยรหัสผ่าน');
        return;
      }
      await App.refreshDevices(true);
      App.renderView();
      App.toast('เพิกถอนสิทธิ์อุปกรณ์แล้ว', 'ok');
    } catch (error) { App.toast(error.message, 'danger'); }
  };

  App.revokeAllDevices = async function () {
    var ok = await App.confirm({
      title: 'เพิกถอนอุปกรณ์ทั้งหมด',
      message: 'เพิกถอนสิทธิ์อุปกรณ์ที่จับคู่ทั้งหมดหรือไม่ — มือถือทุกเครื่องจะหลุดการเชื่อมต่อทันที',
      confirmLabel: 'เพิกถอนทั้งหมด',
      danger: true
    });
    if (!ok) return;
    try {
      var response = await App.api('/api/devices/revoke-all', { method: 'POST' });
      await App.refreshDevices(true);
      App.renderView();
      App.toast('เพิกถอนอุปกรณ์ทั้งหมดแล้ว' + (response && response.revokedCount ? ' (' + response.revokedCount + ' เครื่อง)' : ''), 'ok');
    } catch (error) { App.toast(error.message, 'danger'); }
  };

  App.openPairing = function () {
    if (!App.canManage()) {
      App.toast('เพื่อความปลอดภัย การสร้างรหัสจับคู่มือถือทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น', 'danger');
      return;
    }
    global.OrcaPairingModal.open(App);
  };

  App.openBlockedRuleEditor = function (options) {
    return global.OrcaBlockedPanel.openRuleEditor(App, options || {});
  };

  // ---------------------------------------------------------------- security / backup / desktop
  App.changePassword = async function (payload) {
    try {
      await App.api('/api/change-password', {
        method: 'POST',
        // signOutAllDevices = checkbox ของเจ้าของ (ค่าเริ่มต้นไม่เพิกถอนอุปกรณ์ที่จับคู่ไว้)
        body: {
          currentPassword: payload.currentPassword,
          newPassword: payload.newPassword,
          signOutAllDevices: !!payload.signOutAllDevices
        }
      });
      App.toast(payload.signOutAllDevices
        ? 'เปลี่ยนรหัสผ่านแล้ว และออกจากระบบทุกเครื่องที่จับคู่ไว้'
        : 'เปลี่ยนรหัสผ่านแล้ว (มือถือที่จับคู่ไว้ยังใช้งานได้)', 'ok');
      if (payload.signOutAllDevices) {
        // เซิร์ฟเวอร์ออกจากระบบทุกเครื่องรวมเครื่องนี้และล้าง cookie แล้ว — พาผู้ใช้กลับหน้า login
        App.authenticated = false;
        global.location.reload();
        return;
      }
      App.renderView();
    } catch (error) { App.toast(error.message, 'danger'); }
  };

  App.setPcPasswordPolicy = async function (requirePasswordOnPc, currentPassword) {
    var body = { requirePasswordOnPc: !!requirePasswordOnPc };
    if (currentPassword !== undefined) body.currentPassword = currentPassword;
    try {
      var response = await App.api('/api/auth/pc-policy', { method: 'POST', body: body });
      if (response && response.settings) {
        App.state.settings = mergeSettings(response.settings);
      } else if (App.state && App.state.settings) {
        App.state.settings.auth = { requirePasswordOnPc: !!requirePasswordOnPc };
      }
      App.auth = Object.assign({}, App.auth || {}, { requirePasswordOnPc: !!requirePasswordOnPc });
      if (response && response.requiresLogin) {
        App.toast('เปิดการถามรหัสผ่านบนเครื่องคอมหลักแล้ว กรุณาเข้าสู่ระบบ', 'ok');
        App.authenticated = false;
        global.location.reload();
        return true;
      }
      renderAll();
      App.toast(requirePasswordOnPc
        ? 'เปิดการถามรหัสผ่านบนเครื่องคอมหลักแล้ว'
        : 'ปิดการถามรหัสผ่านบนเครื่องคอมหลักแล้ว (มือถือและระยะไกลยังบังคับยืนยันตัวตนเสมอ)', 'ok');
      return true;
    } catch (error) {
      App.toast(error.message, 'danger');
      renderAll();
      return false;
    }
  };

  App.setupBackupPassword = async function (password) {
    var requireOnPc = !(App.state && App.state.settings && App.state.settings.auth &&
      App.state.settings.auth.requirePasswordOnPc === false);
    try {
      await App.api('/api/setup', {
        method: 'POST',
        body: { password: password, requirePasswordOnPc: requireOnPc }
      });
      App.auth = Object.assign({}, App.auth || {}, { hasPassword: true });
      renderAll();
      App.toast('ตั้งรหัสผ่านสำรองแล้ว', 'ok');
      return true;
    } catch (error) {
      App.toast(error.message, 'danger');
      return false;
    }
  };

  // W3 ต้องรองรับ { allPasswordSessions: true } = ล้างเฉพาะ sessions.json ทั้งหมด
  // โดยไม่แตะ devices.json (อุปกรณ์ที่จับคู่ไว้ยังใช้งานต่อ)
  App.logoutPasswordSessions = async function () {
    var ok = await App.confirm({
      title: 'ออกจากระบบทุกเซสชันรหัสผ่าน',
      message: 'ล้างเซสชันที่ล็อกอินด้วยรหัสผ่านทั้งหมด (อุปกรณ์ที่จับคู่ไว้ไม่ถูกเพิกถอน)',
      confirmLabel: 'ออกจากระบบทุกเซสชัน'
    });
    if (!ok) return;
    try {
      var response = await App.api('/api/logout', { method: 'POST', body: { allPasswordSessions: true } });
      if (response && response.pcAutoLoginActive) {
        App.toast('ล้างเซสชันรหัสผ่านทั้งหมดแล้ว (เครื่องคอมหลักยังเข้าใช้งานอัตโนมัติอยู่)', 'ok');
        return;
      }
      App.authenticated = false;
      global.location.reload();
    } catch (error) { App.toast(error.message, 'danger'); }
  };

  App.exportBackup = async function () {
    try {
      var response = await fetch('/api/backup/export');
      if (!response.ok) throw new Error('ส่งออกข้อมูลสำรองไม่สำเร็จ (HTTP ' + response.status + ')');
      var blob = await response.blob();
      var stamp = new Date().toISOString().slice(0, 10);
      var url = URL.createObjectURL(blob);
      var link = document.createElement('a');
      link.href = url;
      link.download = 'orca-console-backup-' + stamp + '.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      App.toast('ส่งออกข้อมูลสำรองแล้ว', 'ok');
    } catch (error) { App.toast(error.message, 'danger'); }
  };

  App.importBackup = async function (file) {
    var ok = await App.confirm({
      title: 'นำเข้าข้อมูลสำรอง',
      message: 'นำเข้าข้อมูลสำรองจากไฟล์ “' + file.name + '” หรือไม่ — ข้อมูลปัจจุบันจะถูกเขียนทับ',
      confirmLabel: 'นำเข้า',
      danger: true
    });
    if (!ok) return;
    try {
      var text = await file.text();
      var payload;
      try { payload = JSON.parse(text); }
      catch (error) { throw new Error('ไฟล์สำรองไม่ใช่ JSON ที่ถูกต้อง'); }
      await App.api('/api/backup/import', { method: 'POST', body: payload });
      App.dirty = false;
      await App.load({ keepProfile: false });
      App.toast('นำเข้าข้อมูลสำรองแล้ว', 'ok');
    } catch (error) { App.toast(error.message, 'danger'); }
  };

  App.checkUpdates = function () {
    if (typeof global.__ORCA_CHECK_UPDATES__ === 'function') {
      global.__ORCA_CHECK_UPDATES__();
      return;
    }
    App.toast('การตรวจหาอัปเดตทำได้ในแอป Windows เท่านั้น');
  };

  // W5/Tauri ต้องฉีด window.__ORCA_OPEN_DATA_DIR__ เพื่อเปิดโฟลเดอร์
  // %USERPROFILE%\.orca\console-data ใน File Explorer
  App.openDataDir = function () {
    if (typeof global.__ORCA_OPEN_DATA_DIR__ === 'function') {
      try {
        global.__ORCA_OPEN_DATA_DIR__();
        return;
      } catch (error) {
        App.toast('เปิดโฟลเดอร์ data/ ไม่สำเร็จ', 'danger');
        return;
      }
    }
    App.toast('การเปิดโฟลเดอร์ data/ ยังไม่พร้อม — ต้องเชื่อมกับแอป Windows (W5)');
  };

  App.previewAutoPick = async function (key, button) {
    var dept = App.profile.departments[key];
    if (!dept) return;
    var host = button.closest('.advanced-block').querySelector('[data-autopick-result]');
    if (host) host.innerHTML = '<p class="hint">กำลังคำนวณลำดับตามโควตา…</p>';
    try {
      var response = await App.api('/api/autopick/preview', {
        method: 'POST',
        // สัญญา REST ที่ตกลงกับ W3: { choices, coordinatorProvider?, blockedRules? } → AutoPickResult
        // เป็นตัวอย่างลำดับของ "คนทำ" เท่านั้น (ไม่รวมคนตรวจ/ escalation)
        body: {
          choices: dept.workers,
          coordinatorProvider: App.state.settings.coordinatorProvider,
          blockedRules: (App.state.settings.globalBlocked || []).concat(dept.blocked || [])
        }
      });
      var ordered = Array.isArray(response.ordered) ? response.ordered : [];
      var ineligible = Array.isArray(response.ineligibleItems) ? response.ineligibleItems : [];
      var html = '';
      if (ordered.length) {
        html += '<ol class="hint" style="margin:8px 0 0">' + ordered.map(function (choice) {
          return '<li>' + esc(choice.provider + ' / ' + choice.agent + ' / ' + choice.model + ' / ' + (choice.effort || 'ไม่ระบุ')) + '</li>';
        }).join('') + '</ol>';
      } else {
        html += '<p class="hint">ไม่มีตัวเลือกที่พร้อมใช้ในขณะนี้</p>';
      }
      if (ineligible.length) {
        html += '<ul class="hint" style="margin:6px 0 0">' + ineligible.map(function (item) {
          var choice = item.choice || {};
          return '<li>ห้ามใช้: ' + esc((choice.provider || '') + ' / ' + (choice.model || '')) +
            ' — ' + esc(item.reason || item.status || '') + '</li>';
        }).join('') + '</ul>';
      }
      if (Array.isArray(response.reasons) && response.reasons.length) {
        html += '<p class="faint">' + response.reasons.map(esc).join(' · ') + '</p>';
      }
      if (host) host.innerHTML = html || '<p class="hint">ไม่มีข้อมูล</p>';
    } catch (error) {
      if (host) host.innerHTML = '<p class="form-error">' + esc(error.message) + '</p>';
    }
  };

  // ---------------------------------------------------------------- auth actions
  async function login(password) {
    clearFormError('password');
    var remember = $('rememberMe') ? $('rememberMe').checked : false;
    try {
      await App.api('/api/login', {
        method: 'POST',
        body: { password: password, rememberMe: remember, clientType: 'web' }
      });
      if (App.lockoutTimer) { clearInterval(App.lockoutTimer); App.lockoutTimer = null; }
      await App.load({ keepProfile: false });
    } catch (error) {
      if (error.status === 429) {
        setFormError('password', 'มีการลองผิดหลายครั้ง ระบบล็อกการเข้าสู่ระบบชั่วคราว');
        showLockout(error.retryAfterSec || 300);
        return;
      }
      if (error.status === 503) {
        var box = $('settingsErrorBox');
        if (box) box.classList.remove('hidden');
        setFormError('password', error.message);
        return;
      }
      setFormError('password', error.message || 'เข้าสู่ระบบไม่สำเร็จ');
    }
  }

  async function setup(password) {
    clearFormError('password');
    var confirmValue = $('passwordConfirm') ? $('passwordConfirm').value : '';
    if (password.length < 8 || password.length > 128) {
      setFormError('password', 'รหัสผ่านต้องมี 8–128 ตัวอักษร');
      return;
    }
    if (password !== confirmValue) {
      setFormError('password', 'รหัสผ่านทั้งสองช่องไม่ตรงกัน');
      return;
    }
    var noPcPassword = $('setupPcNoPassword') ? $('setupPcNoPassword').checked : false;
    var requirePasswordOnPc = !noPcPassword;
    try {
      await App.api('/api/setup', {
        method: 'POST',
        body: { password: password, requirePasswordOnPc: requirePasswordOnPc }
      });
      App.auth = Object.assign({}, App.auth || {}, {
        hasPassword: true,
        requirePasswordOnPc: requirePasswordOnPc
      });
      await App.load({ keepProfile: false });
    } catch (error) {
      if (error.status === 403) {
        setFormError('password', 'การตั้งรหัสผ่านครั้งแรกทำได้เฉพาะบนเครื่องคอมหลัก (127.0.0.1) เท่านั้น');
        return;
      }
      if (error.status === 409) {
        setFormError('password', 'ตั้งรหัสผ่านไปแล้ว — กรุณาเข้าสู่ระบบ');
        App.setupMode = false;
        return;
      }
      setFormError('password', error.message || 'ตั้งรหัสผ่านไม่สำเร็จ');
    }
  }

  async function redeemPairing(code, deviceName) {
    clearFormError('pair');
    try {
      await App.api('/api/pairing/redeem', {
        method: 'POST',
        body: { code: code, deviceName: deviceName }
      });
      if (App.lockoutTimer) { clearInterval(App.lockoutTimer); App.lockoutTimer = null; }
      await App.load({ keepProfile: false });
    } catch (error) {
      if (error.status === 429) {
        setFormError('pair', 'มีการลองผิดหลายครั้ง ระบบล็อกการเข้าสู่ระบบชั่วคราว');
        showLockout(error.retryAfterSec || 300);
        return;
      }
      if (error.status === 401) {
        setFormError('pair', 'รหัสจับคู่ไม่ถูกต้อง ถูกใช้ไปแล้ว หรือหมดอายุ (10 นาที) กรุณาสร้างรหัสใหม่บนเครื่องคอมหลัก');
        return;
      }
      if (error.status === 403) {
        setFormError('pair', 'การจับคู่ด้วยรหัสทำได้เฉพาะเครื่องที่เชื่อมต่ออยู่ — กรุณาตรวจสอบรหัสอีกครั้ง');
        return;
      }
      setFormError('pair', error.message || 'จับคู่อุปกรณ์ไม่สำเร็จ');
    }
  }

  // ---------------------------------------------------------------- pairing code in URL
  function readPairHash() {
    var hash = global.location.hash || '';
    if (!hash) return null;
    var match = /(?:^#|[#&])pair=([^&]+)/.exec(hash);
    if (!match) return null;
    var code;
    try { code = decodeURIComponent(match[1]); } catch (error) { code = match[1]; }
    try {
      global.history.replaceState(null, '', global.location.pathname + global.location.search);
    } catch (error) {
      global.location.hash = '';
    }
    return code;
  }

  function openForgotPasswordGuide() {
    // ห้ามยิง HTTP หรือ IPC รีเซ็ตรหัสผ่านจากหน้าเว็บ — แสดงเฉพาะคำแนะนำวิธีทำบนเครื่องคอมหลัก
    App.modal({
      title: 'วิธีรีเซ็ตรหัสผ่านบนเครื่องคอมหลัก',
      bodyHtml: '<p>เพื่อความปลอดภัย หน้าเว็บไม่สามารถสั่งรีเซ็ตรหัสผ่านได้ ต้องทำที่หน้าเครื่องคอมหลักด้วยวิธีใดวิธีหนึ่ง:</p>' +
        '<ol>' +
        '<li><strong>โปรแกรม Windows (Tauri):</strong> คลิกขวาที่ไอคอน <strong>Orca Console</strong> ตรง System Tray (มุมขวาล่าง) แล้วเลือก <strong>“รีเซ็ตรหัสผ่าน…”</strong> จากนั้นกดยืนยันในหน้าต่างระบบ</li>' +
        '<li><strong>รุ่นหน้าเว็บ (Terminal):</strong> เปิด Terminal ในโฟลเดอร์โปรเจกต์บนคอมหลักแล้วรันคำสั่ง <code>npm run reset-password</code> จากนั้นพิมพ์ <code>RESET</code> เพื่อยืนยัน</li>' +
        '</ol>' +
        '<p class="hint">หลังรีเซ็ตสำเร็จ ระบบจะออกจากระบบทุกเซสชันรหัสผ่านและพาไปตั้งรหัสผ่านใหม่ (อุปกรณ์มือถือที่จับคู่ไว้ยังคงใช้งานได้ตามเดิม)</p>',
      actions: [{ label: 'เข้าใจแล้ว', value: null, primary: true }]
    });
  }

  // ---------------------------------------------------------------- init
  function bindEvents() {
    var authTabs = document.querySelectorAll('[data-authtab]');
    Array.prototype.forEach.call(authTabs, function (button) {
      button.addEventListener('click', function () { setAuthTab(button.getAttribute('data-authtab')); });
    });

    $('passwordToggle').addEventListener('click', function () {
      var input = $('password');
      var showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      this.textContent = showing ? 'แสดง' : 'ซ่อน';
      this.setAttribute('aria-label', showing ? 'แสดงรหัสผ่าน' : 'ซ่อนรหัสผ่าน');
    });

    $('passwordForm').addEventListener('submit', function (event) {
      event.preventDefault();
      var password = $('password').value;
      if (App.setupMode) setup(password);
      else login(password);
    });

    $('pairForm').addEventListener('submit', function (event) {
      event.preventDefault();
      var code = $('pairCode').value.trim();
      var deviceName = $('pairDeviceName').value.trim() || defaultDeviceName();
      if (!code) { setFormError('pair', 'กรุณากรอกรหัสจับคู่'); return; }
      redeemPairing(code, deviceName);
    });

    var navButtons = document.querySelectorAll('[data-tab]');
    Array.prototype.forEach.call(navButtons, function (button) {
      button.addEventListener('click', function () {
        App.tab = button.getAttribute('data-tab');
        renderNav();
        App.renderView();
        var view = $('view');
        if (view) view.focus();
      });
    });

    var forgotButton = $('forgotPasswordLink');
    if (forgotButton) {
      forgotButton.addEventListener('click', function () { openForgotPasswordGuide(); });
    }

    var pcAutoBadge = $('pcAutoLoginBadge');
    if (pcAutoBadge) {
      pcAutoBadge.addEventListener('click', function () {
        App.tab = 'settings';
        renderNav();
        App.renderView();
        var view = $('view');
        if (view) view.focus();
      });
    }

    $('logout').addEventListener('click', async function () {
      try {
        await App.api('/api/logout', { method: 'POST', body: {} });
        App.authenticated = false;
        global.location.reload();
      } catch (error) { App.toast(error.message, 'danger'); }
    });

    global.addEventListener('beforeunload', function (event) {
      if (!App.dirty) return;
      event.preventDefault();
      event.returnValue = '';
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        var openModal = document.querySelector('.modal-backdrop');
        if (openModal) return;
        showAuthNotice('');
      }
    });
  }

  async function init() {
    var hashCode = readPairHash();
    if (hashCode) {
      App.pendingPairCode = hashCode;
      $('pairCode').value = hashCode;
      $('pairDeviceName').value = defaultDeviceName();
    }
    bindEvents();
    try {
      var auth = await App.api('/api/auth-state');
      App.auth = auth;
      App.isLoopbackDirect = !!auth.isLoopbackDirect;
      if (auth.authenticated) {
        await App.load({ keepProfile: false });
        return;
      }
      configureAuth(auth);
    } catch (error) {
      $('boot').textContent = 'เชื่อมต่อ Orca Console ไม่ได้: ' + error.message;
    }
  }

  global.OrcaApp = App;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : globalThis);
