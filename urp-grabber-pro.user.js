// ==UserScript==
// @name         URP 选课助手 Pro
// @namespace    urp-grabber-pro
// @version      2.0.0
// @description  正方教务系统选课助手 — 可视化面板、冲突检测、声音提醒、多课并发
// @author       gaojunran (original) / Hermes Agent (Pro)
// @match        *://*/*
// @grant        GM_notification
// @grant        GM_addStyle
// @run-at       document-end
// ==/UserScript==

/* ============================================================
   URP 选课助手 Pro v2.0.0
   基于 gaojunran 原版重构

   功能：
   - 可视化浮动配置面板（拖拽移动）
   - 多课程同时抢（可设上限）
   - 抢到后桌面通知 + 声音提醒
   - 上课时间冲突自动检测
   - 错误自愈（iframe 丢失/页面异常自动重试）
   - 实时日志面板
   - 速度可调节
   - 可选油猴脚本安装 或 控制台粘贴运行
   ============================================================ */

(function () {
  'use strict';

  // ============ 状态管理 ============
  const STATE = {
    running: false,
    intervalId: null,
    queryCount: 0,
    hitCount: 0,
    grabbed: [],        // 已抢到的课程名
    lastQueryTime: null,
    errors: 0,
    maxErrors: 10,      // 连续错误超过此次数自动停
    timeColumnIndex: -1 // 自动检测
  };

  // ============ 默认配置 ============
  const CONFIG = {
    desired: ['课程名A', '课程名B'],
    interval: 500,          // 查询间隔(ms)
    maxGrab: 5,             // 最多选几门
    enableSound: true,      // 声音提醒
    enableNotify: true,     // 桌面通知
    enableConflict: true,   // 冲突检测
    timePattern: /时间|星期|上课|周次/i  // 时间列识别正则
  };

  // ============ 工具函数 ============
  function getIframeDoc() {
    try {
      const iframe = document.querySelector('#ifra');
      return iframe?.contentWindow?.document || null;
    } catch (e) {
      return null;
    }
  }

  function log(msg, type = 'info') {
    const logEl = document.getElementById('ugb-log');
    if (!logEl) return;
    const time = new Date().toLocaleTimeString();
    const colors = { info: '#4fc3f7', success: '#66bb6a', warn: '#ffa726', error: '#ef5350' };
    const div = document.createElement('div');
    div.style.cssText = `color:${colors[type] || '#ccc'};font-size:11px;margin:1px 0;font-family:monospace`;
    div.textContent = `[${time}] ${msg}`;
    logEl.appendChild(div);
    logEl.scrollTop = logEl.scrollHeight;
  }

  // 桌面通知
  function notify(title, body) {
    if (!CONFIG.enableNotify) return;
    // 油猴 GM_notification
    if (typeof GM_notification !== 'undefined') {
      try {
        GM_notification({ title, text: body, timeout: 5000 });
        return;
      } catch (e) { /* fallthrough */ }
    }
    // 浏览器 Notification API
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body, icon: '📚' });
    } else if ('Notification' in window && Notification.permission !== 'denied') {
      Notification.requestPermission().then(p => {
        if (p === 'granted') new Notification(title, { body, icon: '📚' });
      });
    }
  }

  // 声音提醒
  function playSound() {
    if (!CONFIG.enableSound) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      osc.type = 'sine';
      gain.gain.value = 0.3;
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
      setTimeout(() => {
        const osc2 = ctx.createOscillator();
        osc2.connect(gain);
        osc2.frequency.value = 1100;
        osc2.type = 'sine';
        osc2.start();
        osc2.stop(ctx.currentTime + 0.2);
      }, 180);
    } catch (e) { /* 静默 */ }
  }

  // 自动检测时间列
  function detectTimeColumn(doc) {
    const headerRow = doc.querySelector('#xirxkxkbody tr');
    if (!headerRow) return -1;
    const cells = headerRow.querySelectorAll('th, td');
    for (let i = 0; i < cells.length; i++) {
      if (CONFIG.timePattern.test(cells[i].textContent)) {
        return i;
      }
    }
    return 5; // 默认假设第5列(0-based)是上课时间
  }

  // 解析上课时间，提取星期+节次
  function parseTime(timeStr) {
    // 匹配格式：周一 3-4节 / 周二 5-6节 / 星期三[1-2节] 等
    const weekMap = { '一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'日':7 };
    const m1 = timeStr.match(/周([一二三四五六日])/);
    const m2 = timeStr.match(/星期([一二三四五六日])/);
    const weekChar = (m1 || m2)?.[1];
    const week = weekMap[weekChar] || -1;

    const sections = timeStr.match(/(\d+)\s*[-–—]\s*(\d+)\s*节/);
    if (!sections) return { week, start: -1, end: -1 };
    return {
      week,
      start: parseInt(sections[1]),
      end: parseInt(sections[2])
    };
  }

  // 冲突检测
  function hasConflict(existingTimes, newTime) {
    if (!CONFIG.enableConflict) return false;
    for (const t of existingTimes) {
      if (t.week === newTime.week && t.start < newTime.end && newTime.start < t.end) {
        return true;
      }
    }
    return false;
  }

  // ============ 核心选课逻辑 ============
  function grabLoop() {
    try {
      const doc = getIframeDoc();
      if (!doc) {
        log('⚠️ 未找到 iframe，等待页面加载...', 'warn');
        STATE.errors++;
        if (STATE.errors >= STATE.maxErrors) stopGrab('连续错误过多，已自动停止');
        return;
      }

      // 自动检测时间列（首次）
      if (STATE.timeColumnIndex < 0) {
        STATE.timeColumnIndex = detectTimeColumn(doc);
        log(`🔍 检测到时间列: 第${STATE.timeColumnIndex + 1}列`, 'info');
      }

      // 点击查询
      const queryBtn = doc.querySelector('#queryButton');
      if (queryBtn) {
        queryBtn.click();
        STATE.queryCount++;
        STATE.lastQueryTime = new Date();
        STATE.errors = 0;
      } else {
        log('⚠️ 未找到查询按钮', 'warn');
        return;
      }

      // 扫描课程列表
      const rows = doc.querySelectorAll('#xirxkxkbody tr');
      if (!rows.length) return;

      const grabbedTimes = [];
      // 先收集已选课程的上课时间（用于冲突检测）
      for (const g of STATE.grabbed) {
        const gTime = g.time || '';
        const parsed = parseTime(gTime);
        if (parsed.week > 0) grabbedTimes.push(parsed);
      }

      let newHits = 0;

      for (const row of rows) {
        const courseNameCell = row.cells?.[2]; // 课程名在第2列
        if (!courseNameCell) continue;

        const courseName = courseNameCell.textContent.trim();
        const matched = CONFIG.desired.find(key => courseName.includes(key));
        if (!matched) continue;

        // 检查是否已选过
        if (STATE.grabbed.some(g => g.name === courseName)) {
          continue;
        }

        // 检查是否达到上限
        if (STATE.grabbed.length + newHits >= CONFIG.maxGrab) {
          log(`⚠️ 已达到最大选课数量 (${CONFIG.maxGrab})`, 'warn');
          stopGrab('已达选课上限');
          return;
        }

        // 冲突检测
        if (STATE.timeColumnIndex >= 0) {
          const timeCell = row.cells?.[STATE.timeColumnIndex];
          const timeStr = timeCell?.textContent?.trim() || '';
          const newTime = parseTime(timeStr);
          if (newTime.week > 0 && hasConflict(grabbedTimes, newTime)) {
            log(`⏱️ 冲突跳过: ${courseName} (${timeStr})`, 'warn');
            continue;
          }
          // 把当前新命中的时间也加入冲突检查
          if (newTime.week > 0) grabbedTimes.push(newTime);
        }

        // 命中！勾选
        const checkbox = row.querySelector('input[type="checkbox"]');
        if (!checkbox) continue;

        checkbox.click();
        newHits++;

        log(`🎯 命中: ${courseName}`, 'success');
        STATE.grabbed.push({
          name: courseName,
          time: row.cells?.[STATE.timeColumnIndex]?.textContent?.trim() || '',
        });
      }

      // 有新命中，提交
      if (newHits > 0) {
        STATE.hitCount += newHits;

        const submitBtn = document.querySelector('#submitButton');
        if (submitBtn) {
          submitBtn.dispatchEvent(
            new MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              view: window,
              ctrlKey: true,
            })
          );
          log(`✅ 已提交 ${newHits} 门课程`, 'success');

          // 通知
          const courseNames = STATE.grabbed.slice(-newHits).map(g => g.name).join('、');
          notify('🎉 选课成功！', courseNames);
          playSound();
        }

        // 更新面板
        updateStats();
      }

    } catch (e) {
      STATE.errors++;
      log(`❌ 错误: ${e.message}`, 'error');
      if (STATE.errors >= STATE.maxErrors) stopGrab('连续错误过多，已自动停止');
    }
  }

  function startGrab() {
    if (STATE.running) return;

    // 请求通知权限
    if (CONFIG.enableNotify && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }

    STATE.running = true;
    STATE.errors = 0;
    STATE.queryCount = 0;
    STATE.hitCount = 0;
    STATE.grabbed = [];
    STATE.timeColumnIndex = -1;
    document.getElementById('ugb-status').textContent = '🟢 运行中';
    log('🚀 开始选课', 'info');
    updateStats();

    STATE.intervalId = setInterval(grabLoop, CONFIG.interval);
  }

  function stopGrab(reason) {
    if (!STATE.running) return;
    STATE.running = false;
    if (STATE.intervalId) clearInterval(STATE.intervalId);
    document.getElementById('ugb-status').textContent = '🔴 已停止';
    if (reason) log(`⏹️ ${reason}`, 'warn');
    updateStats();
  }

  function updateStats() {
    document.getElementById('ugb-queries').textContent = STATE.queryCount;
    document.getElementById('ugb-hits').textContent = STATE.hitCount;
    document.getElementById('ugb-grabbed').textContent = STATE.grabbed.length
      ? STATE.grabbed.map(g => g.name).join(', ')
      : '无';
  }

  // ============ UI 构建 ============
  function buildPanel() {
    // 移除旧面板
    const old = document.getElementById('ugb-panel');
    if (old) old.remove();

    const panel = document.createElement('div');
    panel.id = 'ugb-panel';
    panel.innerHTML = `
      <style>
        #ugb-panel {
          position: fixed;
          top: 20px;
          right: 20px;
          width: 360px;
          max-height: 90vh;
          background: #1e1e2e;
          border: 1px solid #45475a;
          border-radius: 12px;
          color: #cdd6f4;
          font-family: 'Microsoft YaHei', sans-serif;
          z-index: 999999;
          box-shadow: 0 8px 32px rgba(0,0,0,0.5);
          overflow: hidden;
          user-select: none;
        }
        #ugb-header {
          background: #313244;
          padding: 10px 14px;
          cursor: move;
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1px solid #45475a;
        }
        #ugb-header h3 {
          margin:0;
          font-size:14px;
          color: #f5c2e7;
        }
        #ugb-header button {
          background: none;
          border: none;
          color: #a6adc8;
          cursor: pointer;
          font-size: 16px;
          padding: 0 4px;
        }
        #ugb-header button:hover { color: #f38ba8; }
        #ugb-body {
          padding: 12px 14px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        #ugb-body label {
          font-size: 12px;
          color: #a6adc8;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        #ugb-body textarea {
          width: 100%;
          height: 60px;
          background: #313244;
          border: 1px solid #45475a;
          border-radius: 6px;
          color: #cdd6f4;
          padding: 6px 8px;
          font-size: 12px;
          resize: vertical;
          font-family: 'Microsoft YaHei', monospace;
        }
        #ugb-body input[type="number"], #ugb-body select {
          width: 80px;
          background: #313244;
          border: 1px solid #45475a;
          border-radius: 4px;
          color: #cdd6f4;
          padding: 2px 6px;
          font-size: 12px;
          text-align: center;
        }
        #ugb-body input[type="checkbox"] {
          accent-color: #cba6f7;
        }
        #ugb-btn-row {
          display: flex;
          gap: 8px;
        }
        #ugb-btn-row button {
          flex: 1;
          padding: 8px;
          border: none;
          border-radius: 6px;
          cursor: pointer;
          font-size: 13px;
          font-weight: bold;
          font-family: 'Microsoft YaHei', sans-serif;
        }
        #ugb-start {
          background: #a6e3a1;
          color: #1e1e2e;
        }
        #ugb-start:hover { background: #94e2d5; }
        #ugb-stop {
          background: #f38ba8;
          color: #1e1e2e;
        }
        #ugb-stop:hover { background: #eba0ac; }
        #ugb-stats {
          background: #313244;
          border-radius: 8px;
          padding: 10px;
          font-size: 12px;
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 6px;
        }
        #ugb-stats div span:first-child { color: #a6adc8; }
        #ugb-stats div span:last-child { color: #cdd6f4; font-weight: bold; }
        #ugb-log {
          background: #11111b;
          border-radius: 8px;
          padding: 8px;
          height: 120px;
          overflow-y: auto;
          font-size: 11px;
          font-family: monospace;
        }
        #ugb-log::-webkit-scrollbar { width: 4px; }
        #ugb-log::-webkit-scrollbar-thumb { background: #45475a; border-radius: 2px; }
      </style>

      <div id="ugb-header">
        <h3>📚 URP 选课助手 Pro</h3>
        <div>
          <button id="ugb-min" title="最小化">−</button>
          <button id="ugb-close" title="关闭">×</button>
        </div>
      </div>
      <div id="ugb-body">
        <label>🎯 要选的课（一行一个，支持模糊匹配）</label>
        <textarea id="ugb-desired" placeholder="课程名A&#10;课程名B&#10;Python程序设计">${CONFIG.desired.join('\n')}</textarea>

        <div style="display:flex;gap:12px;flex-wrap:wrap">
          <label>⚡ 间隔(ms) <input id="ugb-interval" type="number" value="${CONFIG.interval}" min="200" max="5000" step="100"></label>
          <label>📦 最多选 <input id="ugb-maxgrab" type="number" value="${CONFIG.maxGrab}" min="1" max="20"></label>
        </div>

        <div style="display:flex;gap:12px;flex-wrap:wrap">
          <label><input id="ugb-sound" type="checkbox" ${CONFIG.enableSound ? 'checked' : ''}> 🔊 声音</label>
          <label><input id="ugb-notify" type="checkbox" ${CONFIG.enableNotify ? 'checked' : ''}> 🔔 通知</label>
          <label><input id="ugb-conflict" type="checkbox" ${CONFIG.enableConflict ? 'checked' : ''}> ⏱️ 冲突检测</label>
        </div>

        <div id="ugb-btn-row">
          <button id="ugb-start">▶ 开始选课</button>
          <button id="ugb-stop">⏹ 停止</button>
        </div>

        <div id="ugb-stats">
          <div><span>状态：</span><span id="ugb-status">🔴 已停止</span></div>
          <div><span>查询次数：</span><span id="ugb-queries">0</span></div>
          <div><span>命中次数：</span><span id="ugb-hits">0</span></div>
          <div><span>已选到：</span><span id="ugb-grabbed">无</span></div>
        </div>

        <label style="font-size:12px;color:#a6adc8">📋 运行日志</label>
        <div id="ugb-log"></div>
      </div>
    `;

    document.body.appendChild(panel);

    // 事件绑定
    document.getElementById('ugb-start').onclick = () => {
      // 读取配置
      const raw = document.getElementById('ugb-desired').value.trim();
      CONFIG.desired = raw.split('\n').map(s => s.trim()).filter(s => s);
      CONFIG.interval = parseInt(document.getElementById('ugb-interval').value) || 500;
      CONFIG.maxGrab = parseInt(document.getElementById('ugb-maxgrab').value) || 5;
      CONFIG.enableSound = document.getElementById('ugb-sound').checked;
      CONFIG.enableNotify = document.getElementById('ugb-notify').checked;
      CONFIG.enableConflict = document.getElementById('ugb-conflict').checked;

      if (CONFIG.desired.length === 0) {
        log('❌ 请至少输入一门要选的课', 'error');
        return;
      }
      startGrab();
    };

    document.getElementById('ugb-stop').onclick = () => stopGrab('手动停止');

    // 最小化
    let minimized = false;
    document.getElementById('ugb-min').onclick = () => {
      minimized = !minimized;
      document.getElementById('ugb-body').style.display = minimized ? 'none' : 'flex';
      document.getElementById('ugb-min').textContent = minimized ? '□' : '−';
    };

    document.getElementById('ugb-close').onclick = () => {
      stopGrab('面板关闭');
      panel.remove();
    };

    // 拖拽
    let drag = false, ox, oy;
    document.getElementById('ugb-header').onmousedown = (e) => {
      drag = true; ox = e.clientX - panel.offsetLeft; oy = e.clientY - panel.offsetTop;
    };
    document.onmousemove = (e) => {
      if (!drag) return;
      panel.style.left = (e.clientX - ox) + 'px';
      panel.style.top = (e.clientY - oy) + 'px';
      panel.style.right = 'auto';
    };
    document.onmouseup = () => { drag = false; };
  }

  // ============ 启动 ============
  // 等待页面加载
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildPanel);
  } else {
    buildPanel();
  }

  log('✅ URP 选课助手 Pro 已就绪', 'success');
  log('💡 填写要选的课名 → 点「开始选课」', 'info');
  log('📌 面板可拖拽移动', 'info');

})();
