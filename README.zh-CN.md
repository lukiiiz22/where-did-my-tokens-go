# Where Did My Tokens Go?

**找出 AI 编程助手从哪一步开始反复做同一件事。** 本地打开一份 Codex 或 Claude Code 会话，查看输入什么时候增长、缓存读取占多少，以及不同命令是否反复返回相同内容。

[下载独立 HTML 查看器](https://github.com/lukiiiz22/where-did-my-tokens-go/releases/latest/download/wdmtg.html) · [计算规则](docs/method.md) · [English](README.md)

## 先看懂一张图

下载并打开 HTML，点击右上角的「中文」。两个合成样例都包含 48 次工具返回。先看「循环样例」，再切到「对照样例」。矩阵两轴都是工具返回顺序。亮格代表两次输出包含许多相同长行，成组的亮斜线可以提示周期性重复。

点击格子可以查看对应的 JSONL 行号。点击时间线上的柱子可以核对用量。切换到火焰图后，每条记录的宽度由 Token 数决定。用方向键逐步浏览，点「导出图卡」可生成一张不含会话原文的 PNG。

## 使用自己的会话

点击「打开 JSONL」或拖入单份文件。Codex CLI 的常见位置为 `~/.codex/sessions/`，Claude Code 常见位置为 `~/.claude/projects/`。不同客户端和自定义配置可能改变目录或保存内容。页面在本地读取文件，不会上传。

命令行需要 Node.js 20 或更新版本。从项目目录即可运行，无需安装依赖。

```sh
node bin/wdmtg.js --demo
node bin/wdmtg.js ./session.jsonl
node bin/wdmtg.js ./session.jsonl --html reports/session.html
node bin/wdmtg.js ./session.jsonl --json
npm test
```

浏览器支持 128 MiB 以内的单份文件。更大的文件可用命令行流式处理。矩阵保留最近至多 128 次文本返回，并受内存窗口限制。用量汇总覆盖文件内能识别的记录。

## 结果能说明什么

- 输入包含缓存读取。Claude Code 的普通输入、缓存写入和缓存读取分开计数，Codex 的缓存读取从总输入中拆出。推理输出不会重复相加。
- 用量记录与工具返回按日志中的邻近位置联动。两者接近不能证明某个工具消耗了整条记录的 Token。
- 24 个 UTF-16 单元以上的文本行先去除首尾空白，再在单次返回内去重。每组匹配至少共享五行，相似度至少为 60%，并且连续出现至少三个完整周期、总计至少六次返回，才会提示疑似循环。
- 重复可能来自合理的重试、检查或固定模板。重复长行的比例不能折算成浪费的 Token 或套餐扣费。
- HTML、JSON 和图卡会保留用量与行为模式。分享前请检查内容。反馈问题时请用自写样例，不要上传私人日志。

[MIT 许可证](LICENSE)
