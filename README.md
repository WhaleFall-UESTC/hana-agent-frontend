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

## 知识库用例

服务端开启 `knowledge.enabled` 后，从 `#/knowledge`（或工作台、对话页的“管理知识库”入口）管理知识库。把 `Hana 机房的备用电源编号是 ZX-4417。` 存成 txt，可复现下面的过程：

1. 新建知识库，上传这份 txt，进度显示“已入库，切片 N 段”。
2. 试搜“备用电源编号”：命中，结果带来源文件名；试搜“明天午餐吃什么”：提示没有找到相关内容；删除这份文档后再搜，结果相同。
3. 未配置向量模型时按关键词检索，换措辞搜不到，要用文档原词；PDF、Office 和图片由 MinerU 解析，没填 token 会上传失败并显示原因。
4. 对话页给智能体勾选该知识库，刷新后保持；绑定后问“备用电源编号是多少”能答出 ZX-4417，解绑后答不出；删除知识库后智能体自动解绑。
5. 服务端关闭 `knowledge.enabled` 时，页面说明原因，对话等其他功能照常。

这些场景（含上传失败、切换智能体时绑定不串）的自动化覆盖在 `tests/knowledge.spec.ts`。
