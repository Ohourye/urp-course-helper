#!/usr/bin/env python3
"""
高校教务系统 RPA 助手 - 桌面版
基于 PySide6 + QWebEngineView
内嵌 Chromium 浏览器，自动化操作正方教务系统 DOM

适用场景：正方 URP 教务系统选课页面
架构：iframe 内课程列表 → 关键词匹配 → 自动勾选 → 模拟 Ctrl+Click 提交
"""

import sys
import json
import os
import time
import random
from datetime import datetime, timedelta
from pathlib import Path

from PySide6.QtWidgets import (
    QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
    QLabel, QLineEdit, QTextEdit, QPushButton, QCheckBox,
    QTableWidget, QTableWidgetItem, QHeaderView, QSplitter,
    QGroupBox, QStatusBar, QMessageBox, QSpinBox, QFileDialog,
    QFrame
)
from PySide6.QtCore import Qt, QTimer, QUrl
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWebEngineCore import QWebEngineProfile, QWebEnginePage


# ─── 配置目录 ───
APP_DIR = Path(__file__).parent
CONFIG_FILE = APP_DIR / "config.json"

DEFAULT_CONFIG = {
    "name": "",
    "major_code": "",
    "semester": "",
    "cookie": "",
    "scheduled_time": "",
    "delay": 1.0,
    "ignore_quota": True,
    "courses": [],
}

# ★ 改成你学校的教务系统地址
PORTAL_URL = "http://your-school.edu.cn/"
COURSE_SELECT_PATH = "/student/courseSelect/courseSelect/index"

# ─── 抢课 JS 核心逻辑 ───
GRAB_JS_TEMPLATE = """
(function() {
    const COURSES = {courses_json};
    const IGNORE_QUOTA = {ignore_quota};

    // 获取 iframe document
    function getDoc() {{
        try {{
            const f = document.querySelector('#ifra');
            return f ? (f.contentWindow || f.contentDocument?.defaultView)?.document : null;
        }} catch(e) {{ return null; }}
    }}

    const doc = getDoc();
    if (!doc) return JSON.stringify({{ok: false, msg: '未找到选课 iframe，请确认在选课页面'}});

    // 点击查询按钮
    const qBtn = doc.querySelector('#queryButton');
    if (qBtn) qBtn.click();

    // 扫描课程列表
    const rows = doc.querySelectorAll('#xirxkxkbody tr');
    if (!rows.length) return JSON.stringify({{ok: false, msg: '课程列表为空，已点查询'}});

    let hits = [];
    for (const row of rows) {{
        const nameCell = row.cells && row.cells[2];
        if (!nameCell) continue;
        const name = nameCell.textContent.trim();

        const matched = COURSES.find(k => name.includes(k));
        if (!matched) continue;

        const cb = row.querySelector('input[type="checkbox"]');
        if (!cb) continue;

        // 检查余量（如果没勾选"无视余量"）
        if (!IGNORE_QUOTA) {{
            const quotaCell = row.cells[7]; // 余量通常在第7列
            if (quotaCell) {{
                const quotaText = quotaCell.textContent.trim();
                const quotaNum = parseInt(quotaText);
                if (!isNaN(quotaNum) && quotaNum <= 0) continue;
            }}
        }}

        // 如果已选中，跳过
        if (cb.checked) continue;

        cb.click();
        hits.push(name);
    }}

    // 提交
    if (hits.length > 0) {{
        const submitBtn = document.querySelector('#submitButton');
        if (submitBtn) {{
            submitBtn.dispatchEvent(new MouseEvent('click', {{
                bubbles: true, cancelable: true, view: window, ctrlKey: true
            }}));
            return JSON.stringify({{ok: true, msg: '已提交', hits: hits}});
        }}
        return JSON.stringify({{ok: false, msg: '已勾选但未找到提交按钮', hits: hits}});
    }}

    return JSON.stringify({{ok: false, msg: '本轮未命中目标课程'}});
})();
"""


