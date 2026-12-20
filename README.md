# Hana Agent Frontend

Hana 对话预览。用已有账号登录，选一个已配置模型的智能体开始对话。

## 在 WSL 中构建

使用 Node.js 22（至少 22.12）和 npm，在前端仓库根目录执行：

```sh
npm ci
npm run typecheck
npx playwright install --with-deps chromium
npm test
npm run build
```

## 交给 Go 服务

构建产物是 `dist/index.html` 和 `dist/assets/`。将 `dist/` 的内容复制到同级后端仓库的 `web/preview/`：

```sh
mkdir -p ../hana-agent-backend/web/preview
cp -a dist/. ../hana-agent-backend/web/preview/
```

按后端文档启动 Go 服务后，从同一地址打开 `/preview/`，例如 `http://localhost:8080/preview/`。预览页使用同源 `/api`，生成的会话也能在旧版对话页打开。
