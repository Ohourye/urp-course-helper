// ==UserScript==
// @name         URP 选课 Lite
// @namespace    urp-grabber-lite
// @version      1.0.0
// @description  正方教务系统选课 — 最简版，F12 控制台粘贴即可运行
// @author       gaojunran (original)
// @match        *://*/*
// @run-at       document-end
// ==/UserScript==

/* ============================================================
   URP 选课 Lite — 原始极简版
   基于 gaojunran 的原始抢课脚本

   用法：
   1. 打开教务系统选课页面
   2. F12 打开控制台
   3. 粘贴全部代码 → 回车
   4. 将自动每 500ms 扫描一次课程列表
   5. 命中后自动勾选并提交

   改课名：修改第2行 desired 数组
   ============================================================ */

(() => {
  const desired = ["课程名A", "课程名B"];

  const getIframeDoc = () => {
    const iframe = document.querySelector("#ifra");
    return iframe?.contentWindow?.document || null;
  };

  const interval = setInterval(() => {
    const doc = getIframeDoc();
    if (!doc) return;

    // 刷新按钮
    const queryBtn = doc.querySelector("#queryButton");
    queryBtn?.click();

    const rows = doc.querySelectorAll('#xirxkxkbody tr');
    if (!rows.length) return;

    for (const row of rows) {
      const courseNameCell = row.cells?.[2];
      if (!courseNameCell) continue;

      const courseName = courseNameCell.textContent.trim();
      if (!desired.some(key => courseName.includes(key))) continue;

      // 命中目标课程 ✔
      const checkbox = row.querySelector('input[type="checkbox"]');
      if (!checkbox) continue;

      checkbox.click();
      clearInterval(interval);

      // 模拟 Ctrl+Click
      const submitBtn = document.querySelector("#submitButton");
      if (submitBtn) {
        submitBtn.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            view: window,
            ctrlKey: true,
          })
        );
      }
      return; // 找到后退出本轮
    }
  }, 500);
})();
