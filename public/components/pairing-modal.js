/*
 * pairing-modal.js — หน้าต่าง "จับคู่มือถือใหม่"
 * QR + รหัสจับคู่ + คัดลอก + นับถอยหลัง 10 นาที + สร้างรหัสใหม่ / ยกเลิก
 * สร้าง QR ในเครื่อง 100% (ไม่ส่งข้อมูลออก)
 */
(function (global) {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function formatRemaining(ms) {
    var total = Math.max(0, Math.ceil(ms / 1000));
    var minutes = Math.floor(total / 60);
    var seconds = total % 60;
    return (minutes < 10 ? '0' : '') + minutes + ':' + (seconds < 10 ? '0' : '') + seconds;
  }

  function pairUrlFor(app, result) {
    if (result && result.pairUrl) return result.pairUrl;
    var status = app.remoteStatus && app.remoteStatus();
    var base = (status && status.activeUrl) || (typeof location !== 'undefined' ? location.origin : '');
    base = String(base || '').replace(/\/+$/, '');
    return base + '/#pair=' + (result && result.code ? result.code : '');
  }

  function open(app) {
    if (!app.canManage()) {
      app.toast('เพื่อความปลอดภัย การสร้างรหัสจับคู่มือถือทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น', 'danger');
      return;
    }
    var root = document.getElementById('modalRoot');
    if (!root) return;
    var timer = null;
    var closed = false;
    var pending = false;
    var previousFocus = document.activeElement;

    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('role', 'presentation');
    var dialog = document.createElement('div');
    dialog.className = 'modal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'pairModalTitle');
    backdrop.appendChild(dialog);
    root.appendChild(backdrop);
    document.body.style.overflow = 'hidden';

    function close(removePending) {
      if (closed) return;
      closed = true;
      if (timer) { clearInterval(timer); timer = null; }
      document.removeEventListener('keydown', onKeydown);
      backdrop.remove();
      document.body.style.overflow = '';
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
      if (removePending) {
        app.api('/api/pairing/pending', { method: 'DELETE' }).catch(function () { /* ไม่สำคัญ */ });
      }
    }

    function onKeydown(event) {
      if (event.key === 'Escape') { event.preventDefault(); close(pending); }
    }
    document.addEventListener('keydown', onKeydown);
    backdrop.addEventListener('click', function (event) {
      if (event.target === backdrop) close(pending);
    });

    function header() {
      return '<div class="modal-head"><h2 id="pairModalTitle">จับคู่มือถือใหม่</h2>' +
        '<button type="button" class="ghost small" data-pair-close aria-label="ปิดหน้าต่าง">✕</button></div>';
    }

    function loadingView() {
      dialog.innerHTML = header() + '<p class="hint">กำลังสร้างรหัสจับคู่…</p>';
      wireClose();
    }

    function wireClose() {
      var closeButton = dialog.querySelector('[data-pair-close]');
      if (closeButton) closeButton.addEventListener('click', function () { close(pending); });
    }

    function successView(result) {
      pending = true;
      var url = pairUrlFor(app, result);
      var expiresAt = result.expiresAt ? new Date(result.expiresAt).getTime() : Date.now() + 10 * 60 * 1000;
      var status = app.remoteStatus && app.remoteStatus();
      var off = !status || status.mode === 'off';
      var svg = '';
      try {
        svg = global.OrcaQR.toSvg(url, { size: 240, label: 'QR สำหรับจับคู่มือถือ' });
      } catch (error) {
        svg = '<p class="form-error">สร้าง QR ไม่สำเร็จ: ' + esc(error.message) + '</p>';
      }
      dialog.innerHTML = header() +
        '<div class="pair-body">' +
        '<p class="hint">สแกน QR ด้วยกล้องมือถือ หรือคัดลอกรหัสไปวางในหน้าล็อกอิน</p>' +
        (off ? '<div class="alert warn">โหมดระยะไกลยังปิดอยู่ — เปิดช่องทางระยะไกลข้อ 2 ก่อน เพื่อให้มือถือจากนอกบ้านเชื่อมต่อได้</div>' : '') +
        '<div class="pair-qr">' + svg + '</div>' +
        '<p class="hint" style="margin-top:10px">รหัสจับคู่ (ใช้ได้ครั้งเดียว):</p>' +
        '<div class="pair-code" data-pair-code>' + esc(result.code) + '</div>' +
        '<p class="pair-countdown" data-pair-countdown aria-live="polite"></p>' +
        '<p class="hint mono" style="word-break:break-all">' + esc(url) + '</p>' +
        '<div class="pair-actions">' +
        '<button type="button" class="primary small" data-copy-code>คัดลอกรหัส</button>' +
        '<button type="button" class="ghost small" data-copy-link>คัดลอกลิงก์จับคู่</button>' +
        '</div>' +
        '<div class="pair-actions" style="margin-top:14px">' +
        '<button type="button" class="ghost" data-regenerate>สร้างรหัสใหม่</button>' +
        '<button type="button" class="ghost" data-pair-cancel>ปิด/ยกเลิก</button>' +
        '</div>' +
        '</div>';

      var countdown = dialog.querySelector('[data-pair-countdown]');
      function tick() {
        var remaining = expiresAt - Date.now();
        if (remaining <= 0) {
          countdown.classList.add('expired');
          countdown.textContent = 'รหัสนี้หมดอายุแล้ว — กด “สร้างรหัสใหม่”';
          if (timer) { clearInterval(timer); timer = null; }
          pending = false;
          return;
        }
        countdown.classList.remove('expired');
        countdown.textContent = '⏱ รหัสนี้จะหมดอายุใน ' + formatRemaining(remaining) + ' นาที (สร้างในเครื่อง ไม่ส่งออก)';
      }
      tick();
      timer = setInterval(tick, 1000);

      dialog.querySelector('[data-copy-code]').addEventListener('click', function () { app.copy(result.code); });
      dialog.querySelector('[data-copy-link]').addEventListener('click', function () { app.copy(url); });
      dialog.querySelector('[data-pair-close]').addEventListener('click', function () { close(pending); });
      dialog.querySelector('[data-pair-cancel]').addEventListener('click', function () { close(pending); });
      dialog.querySelector('[data-regenerate]').addEventListener('click', function () {
        if (timer) { clearInterval(timer); timer = null; }
        pending = false;
        create();
      });
      var firstButton = dialog.querySelector('[data-copy-code]');
      if (firstButton) firstButton.focus();
    }

    function errorView(error) {
      var message = error && error.message ? error.message : 'สร้างรหัสจับคู่ไม่สำเร็จ';
      if (error && error.status === 403) {
        message = 'เพื่อความปลอดภัย การสร้างรหัสจับคู่มือถือทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น';
      }
      dialog.innerHTML = header() +
        '<div class="alert danger">' + esc(message) + '</div>' +
        '<div class="modal-actions"><button type="button" class="ghost" data-pair-close2>ปิด</button></div>';
      dialog.querySelector('[data-pair-close2]').addEventListener('click', function () { close(false); });
      dialog.querySelector('[data-pair-close]').addEventListener('click', function () { close(false); });
    }

    function create() {
      loadingView();
      app.api('/api/pairing/create', { method: 'POST' }).then(function (result) {
        if (closed) {
          app.api('/api/pairing/pending', { method: 'DELETE' }).catch(function () {});
          return;
        }
        successView(result || {});
      }).catch(function (error) {
        if (closed) return;
        errorView(error);
      });
    }

    create();
  }

  global.OrcaPairingModal = { open: open };
})(typeof window !== 'undefined' ? window : globalThis);
