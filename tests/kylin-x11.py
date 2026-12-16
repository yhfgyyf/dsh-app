"""Run on a disposable Xvfb display with Openbox, Tk, xdotool, xclip and xprop."""
import base64
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

if not os.environ.get('DISPLAY') or os.environ.get('DSH_ISOLATED_XVFB') != os.environ['DISPLAY']:
    sys.exit('Only run inside a disposable display with DSH_ISOLATED_XVFB=$DISPLAY')
helper = Path(__file__).resolve().parents[1] / 'src/runtime/cua-x11.py'
work = tempfile.TemporaryDirectory()
os.chdir(work.name)

def cmd(*s):
 return subprocess.check_output(s, text=True).strip()
program = '''wm title . "DSH-X11-fixture"
wm geometry . 400x240+150+100
entry .e -width 36
place .e -x 20 -y 20 -width 330 -height 42
button .b -text "Computer Use" -command {set f [open observed w]; puts $f [.e get]; close $f}
place .b -x 30 -y 120 -width 160 -height 40
focus .e
'''
Path('ui.tcl').write_text(program)
win = subprocess.Popen(['wish','ui.tcl'])
time.sleep(.9)
wid = cmd('xdotool','search','--name','^DSH-X11-fixture$').splitlines()[-1]
cmd('xprop','-id',wid,'-f','_NET_WM_PID','32c','-set','_NET_WM_PID',str(win.pid))
cmd('xdotool','windowactivate','--sync',wid)
print('fixture',win.pid,wid,cmd('xprop','-id',wid,'_NET_WM_PID'))
child = subprocess.Popen([sys.executable,'-I','-B','-u',str(helper)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
def raw(method, **params):
 print(json.dumps(dict(id='test',method=method,params=params)),file=child.stdin,flush=True)
 line=child.stdout.readline()
 assert line,child.poll()
 return json.loads(line)
def call(method, **params):
 reply=raw(method,**params)
 assert 'result' in reply,(method,reply)
 return reply['result']
assert call('permissionStatus')['captureAvailable']
assert any(row['pid']==win.pid for row in call('listApps'))
app=call('getApp', selector=str(win.pid))
a={'appHandle':app['appHandle']}
w={**a,'windowId':wid}
print('windows',call('listWindows',**a))
assert 'error' in raw('screenshot',appHandle='invalid',windowId=wid)
assert 'error' in raw('click',**a,windowId='1',x=1,y=1)
assert 'error' in raw('click',**w,x=401,y=245)
snap=call('screenshot',**w)
img=base64.b64decode(snap['data'])
assert img[:4]==b'\x89PNG' and struct.unpack('>II',img[16:24])==(400,240)
print('snapshot ok',len(img))
call('click',**w,x=53,y=40)
call('scroll',**w,x=235,y=175,deltaLinesX=0,deltaLinesY=1)
call('drag',**w,fromX=239,fromY=168,toX=244,toY=189,durationMs=100,steps=4)
call('pressKey',**w,key='a')
call('pressKey',**w,key='BackSpace')
subprocess.run(['xclip','-selection','clipboard','-in'],input=b'prev',check=True,stderr=subprocess.DEVNULL)
time.sleep(.2)
call('typeText',**w,text='你好，DSH X11')
call('mouseMove',**w,x=70,y=130)
call('click',**w,x=70,y=130)
time.sleep(.1)
print('typed',Path('observed').read_text().strip())
assert Path('observed').read_text().strip()=='你好，DSH X11'
assert cmd('xclip','-selection','clipboard','-out')=='prev'
print('restored text clipboard')
other=subprocess.Popen(['wish','ui.tcl'])
time.sleep(.5)
assert 'error' in raw('pressKey',**w,key='b')
assert 'error' in raw('screenshot',**w)
print('blocked input and screenshot after focus change')
call('show',**w)
assert 'data' in call('screenshot',**w)
other.terminate()
child.stdin.close()
child.wait(timeout=3)
win.terminate()
win.wait(timeout=3)
other.wait(timeout=3)
os.chdir("/")
work.cleanup()
print('X11-PASS')
