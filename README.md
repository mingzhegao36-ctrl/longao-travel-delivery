# 龙奥出行本地联调版

此分支收录 2026 年 12 月 8 日验收的直通车后台、小程序及 API 更新。此前已核验的线上版本保存在以下历史提交中。[线上发布记录](https://github.com/mingzhegao36-ctrl/longao-travel-delivery/tree/66dc40458ca9ffb5ab970cf194f5c75b58857b72)

## 已更新的业务

- 后台使用「线路管理」「班次管理」「批量排班」三个平级菜单。线路按站序编排和区间定价，可按发车日历单班管理、跨月批排和 Excel 导入。
- 小程序按上车站、后续下车站和乘车日期查票。班次保留建班时的线路和票价快照，全班共用余座。
- 运营可以删除无订单、锁座和履约记录的空班次。下架线路和站点均单独检查引用，历史记录受保护。
- 小程序首页只展示后台勾选且仍公开可售的线路，最多五条，按保存顺序显示。零勾选时隐藏整个热门区块，快速查票独立可用。

## 首页分享与欠费购票

首页支持聊天卡片和朋友圈分享，两个入口均已由测试人用微信真机点回首页。

直通车每位乘客填写姓名和居民身份证，每单填写一份联系人电话。仅在服务商明确返回欠费、资料有效且本次购票有有效核验记录时，才可确认携证乘车并继续购票。开关 `IDENTITY_ARREARS_BOOKING_ENABLED` 默认关闭。姓名不符、无效证件、超时和限流沿用各自的处理规则。

待查标记随对应车票保存。当班司机核对票、人、证，一致后核销并记录回执，不一致时登记并保留票券。核销成功或查回原成功回执后，司机页重新读取本班待查人数。该流程已在开发者工具和本机隔离 MySQL 联测，测试使用模拟核验和支付。司机手机扫码及真实支付仍待验收。

## 复现与验证

使用 Node.js 24 和 npm 11。以下命令分别在对应目录执行。

| 目录 | 命令 |
| --- | --- |
| `backend` | `npm ci --workspace=@longao/api --include-workspace-root`，`npm run build --workspace=@longao/api`，`node --test tests/*.test.mjs` |
| `miniprogram` | `npm install --no-save --package-lock=false typescript@6.0.3`，`npm run build`，`node --test tests/*.test.mjs` |
| `web-admin` | `npm ci`，`npx tsc -b`，`npm run lint`，`npm run build`，`node --test deploy/*.test.mjs` |

开发时从 `web-admin` 运行 `npm run dev`，根据本机环境设置 `LONGAO_DEV_API_TARGET`。微信开发者工具使用 `miniprogram` 目录中的项目配置。源代码中的小程序云开关保留本地开发默认值。

本分支按源码交付。仓库已有的 `public-web` 和小程序发布哈希清单属于先前的版本。制作候选包时应使用本次 `web-admin` 构建生成的 `dist` 作为 `backend/public-web` 的内容，并重新构建小程序。生产发布、数据库和本机登录资料均由项目方单独管理。
