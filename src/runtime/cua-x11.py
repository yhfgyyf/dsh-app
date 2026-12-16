"""Agent-scoped Kylin X11 adapter for dsh-cua's JSONL protocol.

The Host owns grants. This process sees one agent and binds each selected
handle to a running local process. It never takes a whole-desktop screenshot.
"""
import base64
import ctypes as c
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import select
import signal
import struct
import subprocess
import sys
import time
import zlib
from contextlib import contextmanager
from functools import lru_cache

I, U, L, P, S = c.c_int, c.c_uint, c.c_ulong, c.c_void_p, c.c_char_p
ref = c.byref


def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn


class Refusal(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Refusal(reason)


class Attributes(c.Structure):
    _fields_ = [(k, I) for k in ('x', 'y', 'width', 'height', 'border', 'depth')] + [
        ('visual', P), ('root', L), ('kind', I), ('bit_gravity', I), ('win_gravity', I),
        ('backing', I), ('planes', L), ('pixel', L), ('save', I), ('map', L), ('installed', I),
        ('map_state', I), ('other', L * 6)]


class Image(c.Structure):
    _fields_ = [('width', I), ('height', I), ('offset', I), ('format', I), ('data', P),
                ('order', I), ('unit', I), ('bit_order', I), ('pad', I), ('depth', I),
                ('stride', I), ('bits', I), ('red', L), ('green', L), ('blue', L)]


def png(image):
    require((image.order, image.bits, image.red, image.green, image.blue) ==
            (0, 32, 0xff0000, 0xff00, 0xff), 'Unsupported X11 pixel format')
    width, height = image.width, image.height
    raw = c.string_at(image.data, image.stride * height)
    rows = bytearray()
    for offset in range(0, len(raw), image.stride):
        row = raw[offset:offset + width * 4]
        rgb = bytearray(3 * width)
        rgb[0::3], rgb[1::3], rgb[2::3] = row[2::4], row[1::4], row[0::4]
        rows.append(0)
        rows.extend(rgb)

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))
    header = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(rows, 2)) + chunk(b'IEND', b'')
    return base64.b64encode(data).decode('ascii')


def locked():
    session = os.getenv('XDG_SESSION_ID', '')
    if re.fullmatch(r'[A-Za-z0-9_]+', session) and Path('/usr/bin/loginctl').exists():
        result = subprocess.run(['/usr/bin/loginctl', 'show-session', session, '-p', 'LockedHint'],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=2)
        if result.returncode == 0:
            return b'LockedHint=yes' in result.stdout
    return False


@c.CFUNCTYPE(I, P, P)
def ignore_closed_windows(display, event):
    # Window lists may contain a target which exited between X requests.
    return 0


