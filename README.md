# 龙奥出行正式版

| 内容 | 版本与核验结果 |
| --- | --- |
| [微信小程序源码](miniprogram/src) | 微信公众平台线上版本 `0.1.1206.1`，2026-12-06 15:53:01（北京时间）发布。按上传时的配置重建后，303 个文件与原始上传目录逐字节一致。 |
| [Web 管理端发布产物](web-admin/public-web) | 2026-12-07 从线上管理端核验了 HTML、JavaScript、CSS 和静态资源，33 个文件逐字节匹配。 |

小程序的云环境为 `longao-test-d7g54t8aa2fc07d2b`，云托管服务为 `longao-api-test`。Web 管理端的 [React / TypeScript 源码](web-admin/src) 从本地工作副本、历史备份和线上差异恢复。在 `web-admin` 下运行 `npm ci`、`npm run build`，所得 33 个文件与线上逐字节相同，`tsc -b` 已通过。此验证确认构建结果，不能证明恢复出原始 Git 提交。

同日控制台显示的线上服务版本为 `longao-api-test-072`。该版本的部署记录未给出源代码包标识。

## 复核小程序

在 `miniprogram` 下安装依赖以及构建时使用的 TypeScript 6.0.3，运行 `npm run build`。源码中的 `localOnly` 保留为 `true`。在单独的发布目录复制构建输出，将该副本的 `config/cloud.js` 中的 `localOnly` 设为 `false`，并将 `release/project.config.json` 复制为发布目录的 `project.config.json`。用 [上传目录 SHA-256 清单](miniprogram/release/upload-sha256.json) 校验每个文件。此清单对应送入微信开发者工具的目录。
