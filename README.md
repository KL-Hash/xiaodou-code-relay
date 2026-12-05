# 邀请码接力池 · GitHub Pages 静态版

## 目录内容
- `index.html`：访客前端，读取 `codes.json` 展示码列表，领取/回填状态只存本机浏览器。
- `admin.html`：后台演示页，前端口令仅用于演示，不构成真实鉴权。
- `codes.json`：示例码数据，可直接在仓库中维护。
- `backend/app.js`：可选后端参考（Node.js + SQLite），纯静态 Pages 不需要运行它。

## 与原站一致的部署方式
原站 `Zou-git0324/xiaodou-codes` 是纯静态 HTML/JS，由 GitHub Pages 直接托管公开文件，没有运行后端程序。本目录按同样方式组织：

1. 把本目录文件推送到 GitHub 仓库根目录（`index.html`、`admin.html`、`codes.json` 在根层）。
2. 仓库 Settings → Pages → Source 选择 `Deploy from a branch`，分支 `main`，目录 `/ (root)`，保存。
3. 等待 Pages 构建完成后，访问：
   `https://<你的用户名>.github.io/<仓库名>/`

## 静态托管的能力边界
- 领取、回填状态只保存在当前浏览器 localStorage，不同访客、不同设备之间不共享。
- 静态站点没有服务端库存扣减，无法做真正的多人并发领码防重复。
- 要实现公开共享码池：前端静态页面放 Pages，领码/回填/库存交给云函数或 Render/Railway 等后端，数据库单独托管。

## 本地预览
```bash
cd static-pages
python3 -m http.server 8093
```
浏览器打开 `http://127.0.0.1:8093/`，后台演示页为 `/admin.html`。

## 上线前检查
- 确认目标 AI 产品是否允许公开邀请码接力传播，避免违反其平台规则。
- 正式后台需要账号密码、权限分级、操作审计；静态前端口令不能作为安全边界。
- 生产数据库建议使用 PostgreSQL/MySQL，并做定时备份。