class Desktop:
    def __init__(self):
        require(os.getenv('XDG_SESSION_TYPE', 'x11').lower() == 'x11' and
                not os.getenv('WAYLAND_DISPLAY') and
                re.fullmatch(r'(?:unix)?:\d+(?:\.\d+)?', os.getenv('DISPLAY', '')),
                'Start DSH on a local X11 desktop')
        x = self.x = c.CDLL('libX11.so.6')
        t = self.t = c.CDLL('libXtst.so.6')
        bind(x, 'XSetErrorHandler', P, P)(ignore_closed_windows)
        self.d = bind(x, 'XOpenDisplay', P, S)(None)
        require(self.d, 'No local X11 connection')
        self.root = bind(x, 'XDefaultRootWindow', L, P)(self.d)
        bind(x, 'XInternAtom', L, P, S, I)
        bind(x, 'XGetWindowProperty', I, P, L, L, c.c_long, c.c_long, I, L, P, P, P, P, P)
        bind(x, 'XGetWindowAttributes', I, P, L, P)
        bind(x, 'XQueryTree', I, P, L, P, P, P, P)
        bind(x, 'XTranslateCoordinates', I, P, L, L, I, I, P, P, P)
        bind(x, 'XFree', I, P)
        bind(x, 'XGetImage', c.POINTER(Image), P, L, I, I, U, U, L, I)
        bind(x, 'XDestroyImage', I, P)
        bind(x, 'XGetInputFocus', I, P, P, P)
        bind(x, 'XSendEvent', I, P, L, I, c.c_long, P)
        bind(x, 'XSync', I, P, I)
        bind(x, 'XStringToKeysym', L, S)
        bind(x, 'XKeysymToKeycode', c.c_ubyte, P, L)
        bind(t, 'XTestFakeMotionEvent', I, P, I, I, I, L)
        bind(t, 'XTestFakeButtonEvent', I, P, U, I, L)
        bind(t, 'XTestFakeKeyEvent', I, P, U, I, L)
        require(bind(t, 'XTestQueryExtension', I, P, P, P, P, P)(
            self.d, ref(I()), ref(I()), ref(I()), ref(I())), 'XTEST is unavailable')
        self.handles = {}
        self.pump = None

    @lru_cache(maxsize=20)
    def atom(self, key):
        return self.x.XInternAtom(self.d, key.encode(), 0)

    def prop(self, window, key, text=False):
        target, fmt, count, after, data = L(), I(), L(), L(), P()
        success = self.x.XGetWindowProperty(self.d, window, self.atom(key), 0, 4096, 0, 0,
                                             ref(target), ref(fmt), ref(count), ref(after), ref(data)) == 0
        try:
            if success and data.value:
                if text and fmt.value == 8:
                    return c.string_at(data, count.value).decode('utf-8', 'replace').strip('\0')[:512]
                if not text and fmt.value == 32:
                    return list((L * count.value).from_address(data.value))
            return '' if text else []
        finally:
            if data.value:
                self.x.XFree(data)

    def tree(self, w):
        parent, children, n = L(), P(), U()
        require(self.x.XQueryTree(self.d, w, ref(L()), ref(parent), ref(children), ref(n)), 'Window closed')
        if not children.value:
            return parent.value, []
        try:
            return parent.value, list((L * n.value).from_address(children.value))
        finally:
            self.x.XFree(children)

    def attrs(self, w):
        a = Attributes()
        if self.x.XGetWindowAttributes(self.d, w, ref(a)) and a.map_state == 2 and a.kind == 1:
            return a
        return None

    def geometry(self, w):
        a = self.attrs(w)
        require(a, 'Window is hidden or closed')
        x, y = I(), I()
        require(self.x.XTranslateCoordinates(self.d, w, self.root, 0, 0, ref(x), ref(y), ref(L())), 'Window moved')
        return dict(x=x.value, y=y.value, width=a.width, height=a.height)

    def identity(self, w):
        pids = self.prop(w, '_NET_WM_PID')
        if len(pids) != 1 or not 1 < pids[0] < 2**31:
            return None
        pid = pids[0]
        proc = Path('/proc') / str(pid)
        try:
            exe = os.readlink(proc / 'exe')
            birth = (proc / 'stat').read_text().rsplit(')', 1)[1].split()[19]
            if proc.stat().st_uid != os.getuid() or not exe.startswith('/'):
                return None
            return (pid, birth, exe)
        except (OSError, IndexError, UnicodeError):
            return None

    def apps(self):
        result = {}
        for w in (self.prop(self.root, '_NET_CLIENT_LIST_STACKING') or self.prop(self.root, '_NET_CLIENT_LIST')):
            identity = self.identity(w)
            if identity and self.attrs(w):
                result.setdefault(identity, []).append(w)
        return result

    def select(self, p, apps):
        key = self.handles.get(p['appHandle'])
        require(key in apps, 'App closed or identity changed. Select it again')
        requested = p.get('windowId', str(apps[key][-1]))
        w = next((win for win in apps[key] if str(win) == requested), None)
        require(w is not None and self.identity(w) == key, 'Window is not part of the selected application')
        return key, w

    def focused(self, w):
        target = L()
        self.x.XGetInputFocus(self.d, ref(target), ref(I()))
        focus = target.value
        for _ in range(32):
            if focus == w:
                return True
            if focus in (0, 1, self.root):
                break
            focus = self.tree(focus)[0]
        return False

    def show(self, w):
        if not self.focused(w):
            # _NET_ACTIVE_WINDOW is a request to the window manager, not a focus override.
            event = (L * 24)(33, 0, 1, self.d, w, self.atom('_NET_ACTIVE_WINDOW'), 32, 2)
            self.x.XSendEvent(self.d, self.root, 0, (1 << 19) | (1 << 20), ref(event))
            self.x.XSync(self.d, 0)
            for _ in range(25):
                if self.focused(w):
                    return True
                time.sleep(0.02)
            raise Refusal('Please bring the authorized window to the foreground')
        return False

    def foreground(self, key, w):
        require(self.focused(w) and self.identity(w) == key, 'Focus changed. Show the selected window first')

    def frame(self, w):
        for _ in range(32):
            parent = self.tree(w)[0]
            if parent == self.root:
                return w
            w = parent
        raise Refusal('Invalid window hierarchy')

    def screenshot(self, key, w, b):
        self.foreground(key, w)
        width, height = b['width'], b['height']
        screen = self.attrs(self.root)
        require(width * height <= 7_000_000 and b['x'] >= 0 and b['y'] >= 0 and
                b['x'] + width <= screen.width and b['y'] + height <= screen.height,
                'Move the window fully on screen or reduce its size')
        frame = self.frame(w)
        stack = self.tree(self.root)[1]
        require(frame in stack, 'Window closed')
        for above in stack[stack.index(frame) + 1:]:
            a = self.attrs(above)
            if a and a.x < b['x'] + width and a.x + a.width > b['x'] and a.y < b['y'] + height and a.y + a.height > b['y']:
                raise Refusal('A window covers the target. Move it away before capture')
        image = self.x.XGetImage(self.d, w, 0, 0, width, height, L(-1), 2)
        require(image, 'Window capture unavailable')
        try:
            encoded = png(image.contents)
        finally:
            self.x.XDestroyImage(image)
        return dict(windowId=str(w), pixelWidth=width, pixelHeight=height, bounds=b,
                    coordinateSpace='window-pixels', mimeType='image/png', data=encoded)

    def point(self, key, w, b, x, y):
        self.foreground(key, w)
        require(0 <= x < b['width'] and 0 <= y < b['height'] and self.geometry(w) == b,
                'Point outside the current window')
        x, y = b['x'] + int(x), b['y'] + int(y)
        child = L()
        self.x.XTranslateCoordinates(self.d, self.root, self.root, x, y, ref(I()), ref(I()), ref(child))
        require(child.value == self.frame(w), 'Target is obscured or outside the desktop')
        require(self.t.XTestFakeMotionEvent(self.d, -1, x, y, 0), 'Pointer unavailable')
        self.x.XSync(self.d, 0)

    def keycode(self, name):
        aliases = {'command': 'Control_L', 'ctrl': 'Control_L', 'control': 'Control_L', 'shift': 'Shift_L',
                   'alt': 'Alt_L', 'option': 'Alt_L', 'win': 'Super_L', 'enter': 'Return',
                   'return': 'Return', 'esc': 'Escape', 'escape': 'Escape', 'space': 'space',
                   'tab': 'Tab', 'delete': 'Delete', 'backspace': 'BackSpace', 'pageup': 'Prior',
                   'pagedown': 'Next', 'home': 'Home', 'end': 'End'}
        token = aliases.get(name.lower(), name.lower() if len(name) == 1 else name)
        if token.lower().removeprefix('arrow') in ('left', 'right', 'up', 'down'):
            token = token.lower().removeprefix('arrow').title()
        sym = self.x.XStringToKeysym(token.encode())
        code = self.x.XKeysymToKeycode(self.d, sym) if sym else 0
        require(code, 'Unsupported key for the current layout')
        return code

    @contextmanager
    def held(self, names):
        codes = [self.keycode(n) for n in names]
        pressed = []
        try:
            for code in codes:
                require(self.t.XTestFakeKeyEvent(self.d, code, 1, 0), 'Keyboard unavailable')
                pressed.append(code)
            yield
        finally:
            for code in reversed(pressed):
                self.t.XTestFakeKeyEvent(self.d, code, 0, 0)
            self.x.XSync(self.d, 0)

    @contextmanager
    def button(self, number):
        require(self.t.XTestFakeButtonEvent(self.d, number, 1, 0), 'Pointer unavailable')
        try:
            self.x.XSync(self.d, 0)
            yield
        finally:
            self.t.XTestFakeButtonEvent(self.d, number, 0, 0)
            self.x.XSync(self.d, 0)

    def paste(self, key, w, text):
        # GTK uses the system selection protocol, including UTF-8 for Qt/GTK targets.
        # Refuse to replace non-text contents. Never return the prior clipboard to DSH.
        require(text and '\0' not in text, 'Expected non-empty plain text')
        gtk = c.CDLL('libgtk-3.so.0')
        require(bind(gtk, 'gtk_init_check', I, P, P)(None, None), 'GTK clipboard unavailable')
        selection = bind(gtk, 'gdk_atom_intern_static_string', P, S)(b'CLIPBOARD')
        clipboard = bind(gtk, 'gtk_clipboard_get', P, P)(selection)
        owner = bind(self.x, 'XGetSelectionOwner', L, P, L)
        atom = self.atom('CLIPBOARD')
        original = owner(self.d, atom)
        if original:
            require(not bind(gtk, 'gtk_clipboard_wait_is_image_available', I, P)(clipboard)
                    and not bind(gtk, 'gtk_clipboard_wait_is_uris_available', I, P)(clipboard),
                    'Clear non-text clipboard data before pasting')
        prior = bind(gtk, 'gtk_clipboard_wait_for_text', P, P)(clipboard) if original else None
        require(not original or prior, 'Clear non-text clipboard data before pasting')
        old = c.string_at(prior) if prior else None
        if prior:
            bind(gtk, 'g_free', None, P)(prior)
        put = bind(gtk, 'gtk_clipboard_set_text', None, P, S, I)
        self.pump = pump = bind(gtk, 'gtk_main_iteration_do', I, I)
        self.foreground(key, w)
        require(original == owner(self.d, atom), 'Clipboard changed')
        put(clipboard, text.encode(), -1)
        bind(gtk, 'gdk_flush', None)()
        ours = owner(self.d, atom)
        try:
            require(ours, 'Clipboard unavailable')
            self.foreground(key, w)
            with self.held(['ctrl', 'v']):
                pass
            until = time.monotonic() + 0.45
            while time.monotonic() < until:
                pump(0)
                time.sleep(0.004)
        finally:
            if ours and owner(self.d, atom) == ours:
                if old is None:
                    bind(gtk, 'gtk_clipboard_clear', None, P)(clipboard)
                else:
                    put(clipboard, old, -1)
                    bind(gtk, 'gtk_clipboard_store', None, P)(clipboard)
                bind(gtk, 'gdk_flush', None)()

    def act(self, method, p, key, w, b):
        self.foreground(key, w)
        if method == 'pressKey':
            with self.held([*p.get('modifiers', []), p['key']]):
                pass
        elif method in ('typeText', 'paste'):
            require(p.get('format', 'text') == 'text', 'Plain text only')
            self.paste(key, w, p['text'])
        else:
            require('elementId' not in p, 'Use screenshot coordinates')
            button = {'left': 1, 'middle': 2, 'right': 3}[p.get('mouseButton', 'left')]
            if method == 'drag':
                x, y = p['fromX'], p['fromY']
            else:
                x, y = p['x'], p['y']
            self.point(key, w, b, x, y)
            with self.held(p.get('modifiers', [])):
                if method == 'mouseMove':
                    return dict(dispatched=True, hoverRoute='system-pointer', systemPointerMoved=True)
                if method == 'drag':
                    with self.button(button):
                        for i in range(1, p['steps'] + 1):
                            f = i / p['steps']
                            self.point(key, w, b, x + (p['toX'] - x) * f, y + (p['toY'] - y) * f)
                            time.sleep(p['durationMs'] / (1000 * p['steps']))
                elif method == 'click':
                    for _ in range(p.get('clickCount', 1)):
                        self.point(key, w, b, x, y)
                        with self.button(button):
                            time.sleep(min(5, p.get('holdMs', 0) / 1000))
                elif method == 'scroll':
                    for delta, up, down in [(p['deltaLinesY'], 4, 5), (p['deltaLinesX'], 6, 7)]:
                        for _ in range(abs(delta)):
                            self.foreground(key, w)
                            with self.button(up if delta < 0 else down):
                                pass
        return dict(dispatched=True)

    def perform(self, method, p):
        apps = self.apps()
        if method in ('listApps', 'findApps', 'getApp'):
            query = (p.get('query') or '').casefold()
            matches = []
            for key in apps:
                pid, birth, path = key
                name = Path(path).name
                tag = f'{pid}:{birth}'
                if method == 'getApp':
                    if p['selector'].casefold() in (tag, str(pid), path.casefold(), name.casefold()):
                        matches.append(key)
                elif query in name.casefold() or query in tag:
                    row = dict(id=tag, identity=path, pid=pid, isRunning=True)
                    row['displayName' if method == 'findApps' else 'name'] = name
                    matches.append(row)
            if method != 'getApp':
                return matches[:p.get('maxAppMatches', 256)]
            require(len(matches) == 1, 'Choose an unambiguous running application ID from listApps')
            key = matches[0]
            path, handle = key[2], secrets.token_hex(16)
            self.handles[handle] = key
            # Bind grants to a process lifetime. Generic interpreters can host unrelated programs.
            identity = hashlib.sha256(repr(key).encode()).hexdigest()
            auth = dict(id=identity, name=Path(path).name, executablePath=path, persistable=False)
            return dict(appHandle=handle, name=auth['name'], running=True, authorization=auth)
        key, w = self.select(p, apps)
        if method in ('listWindows', 'getState'):
            rows = [dict(windowId=str(i), appName=Path(key[2]).name,
                         title=self.prop(i, '_NET_WM_NAME', True) or self.prop(i, 'WM_NAME', True),
                         bounds=self.geometry(i), isOnScreen=True, onCurrentSpace=None) for i in apps[key]]
            if method == 'listWindows':
                return rows
            return dict(appHandle=p['appHandle'], windowId=p.get('windowId'), snapshotId=secrets.token_hex(12),
                        windows=rows, tree='Window geometry only. Use getScreenshot.', truncated=False)
        if method in ('show', 'activate'):
            return dict(windowId=str(w), dispatched=True, foregroundChanged=self.show(w))
        b = self.geometry(w)
        if method == 'screenshot':
            return self.screenshot(key, w, b)
        require(method in ('pressKey', 'typeText', 'paste', 'mouseMove', 'drag', 'click', 'scroll'),
                'This action is unavailable on Kylin X11')
        return self.act(method, p, key, w, b)


