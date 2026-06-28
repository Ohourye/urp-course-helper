# URP 教务助手

正方 URP 教务系统选课自动化工具集。提供桌面应用和油猴脚本两种形态，适配各大高校正方教务系统。

⚠️ **仅供学习研究，请遵守学校规定使用。**

## 工具矩阵

| 工具 | 类型 | 适用场景 |
|------|------|----------|
| `urp_assistant.py` | 桌面应用 (PySide6) | 需要持久登录态 + 定时选课 |
| `urp-grabber-oneclick.user.js` | 油猴脚本 | 最简单，右下角一个按钮 |
| `urp-grabber-pro.user.js` | 油猴脚本 | 面板控制 + 冲突检测 + 详细日志 |
| `urp-grabber-lite.user.js` | 控制台脚本 | F12 粘贴即用，无依赖 |

## 原理

正方教务系统选课页面结构：

```
外层页面
├── #submitButton         ← 提交按钮（在外层！）
└── #ifra (iframe)
    ├── #queryButton      ← 查询/刷新
    └── #xirxkxkbody tr   ← 课程列表
        ├── cells[2]      ← 课程名
        └── checkbox      ← 勾选框
```

脚本通过关键词匹配课程名 → 勾选 → 模拟 Ctrl+Click 提交。

## 桌面版安装

```bash
# 1. 安装依赖
pip install PySide6

# 2. 修改入口地址
# 打开 urp_assistant.py，将 PORTAL_URL 改成你学校的教务系统地址

# 3. 运行
python urp_assistant.py
```

首次运行需要在右侧内嵌浏览器中手动登录一次（Cookie 持久化后下次免登录）。

## 油猴脚本安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)
2. 新建脚本 → 粘贴 `.user.js` 全部内容 → Ctrl+S
3. 修改脚本顶部 `CONFIG.courses` 为目标课程名

## 免责声明

本工具仅用于学习 PySide6 / 浏览器自动化的技术原理。使用者应自行遵守所在学校的教务系统使用条款，作者不承担任何因使用本工具导致的后果。

## 致谢

- [gaojunran](https://github.com/gaojunran) — Pro 版基于其原始抢课脚本重构
- PySide6 / QWebEngineView 官方文档

## License

MIT
