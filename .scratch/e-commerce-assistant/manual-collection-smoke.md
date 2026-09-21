# 三来源采集人工冒烟

Status: ready-for-human

真实 Profile、Cookie、页面内容和账号标识不得提交到 Git。每个平台只保存脱敏后的解析 fixture。

## 共同准备

- 设置 `COLLECTION_SERVICE_TOKEN` 与独立临时 `COLLECTION_DATA_DIR`，不启动发布服务。
- 执行 `npm run migrate:collection`、采集 API、采集 worker 与 Web 前端。
- 执行 `npx cloakbrowser info`，确认 wrapper `0.5.8`、`playwright-core` `1.62.1`、Chromium `145.0.7632.109.2`；不得设置系统 Chrome 路径。

## 每个平台分别执行

对 1688、SHEIN、速卖通各执行一次：

- 从采集工作台打开可见连接窗口，人工完成登录、验证码和风控确认。
- 关闭并重新打开连接，确认状态与 Profile 登录态可复用，其他来源 Profile 未变化。
- 提交一个授权商品详情 URL，确认标题、来源类目、可选标准类目、SKU、来源币种价格、属性、主图、原始证据及操作记录。
- 对比缩略图与原图候选，确认保存的是来源提供的最高可验证像素文件。
- 重复提交移动链接或短链，确认只返回既有共享商品。
- 提交一个受支持店铺/分类列表，确认只发现直接商品链接，不进入搜索或推荐，并观察最多三页面并行。
- 手工让登录失效，确认仅该来源项目进入“需要登录”，其他来源继续处理。
- 确认商品详情页显示全部本地图片和视频，并按 SKC 分组；随后导出采集服务备份，确认不含 Profile、Cookie 或令牌。

## 记录结果

完成后在本文件追加日期、macOS/CPU、三个平台结果、CloakBrowser Binary 信息和脱敏 fixture 路径；失败时记录 parser version、稳定错误码与页面结构变化，不保存敏感页面全文。