def main():
    desktop = None
    while True:
        # Service an existing text selection between commands on desktops that
        # have no clipboard manager. The Host issues a single request at a time.
        if desktop and desktop.pump:
            while not select.select([sys.stdin], [], [], 0.04)[0]:
                desktop.pump(0)
        line = sys.stdin.readline()
        if not line:
            return
        request = json.loads(line)
        if 'method' not in request:
            continue
        method = request['method']
        try:
            if desktop is None:
                try:
                    desktop = Desktop()
                except (OSError, Refusal):
                    pass
            is_locked = locked() if desktop else None
            if method == 'permissionStatus':
                result = dict(platform='linux', sessionLocked=is_locked, captureAvailable=bool(desktop),
                              elevated=False, helper={'name': 'Kylin X11'})
            elif method == 'applicationIcons':
                result = {}
            elif method == 'getCapabilities':
                result = dict(sessionLocked=is_locked, permissions=dict(accessibility=False, screenRecording=bool(desktop)))
            else:
                require(desktop, 'Kylin requires a local X11 desktop with XTEST')
                require(not is_locked, 'Unlock the desktop before using Computer Use')
                result = desktop.perform(method, request['params'])
            reply = dict(result=result)
        except Refusal as exc:
            reply = dict(error=dict(code='X11_UNAVAILABLE', message=str(exc)))
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, AttributeError):
            reply = dict(error=dict(code='X11_FAILED', message='Check the X11 desktop, GTK and target window'))
        print(json.dumps(dict(id=request['id'], **reply), separators=(',', ':')), flush=True)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    main()
