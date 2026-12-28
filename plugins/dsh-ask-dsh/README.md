# Ask DSH

适用于 DSH Desktop 0.1.70 及以上版本。浏览器扩展和本机助手随这个独立插件提供，不会安装第三方浏览器控制扩展。

1. 在「插件」中从本地安装 dsh-ask-dsh-0.2.0.tgz，启用 Ask DSH。打开插件详情，选择「安装到 Chrome」或「安装到龙芯浏览器」。
2. 在 chrome://extensions 打开开发者模式，加载刚才打开的 extension 文件夹。请保留此固定目录。升级插件后在扩展管理页点「重新加载」。
3. 固定 Ask DSH，点击「开始配对」，核对两端六位配对码后在 DSH 确认。可在插件页解除全部配对。不要批准意外弹出的配对请求。
4. 拖选文字或双击选词后，右键选择 Ask DSH。Mac 也可用触控板双指轻点或按住 Control 点按。选择的文字会作为引用进入新的 DSH 临时窗口。这个窗口不绑定目录、不加载文件或工具，不写入会话列表。可以追问，按 Enter 发送，Shift + Enter 换行。关闭窗口后对话清空。
5. 点击扩展图标右边的齿轮，在设置中选择文字提问模型和识图模型。默认跟随 DSH。列表只显示 DSH 中可用的模型，识图仅列出支持图片的模型。选择保存在当前浏览器资料内，主会话模型不变。
6. 右键图片，选择「Ask DSH → 提取文字」「翻译图片」或「提问」。提问只将图片加入 DSH 主会话草稿，不自动发送。原图无法下载时，扩展尝试裁出屏幕上可见的图片。如果图片被遮挡或未完整显示，请按提示框选，按 Esc 取消。图片最大 6 MB。
7. 提取和翻译需同意识图授权，使用在线模型可能产生费用。图片经 DSH 附件存储。自动裁取或框选的图片需要逐次预览确认。可以在设置中清除授权。原文与译文都可以在新窗口继续提问。
8. 原通用设置中的「浏览器操作」已迁至插件页。仅摘录无需打开控制开关。自动操作 Chrome 时另需 Playwright 扩展，已保存的令牌继续有效。

停用插件会关闭本机接收服务。卸载前请先解除配对并在 Chrome 扩展管理中移除 Ask DSH。macOS 本机助手注册为 ~/Library/Application Support/Google/Chrome/NativeMessagingHosts/io.dsh.ask.json，专属目录在 ~/Library/Application Support/DSH Desktop/core/ask-dsh。卸载后如需清理，仅移除这两项。

Windows 版使用安装包自带的 ask-dsh.exe，向当前用户的 Chrome 注册本机消息助手，使用 Windows 命名管道。卸载时可移除 HKCU\Software\Google\Chrome\NativeMessagingHosts\io.dsh.ask 及 %APPDATA%\DSH Desktop\core\ask-dsh。注册本机助手只需当前用户权限，无需打开 PowerShell。

麒麟 V10 龙芯版可在龙芯浏览器加载 extension，助手清单位于 $XDG_CONFIG_HOME/lbrowser/NativeMessagingHosts/io.dsh.ask.json。若未设置 XDG_CONFIG_HOME 则采用 ~/.config。浏览器操作独立使用「龙芯浏览器（DSH 接管）」和本机 CDP 127.0.0.1:9222，无需安装 Playwright 扩展。仅使用摘录无需打开调试端口。
