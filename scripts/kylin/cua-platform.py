"""Adapt the desktop permissions and input routing in the Kylin staging tree."""
import hashlib
from pathlib import Path
import sys

root = Path(sys.argv[1])
lib = root / 'node_modules/@deepseek-ai/dsh-cua/lib'
hashes = {
    'index.js': '11241d0197c6dfadc5cd379abb16ba7c1caa1ae3b9dc7d772e9cabc001aeed4f',
    'typert.host.js': 'e2900169963d72328cf228bcaa422e6b31a4b3da6256c8937df6619749e33fe8',
    'typert.remote-client.js': '35c5d7549b4dc501cd69c2cc8f38a994488d742d4e18d21d22e43564763924f7',
    'client.js': 'c3c1c3f54aac6f1bc3e4d415f516eb16f6307e1a0255a24b045af7cbeba6c9b6',
}
for name, digest in hashes.items():
    if hashlib.sha256((lib / name).read_bytes()).hexdigest() != digest:
        raise ValueError(f'Review the Kylin adapter against the new dsh-cua/{name}')

# Use the upstream desktop-environment status fields with a Linux discriminator.
# The model never gains a direct executable or an alternate way to submit actions.
for name in hashes:
    path = lib / name
    source = path.read_text()
    if name == 'client.js':
        for prefix in ['"platform":zod.z.literal(', '"const":', 'case', '.platform===', '.platform!==']:
            source = source.replace(prefix + '`windows`', prefix + '`linux`')
        changes = {
            '自动化操作你选定的应用程序，且大多数情况下无需将应用切到前台。':
                '麒麟 X11 可查看已授权应用的窗口。点击、键盘、滚动和文字输入都需要目标窗口位于前台。',
            'Automate actions in apps you choose, often in the background without bringing them to the foreground. ':
                'Kylin X11 can inspect authorized windows. All input requires the focused window. ',
            '使用时请保持桌面处于解锁状态。部分操作需要将目标应用切到前台。':
                '需要操作时，请开启下方的系统鼠标和键盘请求，并按会话确认。输入中英文会暂用文本剪贴板。暂不支持 Wayland、实时预览和动画。',
            'Keep the desktop unlocked while in use. Some actions require bringing the target app to the front.':
                'Allow system input requests below and approve the session before interacting. Text input briefly uses the clipboard. Wayland, live preview and animations are unavailable.',
            '无法检测到可用的桌面。请在已登录的桌面环境中运行 DeepSeek Harness，然后重试。':
                '请在本机已登录的麒麟 X11 桌面中启动 DSH，并确认系统已启用 XTEST。',
            'Could not detect an available desktop. Run DeepSeek Harness in a signed-in desktop session and try again.':
                'Start DSH from a local X11 desktop with XTEST enabled.',
        }
        for old, new in changes.items():
            if old not in source:
                raise ValueError('Computer Use UI contract changed')
            source = source.replace(old, new)
    else:
        source = source.replace('"windows"', '"linux"').replace("'windows'", "'linux'")
    if name == 'index.js':
        # XTEST is always system input. The upstream API has no useSystemInput
        # argument on scroll, typeText or paste. Require the same session grant
        # for ALL physical input, including those three operations.
        # Both text operations use the same X11 selection, even across agents.
        lock = 'const result = method === "paste" ? await withFileLock'
        if source.count(lock) != 1:
            raise ValueError('Computer Use clipboard locking changed')
        source = source.replace(lock, 'const result = (method === "paste" || method === "typeText") ? await withFileLock')
        original = 'const route = followsPress ? void 0 : systemInputControl?.resolve(agent, "useSystemInput" in request.params && request.params.useSystemInput === true);'
        if source.count(original) != 1:
            raise ValueError('Computer Use authorization contract changed')
        source = source.replace(original, '''const physical = routedInputMethods.has(request.method) || ["scroll", "typeText", "paste"].includes(request.method);
                    if (physical && (!systemInputControl || request.params.useSystemInput === false)) {
                        throw new NativeError("SYSTEM_INPUT_UNAVAILABLE", "Kylin X11 requires system input. Ask the user to allow requests in Computer Use settings.");
                    }
                    const route = systemInputControl?.resolve(agent, physical);''')
    path.write_text(source)
