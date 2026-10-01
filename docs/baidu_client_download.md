# 百度网盘：用客户端下载

脚本文件：`baidu_client_download.user.js`。

## 安装和使用

1. 在 Chrome 的 Tampermonkey 菜单中选择“添加新脚本”。
2. 删除默认模板，粘贴脚本文件的全部内容，按 Ctrl+S 保存。
3. 刷新百度网盘分享页。右下角会出现“用客户端下载”按钮。
4. 勾选文件后点击按钮；单文件页可以直接点击。
5. 如 Chrome 提示打开百度网盘，确认打开，随后检查客户端中的下载任务。

原下载按钮继续使用网页原有策略。脚本仅支持普通百度网盘分享页；不支持文档分享、联合目录和个人网盘。

## 调用方式与验证范围

根据用户提供的 `download-all_2af7b7b.js` 模块实现。沿用官方 `start.start()` 入口的实名认证和文件参数组装，只对本按钮独立标记的文件列表调用官方 `guanjiaDownloadController.start()`。任务提交、验证码和客户端通信仍由官方模块处理。

源码包含 `web_bigfile_load` 实验：部分下载会走 `browser-direct`，包括单个小文件及部分 SVIP 场景。按钮直接选择客户端流程，不修改全局实验配置。

本机已验证语法、下载 key 与所提供模块的一致性、真实入口模块的验证回调及参数传递、请求隔离、重复请求、过期请求和失败处理。实际 Chrome 页面、客户端唤起和文件下载尚未验证。官方内部接口变化后可能需要适配；如客户端检测失败，官方流程可能提示或发起客户端安装包下载。

复验命令（需要保留下载模块文件）：

```powershell
node --check baidu_client_download.user.js
node scripts/verify_baidu_client_download.js './download-all_2af7b7b.js'
```

验证脚本仅在本机以 stub 执行所提供模块中的指定函数，不访问网页或网络。
