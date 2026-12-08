# 龙奥出行 Web 管理端打包说明

在 `web-admin` 安装锁定的依赖，执行 `npm run build`。构建结果位于 `dist`，包含入口页面、样式和按需加载的脚本。

从 `web-admin` 执行 `node deploy/package.mjs ../backend` 可以在本机生成候选包。打包脚本校验入口文件和静态资源，将本次构建复制到候选包的 `public-web` 目录。候选包的路径记录在本机的 `.local/cloud-upload.json`。

实际部署由项目负责人确认，运行配置和数据库资料单独保管。
