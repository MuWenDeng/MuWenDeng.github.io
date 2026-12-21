# 校务工具开发指南

本仓库提供同一套周计划整理工具的网页和微信小程序入口。工作簿的读取、分组和导出均在用户设备上完成。

## 入口和代码位置

| 路径 | 职责 |
| --- | --- |
| `index.html`、`style.css`、`app.js` | GitHub Pages 网页入口，负责文件选择、拖放、预览、编辑和浏览器下载。 |
| `schedule.js` | 共享的周起始日期推断、日期识别和事项分组规则。 |
| `workbook.js`、`zip.js` | 共享的 Excel 读取、导出排版和 ZIP 封装。网页用浏览器 API，小程序注入本地实现。 |
| `dhs-tools-miniprogram/miniprogram/pages/index/` | 小程序首页，负责微信文件选择、预览、事项编辑、本地导出和聊天分享。 |
| `wen3-miniprogram/` | 「小邓的计划事项簿」小程序。与 `dhs-tools-miniprogram/` 使用相同的周计划功能和选择页，拥有独立的项目配置和 AppID。 |
| `local-excel-picker.html`、`local-excel-picker.js`、`dhs-tools-miniprogram/miniprogram/pages/local-import/` | 本机文件选择页和小程序接收端。网页读取本机 Excel，通过微信消息把工作表解析结果交回小程序。 |
| `dhs-tools-miniprogram/src/weekly-core.js` | 小程序的 XML、UTF-8 和解压适配器。 |
| `dhs-tools-miniprogram/miniprogram/utils/weekly-core.js` | 提交到仓库的生成文件，供微信开发者工具直接编译。 |
| `spring-learning-notes/` | 独立的学习笔记站点。 |

## 行为约定

- 导入 25 MB 以内的 `.xlsx`。读取 `Sheet1` 的前 20 个工作表数据行以查找表头。接受「板块／版块」「完成节点／时间节点」「主要协助者／主要协作者」等别名。无事项内容的行会被跳过，有字段问题时显示提示。
- 默认推断周一为本周起始日期。归组包括周一至周日、全周、会议和学期重点工作完成情况。多日期事项优先按首个日期或星期归组，用户可调整日期范围、分组、字段和组内顺序。
- 存在「待确认分组」的事项时先人工指定分组。清空所有事项后也暂停导出。分组已确定的事项可以带核对提示导出。
- 导出工作表名为「整理版」。共享导出代码负责排版、合并单元格、冻结表头和横向打印。输入格式仍要求名为 `Sheet1` 的工作表。
- 小程序用 `wx.chooseMessageFile` 选择聊天中的文件，用 `wx.shareFileMessage` 让用户在微信中选收件人。直接分享不可用时，通过 `wx.openDocument` 的右上角菜单转发。导出的附件写入微信本地文件目录，目录中保留最近一次生成的结果。
- 整理预览按与网页版相同的顺序连续展示有事项的分组。组内移动和复制操作始终针对所在分组。
- 「分享 Excel 截图」将当前整理结果绘制为本地 PNG。单张打开微信图片分享菜单，多张可在图片预览中滑动查看并长按逐张转发。
- 微信开发者工具用自带的文件选择对话框测试本机导入。微信真机通过 `web-view` 打开本机文件选择页。默认地址为 `https://muwendeng.github.io/local-excel-picker.html`。部署时发布仓库同站的选择页、样式和生成模块，并在小程序管理后台配置实际的 HTTPS 业务域名。若使用其他域名，请更新 `pages/local-import/local-import.js` 的 `pickerUrl`。微信个人类型小程序暂不支持 `web-view`，可通过文件传输助手使用聊天导入。

## 开发和验证

1. 网页可直接打开 `index.html`，也可用静态服务器在最新版 Chrome 或 Edge 验证。
2. 用微信开发者工具分别导入 `dhs-tools-miniprogram/` 和 `wen3-miniprogram/`。两个项目均包含生成的共享核心，可直接编译。真机本机导入的业务域名按 AppID 分别配置。
3. 改动 `schedule.js`、`workbook.js`、`zip.js` 或小程序核心适配器后，在两个小程序项目内分别执行 `npm ci`、`npm run build:core` 和 `npm run check:core`，同时提交生成文件。将小程序业务改动同步到两个项目，保留各自的项目配置和页面品牌。
4. 分别用同一份 Excel 检查两端的分组、待确认提示、组内排序、学期重点和导出排版。用真机分别从聊天和本机选择文件，确认本机选择页返回后会更新整周预览。再发送整理版 Excel 到测试联系人，打开收到的附件确认内容。
