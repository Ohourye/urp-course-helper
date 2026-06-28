// ==UserScript==
// @name         URP 一键选课
// @namespace    urp-grabber-oneclick
// @version      1.0.0
// @description  正方教务系统一键选课 — 极简版，右下角按钮，点一下就行
// @author       Hermes Agent
// @match        *://*/*
// @grant        GM_notification
// @run-at       document-end
// ==/UserScript==

/* ============================================================
   URP 一键选课 v1.0.0

   适用：正方 URP 教务系统选课页面
   原理：iframe 内课程列表 → 关键词匹配 → 勾选 → 提交

   用法：
   1. 打开教务系统选课页面
   2. 右下角出现「📚 选课」按钮
   3. 点一下 → 开始
   4. 再点 → 停止
   5. 想改课名？改下面 CONFIG.courses 就行

   就这么简单。
   ============================================================ */

(function () {
  'use strict';

  // ★ 改这里 —— 你想选什么课？（支持模糊匹配）
  const CONFIG = {
    courses: ['课程名A', '课程名B'],
    interval: 500,       // 多久查一次（毫秒）
    sound: true,         // 选到后响一声
    notify: true,        // 选到后弹桌面通知
  };

  // ========== 状态 ==========
  let running = false;
  let timer = null;
  let errors = 0;

  // ========== 工具 ==========
  function getDoc() {
    try {
      const f = document.querySelector('#ifra');
      return f?.contentWindow?.document || null;
    } catch (e) { return null; }
  }

  function beep() {
    if (!CONFIG.sound) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const g = ctx.createGain();
      g.connect(ctx.destination);
      g.gain.value = 0.3;

      [880, 1100].forEach((hz, i) => {
        const o = ctx.createOscillator();
        o.connect(g);
        o.type = 'sine';
        o.frequency.value = hz;
        o.start(ctx.currentTime + i * 0.18);
        o.stop(ctx.currentTime + i * 0.18 + 0.15);
      });
    } catch (e) { /* ignore */ }
  }

  function notify(title, body) {
    if (!CONFIG.notify) return;
    if (typeof GM_notification !== 'undefined') {
      try { GM_notification({ title, text: body, timeout: 5000 }); return; } catch (e) {}
    }
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body });
    } else if ('Notification' in window && Notification.permission !== 'denied') {
      Notification.requestPermission().then(p => {
        if (p === 'granted') new Notification(title, { body });
      });
    }
  }

  // ========== 核心 ==========
  function tick() {
    try {
      const doc = getDoc();
      if (!doc) {
        errors++;
        if (errors > 10) stop();
        return;
      }

      // 点查询
      const qBtn = doc.querySelector('#queryButton');
      if (qBtn) { qBtn.click(); errors = 0; }

      const rows = doc.querySelectorAll('#xirxkxkbody tr');
      if (!rows.length) return;

      let hit = false;
      for (const row of rows) {
        const name = row.cells?.[2]?.textContent?.trim() || '';
        if (!CONFIG.courses.some(k => name.includes(k))) continue;

        const cb = row.querySelector('input[type="checkbox"]');
        if (!cb) continue;

        cb.click();
        hit = true;
      }

      if (hit) {
        const sBtn = document.querySelector('#submitButton');
        if (sBtn) {
          sBtn.dispatchEvent(new MouseEvent('click', {
            bubbles: true, cancelable: true, view: window, ctrlKey: true
          }));
        }
        beep();
        notify('🎉 选到了！', '快去确认选课结果');
        stop();
      }
    } catch (e) {
      errors++;
      if (errors > 10) stop();
    }
  }

  function start() {
    if (running) return;
    if (CONFIG.notify && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
    running = true;
    errors = 0;
    updateBtn();
    tick(); // 先跑一次，别等
    timer = setInterval(tick, CONFIG.interval);
  }

  function stop() {
    running = false;
    if (timer) clearInterval(timer);
    timer = null;
    updateBtn();
  }

  // ========== 按钮 ==========
  let btn;
  function updateBtn() {
    if (running) {
      btn.textContent = '🟢 选课中';
      btn.style.background = '#66bb6a';
      btn.style.animation = 'ugb-pulse 1s infinite';
    } else {
      btn.textContent = '📚 选课';
      btn.style.background = '#7c3aed';
      btn.style.animation = 'none';
    }
  }

  function buildBtn() {
    btn = document.createElement('button');
    btn.id = 'ugb-btn';
    btn.textContent = '📚 选课';
    btn.onclick = () => { running ? stop() : start(); };

    // 注入样式
    const style = document.createElement('style');
    style.textContent = `
      @keyframes ugb-pulse {
        0%,100% { box-shadow: 0 4px 16px rgba(102,187,106,0.3); }
        50%      { box-shadow: 0 4px 32px rgba(102,187,106,0.6); }
      }
      #ugb-btn {
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 999999;
        width: 64px;
        height: 64px;
        border-radius: 50%;
        border: none;
        background: #7c3aed;
        color: #fff;
        font-size: 16px;
        font-weight: bold;
        cursor: pointer;
        box-shadow: 0 4px 16px rgba(124,58,237,0.4);
        transition: transform 0.15s, background 0.3s;
        font-family: 'Microsoft YaHei', sans-serif;
        line-height: 1;
        padding: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      #ugb-btn:hover {
        transform: scale(1.1);
      }
      #ugb-btn:active {
        transform: scale(0.95);
      }
    `;
    document.head.appendChild(style);
    document.body.appendChild(btn);
  }

  // ========== 启动 ==========
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildBtn);
  } else {
    buildBtn();
  }
})();