class GrabberApp(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("URP 教务助手")
        self.resize(1200, 750)
        self.setMinimumSize(900, 600)

        # 状态
        self.running = False
        self.timer = None
        self.schedule_timer = None
        self.success_count = 0
        self.grabbed_courses = []
        self.config = DEFAULT_CONFIG.copy()

        # QWebEngine 持久化 profile
        profile_path = str(APP_DIR / "browser_data")
        self.web_profile = QWebEngineProfile("urp_assistant", self)
        self.web_profile.setHttpCacheType(QWebEngineProfile.HttpCacheType.DiskHttpCache)
        self.web_profile.setPersistentStoragePath(profile_path)
        self.web_profile.setPersistentCookiesPolicy(
            QWebEngineProfile.PersistentCookiesPolicy.ForcePersistentCookies
        )

        self._build_ui()
        self._load_config()

    # ═══════════════════════════════════════════
    #  UI 构建
    # ═══════════════════════════════════════════
    def _build_ui(self):
        central = QWidget()
        self.setCentralWidget(central)
        root = QHBoxLayout(central)
        root.setContentsMargins(0, 0, 0, 0)

        splitter = QSplitter(Qt.Orientation.Horizontal)
        splitter.addWidget(self._build_left_panel())
        splitter.addWidget(self._build_right_panel())
        splitter.setStretchFactor(0, 0)
        splitter.setStretchFactor(1, 1)
        splitter.setSizes([340, 860])
        root.addWidget(splitter)

        # 状态栏
        self.status_bar = QStatusBar()
        self.setStatusBar(self.status_bar)
        self.status_label = QLabel("当前状态: 等待启动")
        self.status_bar.addWidget(self.status_label)
        self.status_bar.addPermanentWidget(QLabel(f"剩余课程: {len(self.config.get('courses', []))}"))
        self.courses_remaining_label = self.status_bar.findChildren(QLabel)[-1]
        self.status_bar.addPermanentWidget(QLabel(f"成功次数: 0"))
        self.success_label = self.status_bar.findChildren(QLabel)[-1]

    def _build_left_panel(self):
        panel = QWidget()
        panel.setMaximumWidth(380)
        layout = QVBoxLayout(panel)
        layout.setContentsMargins(8, 8, 8, 8)
        layout.setSpacing(6)

        # ── 配置文件 ──
        cfg_group = QGroupBox("配置文件")
        cfg_layout = QVBoxLayout(cfg_group)
        cfg_layout.setSpacing(4)

        json_row = QHBoxLayout()
        json_row.addWidget(QLabel("JSON文件:"))
        self.json_path_edit = QLineEdit("config.json")
        self.json_path_edit.setReadOnly(True)
        json_row.addWidget(self.json_path_edit)
        btn_browse = QPushButton("浏览")
        btn_browse.setFixedWidth(45)
        btn_browse.clicked.connect(self._browse_json)
        json_row.addWidget(btn_browse)
        cfg_layout.addLayout(json_row)

        layout.addWidget(cfg_group)

        # ── 选课参数 ──
        param_group = QGroupBox("选课参数")
        param_layout = QVBoxLayout(param_group)
        param_layout.setSpacing(4)

        for label_text, attr_name in [
            ("姓名:", "name"),
            ("主修代码:", "major_code"),
            ("学期号:", "semester"),
        ]:
            row = QHBoxLayout()
            row.addWidget(QLabel(label_text))
            edit = QLineEdit()
            edit.setPlaceholderText("选课时自动填充")
            setattr(self, f"edit_{attr_name}", edit)
            row.addWidget(edit)
            param_layout.addLayout(row)

        # Cookie
        param_layout.addWidget(QLabel("Cookie:"))
        self.edit_cookie = QTextEdit()
        self.edit_cookie.setMaximumHeight(70)
        self.edit_cookie.setPlaceholderText("粘贴 Cookie 或点下方按钮自动获取")
        param_layout.addWidget(self.edit_cookie)

        btn_cookie = QPushButton("自动获取 Cookie")
        btn_cookie.clicked.connect(self._auto_get_cookie)
        param_layout.addWidget(btn_cookie)

        # 预定时间
        time_row = QHBoxLayout()
        time_row.addWidget(QLabel("预定时间:"))
        self.edit_schedule = QLineEdit()
        self.edit_schedule.setPlaceholderText("YYYY-MM-DD HH:MM:SS")
        time_row.addWidget(self.edit_schedule)
        param_layout.addLayout(time_row)
        hint = QLabel("  格式: YYYY-MM-DD HH:MM:SS（留空立即执行）")
        hint.setStyleSheet("color: gray; font-size: 11px;")
        param_layout.addWidget(hint)

        # 请求延迟
        delay_row = QHBoxLayout()
        delay_row.addWidget(QLabel("请求延迟(秒):"))
        self.spin_delay = QSpinBox()
        self.spin_delay.setRange(1, 30)
        self.spin_delay.setValue(1)
        delay_row.addWidget(self.spin_delay)
        delay_row.addStretch()
        param_layout.addLayout(delay_row)

        # 无视余量
        self.chk_ignore_quota = QCheckBox("首次提交无视余量")
        self.chk_ignore_quota.setChecked(True)
        param_layout.addWidget(self.chk_ignore_quota)

        layout.addWidget(param_group)

        # ── 课程列表 ──
        course_group = QGroupBox("课程列表管理")
        course_layout = QVBoxLayout(course_group)
        course_layout.setSpacing(4)

        self.course_table = QTableWidget(0, 2)
        self.course_table.setHorizontalHeaderLabels(["课程ID", "课程名"])
        self.course_table.horizontalHeader().setStretchLastSection(True)
        self.course_table.setMaximumHeight(160)
        course_layout.addWidget(self.course_table)

        btn_row = QHBoxLayout()
        for text, slot in [
            ("添加", self._add_course),
            ("修改", self._modify_course),
            ("删除", self._delete_course),
            ("刷新", self._refresh_courses),
        ]:
            btn = QPushButton(text)
            btn.clicked.connect(slot)
            btn.setFixedHeight(26)
            btn_row.addWidget(btn)
        course_layout.addLayout(btn_row)

        layout.addWidget(course_group)

        # ── 控制按钮 ──
        ctrl_group = QGroupBox("控制")
        ctrl_layout = QHBoxLayout(ctrl_group)
        ctrl_layout.setSpacing(6)

        self.btn_start = QPushButton("▶ 启动选课")
        self.btn_start.setStyleSheet(
            "QPushButton { background: #4CAF50; color: white; font-weight: bold; "
            "padding: 8px; border-radius: 4px; }"
            "QPushButton:hover { background: #45a049; }"
        )
        self.btn_start.clicked.connect(self._start_grab)
        ctrl_layout.addWidget(self.btn_start)

        self.btn_stop = QPushButton("⏹ 停止选课")
        self.btn_stop.setEnabled(False)
        self.btn_stop.setStyleSheet(
            "QPushButton { background: #f44336; color: white; font-weight: bold; "
            "padding: 8px; border-radius: 4px; }"
            "QPushButton:hover { background: #da190b; }"
            "QPushButton:disabled { background: #ccc; }"
        )
        self.btn_stop.clicked.connect(self._stop_grab)
        ctrl_layout.addWidget(self.btn_stop)

        layout.addWidget(ctrl_group)

        # 保存/加载
        io_row = QHBoxLayout()
        btn_save = QPushButton("保存配置")
        btn_save.clicked.connect(self._save_config)
        io_row.addWidget(btn_save)
        btn_load = QPushButton("加载配置")
        btn_load.clicked.connect(self._load_config)
        io_row.addWidget(btn_load)
        layout.addLayout(io_row)

        layout.addStretch()
        return panel

    def _build_right_panel(self):
        panel = QWidget()
        layout = QVBoxLayout(panel)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)

        # 分割上下两部分
        right_splitter = QSplitter(Qt.Orientation.Vertical)

        # 上部：WebView
        self.web_view = QWebEngineView()
        self.web_view.setPage(QWebEnginePage(self.web_profile, self.web_view))
        self.web_view.setUrl(QUrl(PORTAL_URL))
        right_splitter.addWidget(self.web_view)

        # 下部：日志
        log_widget = QWidget()
        log_layout = QVBoxLayout(log_widget)
        log_layout.setContentsMargins(4, 4, 4, 4)
        log_layout.setSpacing(2)
        log_layout.addWidget(QLabel("运行日志"))

        self.log_text = QTextEdit()
        self.log_text.setReadOnly(True)
        self.log_text.setMaximumHeight(200)
        self.log_text.setStyleSheet(
            "QTextEdit { background: #1e1e1e; color: #ccc; font-family: Consolas, monospace; font-size: 12px; }"
        )
        log_layout.addWidget(self.log_text)

        btn_save_log = QPushButton("保存日志")
        btn_save_log.setFixedWidth(70)
        btn_save_log.clicked.connect(self._save_log)
        log_layout.addWidget(btn_save_log, alignment=Qt.AlignmentFlag.AlignRight)

        right_splitter.addWidget(log_widget)
        right_splitter.setStretchFactor(0, 2)
        right_splitter.setStretchFactor(1, 1)
        right_splitter.setSizes([450, 250])

        layout.addWidget(right_splitter)
        return panel

    # ═══════════════════════════════════════════
    #  日志
    # ═══════════════════════════════════════════
    def _log(self, msg):
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        line = f"[{ts}] {msg}"
        self.log_text.append(line)
        # 自动滚动
        scrollbar = self.log_text.verticalScrollBar()
        scrollbar.setValue(scrollbar.maximum())

    # ═══════════════════════════════════════════
    #  配置读写
    # ═══════════════════════════════════════════
    def _save_config(self):
        try:
            self.config["name"] = self.edit_name.text().strip()
            self.config["major_code"] = self.edit_major_code.text().strip()
            self.config["semester"] = self.edit_semester.text().strip()
            self.config["cookie"] = self.edit_cookie.toPlainText().strip()
            self.config["scheduled_time"] = self.edit_schedule.text().strip()
            self.config["delay"] = self.spin_delay.value()
            self.config["ignore_quota"] = self.chk_ignore_quota.isChecked()

            courses = []
            for row in range(self.course_table.rowCount()):
                cid = self.course_table.item(row, 0)
                cname = self.course_table.item(row, 1)
                if cid and cname:
                    courses.append({"id": cid.text().strip(), "name": cname.text().strip()})
            self.config["courses"] = courses

            CONFIG_FILE.write_text(json.dumps(self.config, ensure_ascii=False, indent=2), encoding="utf-8")
            self._log("配置保存成功")
            self._update_status()
        except Exception as e:
            self._log(f"保存配置失败: {e}")

    def _load_config(self):
        try:
            if CONFIG_FILE.exists():
                self.config = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            else:
                self.config = DEFAULT_CONFIG.copy()

            self.edit_name.setText(self.config.get("name", ""))
            self.edit_major_code.setText(self.config.get("major_code", ""))
            self.edit_semester.setText(self.config.get("semester", ""))
            self.edit_cookie.setPlainText(self.config.get("cookie", ""))
            self.edit_schedule.setText(self.config.get("scheduled_time", ""))
            self.spin_delay.setValue(self.config.get("delay", 1))
            self.chk_ignore_quota.setChecked(self.config.get("ignore_quota", True))

            self.course_table.setRowCount(0)
            for c in self.config.get("courses", []):
                row = self.course_table.rowCount()
                self.course_table.insertRow(row)
                self.course_table.setItem(row, 0, QTableWidgetItem(c.get("id", "")))
                self.course_table.setItem(row, 1, QTableWidgetItem(c.get("name", "")))

            self._log("配置加载成功")
            self._log(f"已加载 {len(self.config.get('courses', []))} 门课程")
            self._update_status()
        except Exception as e:
            self._log(f"加载配置失败: {e}")

    def _browse_json(self):
        path, _ = QFileDialog.getOpenFileName(self, "选择配置文件", str(APP_DIR), "JSON (*.json)")
        if path:
            self.json_path_edit.setText(path)

    # ═══════════════════════════════════════════
    #  课程管理
    # ═══════════════════════════════════════════
    def _add_course(self):
        row = self.course_table.rowCount()
        self.course_table.insertRow(row)
        self.course_table.setItem(row, 0, QTableWidgetItem(""))
        self.course_table.setItem(row, 1, QTableWidgetItem(""))
        self.course_table.editItem(self.course_table.item(row, 1))

    def _modify_course(self):
        current = self.course_table.currentRow()
        if current >= 0:
            self.course_table.editItem(self.course_table.item(current, 1))

    def _delete_course(self):
        current = self.course_table.currentRow()
        if current >= 0:
            self.course_table.removeRow(current)

    def _refresh_courses(self):
        # 从 WebView 获取当前 iframe 里显示的课程列表
        js = """
        (function() {
            try {
                const f = document.querySelector('#ifra');
                const doc = f ? (f.contentWindow || f.contentDocument.defaultView).document : null;
                if (!doc) return JSON.stringify([]);
                const rows = doc.querySelectorAll('#xirxkxkbody tr');
                const courses = [];
                for (const r of rows) {
                    const cid = r.cells && r.cells[1] ? r.cells[1].textContent.trim() : '';
                    const cname = r.cells && r.cells[2] ? r.cells[2].textContent.trim() : '';
                    if (cname) courses.push({id: cid, name: cname});
                }
                return JSON.stringify(courses);
            } catch(e) { return JSON.stringify([]); }
        })();
        """
        self.web_view.page().runJavaScript(js, self._on_refresh_result)

    def _on_refresh_result(self, result):
        try:
            courses = json.loads(result) if result else []
            self.course_table.setRowCount(0)
            for c in courses:
                row = self.course_table.rowCount()
                self.course_table.insertRow(row)
                self.course_table.setItem(row, 0, QTableWidgetItem(c.get("id", "")))
                self.course_table.setItem(row, 1, QTableWidgetItem(c.get("name", "")))
            self._log(f"从页面刷新了 {len(courses)} 门课程")
            self._update_status()
        except Exception as e:
            self._log(f"刷新课程失败: {e}")

    # ═══════════════════════════════════════════
    #  Cookie 自动获取
    # ═══════════════════════════════════════════
    def _auto_get_cookie(self):
        js = "document.cookie;"
        self.web_view.page().runJavaScript(js, self._on_cookie_result)

    def _on_cookie_result(self, result):
        if result:
            self.edit_cookie.setPlainText(result)
            self._log("Cookie 获取成功")
        else:
            self._log("Cookie 获取失败：可能未登录或页面限制")

    # ═══════════════════════════════════════════
    #  选课核心
    # ═══════════════════════════════════════════
    def _start_grab(self):
        # 先收集课程
        courses = []
        for row in range(self.course_table.rowCount()):
            name_item = self.course_table.item(row, 1)
            if name_item:
                name = name_item.text().strip()
                if name:
                    courses.append(name)

        if not courses:
            QMessageBox.warning(self, "提示", "请先添加要选的课程！")
            return

        # 检查预定时间
        scheduled = self.edit_schedule.text().strip()
        if scheduled:
            try:
                target = datetime.strptime(scheduled, "%Y-%m-%d %H:%M:%S")
                now = datetime.now()
                if target > now:
                    wait_seconds = (target - now).total_seconds()
                    self._log(f"预定时间 {scheduled}，将在 {wait_seconds:.0f} 秒后启动")
                    self.status_label.setText(f"当前状态: 等待定时启动 ({scheduled})")

                    if self.schedule_timer:
                        self.schedule_timer.stop()
                    self.schedule_timer = QTimer(self)
                    self.schedule_timer.setSingleShot(True)
                    self.schedule_timer.timeout.connect(lambda: self._do_start_grab(courses))
                    self.schedule_timer.start(int(wait_seconds * 1000))

                    self.btn_start.setEnabled(False)
                    self.btn_stop.setEnabled(True)
                    return
                else:
                    self._log(f"预定时间 {scheduled} 已过，立即执行")
            except ValueError:
                QMessageBox.warning(self, "格式错误", "时间格式不对，应为 YYYY-MM-DD HH:MM:SS")
                return

        self._do_start_grab(courses)

    def _do_start_grab(self, courses):
        self.running = True
        self.success_count = 0
        self.grabbed_courses = []
        self.courses = courses
        self._fail_streak = 0         # 连续失败计数
        self._current_delay = self.spin_delay.value()  # 基础延迟(秒)

        self._log(f"🚀 开始选课，目标: {', '.join(courses)}，基础间隔: {self._current_delay}s（实际 {self._current_delay*0.7:.1f}~{self._current_delay*1.5:.1f}s 随机）")

        self.btn_start.setEnabled(False)
        self.btn_stop.setEnabled(True)
        self.status_label.setText("当前状态: 🟢 运行中")

        # 保存配置
        self._save_config()

        # 启动定时器 — 用单次触发 + 递归重设实现随机间隔
        self._schedule_next_tick()

        # 立刻跑一次
        self._grab_tick()

    def _schedule_next_tick(self):
        """设置下一次 tick，带随机抖动"""
        if not self.running:
            return
        base = self._current_delay
        jitter = random.uniform(base * 0.7, base * 1.5)
        delay_ms = int(jitter * 1000)
        if self.timer:
            self.timer.stop()
        self.timer = QTimer(self)
        self.timer.setSingleShot(True)
        self.timer.timeout.connect(self._grab_tick)
        self.timer.start(delay_ms)

    def _grab_tick(self):
        """执行一次选课扫描"""
        if not self.running:
            return

        # 随机仿人滚动（1/3 概率）
        if random.random() < 0.33:
            scroll_js = f"window.scrollBy(0, {random.randint(-200, 200)});"
            self.web_view.page().runJavaScript(scroll_js)

        courses_json = json.dumps(self.courses, ensure_ascii=False)
        ignore = "true" if self.chk_ignore_quota.isChecked() else "false"
        js = GRAB_JS_TEMPLATE.replace("{courses_json}", courses_json).replace("{ignore_quota}", ignore)

        self.web_view.page().runJavaScript(js, self._on_grab_result)

    def _on_grab_result(self, result):
        if not self.running:
            return
        try:
            data = json.loads(result) if result else {}
            ok = data.get("ok", False)
            msg = data.get("msg", "")
            hits = data.get("hits", [])

            if ok:
                self._log(f"✅ 选课成功！命中: {', '.join(hits)}")
                self.success_count += len(hits)
                self.grabbed_courses.extend(hits)
                self._fail_streak = 0
                self._current_delay = self.spin_delay.value()  # 恢复到基础延迟
                self._update_status()
            elif "未找到选课 iframe" in msg or "未找到提交按钮" in msg:
                # 页面结构问题，不算失败
                self._fail_streak += 1
                if self._fail_streak > 10:
                    self._log(f"⚠️ 连续 {self._fail_streak} 次找不到选课元素，可能未在选课页面")
            elif msg == "本轮未命中目标课程":
                self._fail_streak = 0  # 没选到不是失败，课程还没放出来而已
            else:
                # 真正的失败
                self._fail_streak += 1
                self._log(f"  [{self._fail_streak}次失败] {msg}")

                # 指数退避：连续失败3次以上开始拉长间隔
                if self._fail_streak >= 3:
                    self._current_delay = min(self._current_delay * 1.5, 30)
                    self._log(f"  ⚠️ 触发退避，间隔升至 {self._current_delay:.1f}s")

                if self._fail_streak >= 12:
                    self._log("❌ 连续失败过多，自动停止")
                    self._stop_grab()
                    return

        except Exception as e:
            self._fail_streak += 1
            self._log(f"解析结果异常: {e}")

        # 安排下一次 tick
        self._schedule_next_tick()

    def _stop_grab(self):
        self.running = False
        if self.timer:
            self.timer.stop()
            self.timer = None
        if self.schedule_timer:
            self.schedule_timer.stop()
            self.schedule_timer = None

        self._log("⏹ 停止选课")
        self.btn_start.setEnabled(True)
        self.btn_stop.setEnabled(False)
        self.status_label.setText("当前状态: 🔴 已停止")
        self._update_status()

    # ═══════════════════════════════════════════
    #  状态栏更新
    # ═══════════════════════════════════════════
    def _update_status(self):
        remaining = len(self.config.get("courses", [])) - len(self.grabbed_courses)
        self.courses_remaining_label.setText(f"剩余课程: {max(0, remaining)}")
        self.success_label.setText(f"成功次数: {self.success_count}")

    # ═══════════════════════════════════════════
    #  保存日志
    # ═══════════════════════════════════════════
    def _save_log(self):
        path, _ = QFileDialog.getSaveFileName(
            self, "保存日志", str(APP_DIR / "assistant_log.txt"), "文本 (*.txt)"
        )
        if path:
            Path(path).write_text(self.log_text.toPlainText(), encoding="utf-8")
            self._log(f"日志已保存到 {path}")


def main():
    app = QApplication(sys.argv)
    app.setStyle("Fusion")

    # Fusion 主题
    app.setStyleSheet("""
        QGroupBox {
            font-weight: bold;
            border: 1px solid #ccc;
            border-radius: 4px;
            margin-top: 8px;
            padding-top: 12px;
        }
        QGroupBox::title {
            subcontrol-origin: margin;
            left: 10px;
            padding: 0 4px;
        }
        QLineEdit, QTextEdit, QSpinBox {
            border: 1px solid #bbb;
            border-radius: 3px;
            padding: 3px 5px;
        }
        QPushButton {
            border: 1px solid #bbb;
            border-radius: 3px;
            padding: 4px 12px;
            background: #f0f0f0;
        }
        QPushButton:hover {
            background: #e0e0e0;
        }
        QTableWidget {
            gridline-color: #ddd;
        }
    """)

    window = GrabberApp()
    window.show()

    window._log("URP 教务助手启动")
    window._log(f"已加载 {len(window.config.get('courses', []))} 门课程")

    sys.exit(app.exec())


if __name__ == "__main__":
    main()
