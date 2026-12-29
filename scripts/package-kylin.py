"""Package an already-built desktop against the verified LoongArch old-ABI runtime."""
from pathlib import Path
import tarfile
import argparse, datetime, hashlib, json, math, os, re, shutil, stat, struct, subprocess, sys

parser = argparse.ArgumentParser(description=__doc__)
for name in ['base', 'source', 'source-commit', 'work', 'output']:
    parser.add_argument('--' + name, required=True)
parser.add_argument('--office-wasm', help='Official libreoffice-kit-wasm 0.2.4 npm tarball for the portable LoongArch Office engine')
parser.add_argument('--runtime-source', help='Fresh tested runtime whose JS dependency graph replaces the previous core')
parser.add_argument('--node-distribution', help='Relocatable Node SDK installed from the validated old-world build')
parser.add_argument('--node-sha256', help='SHA-256 of the Node executable tested on the old system image')
parser.add_argument('--builtin-binding', help='require_builtin.node built and tested against the bundled Node SDK')
parser.add_argument('--builtin-sha256', help='SHA-256 of that tested Node ABI binding')
args = parser.parse_args()
source, work, output = (Path(value).resolve() for value in [args.source, args.work, args.output])
archive = Path(args.base).resolve()
def read(path): return json.loads(path.read_text())
def save(path, value): path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')
def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''): h.update(block)
    return h.hexdigest()
def copy(a, b):
    subprocess.run(['cp', '-cR' if sys.platform == 'darwin' else '-a', str(a), str(b)], check=True)

# Preserve the reviewed Electron shell and old-world native providers from this base.
base_version = {
    '71b886d3c43f54e42e982ab6090e4cf237fb19483cb782e7e1558d71c6d028d1': '0.1.70-1',
    '86456a77a82a0d0c2a13db391eb3842963ebec9a0af6548e7d7ab87f5806cd78': '0.1.68-1',
    '949478ee7e72e49690b9125e9545bdaf3df1c43d704891713074ea7cf8b635bd': '0.1.66-1',
    '1670b3e04fac7e4404d778c642d36e98b28d594f8356bcff60913d718d6dcaaf': '0.1.65-1',
    'e4bd2be03e4198eed9232b74510ab5c64554f36f3837f7d50ab0cacdc2ecda75': '0.1.64-1',
    '6ff5f1a4576a3384e60d1a55388f60801a7e69c1d003960c54b9ec6b4e1d581d': '0.1.59-1',
    '1146ff60cb6272e98213347091027509e8b9c32ee784959cde8993d875ba07da': '0.1.58-1',
    '69df3d458308bf436405e35bbe6069c117fd335b1d121dcd26cc3a84fbde06b3': '0.1.56-1',
    'f0929fa2a090b5d7852f2f44054508b734a6567421d87858f962fb8c3d93ace2': '0.1.54-1',
    '2e8c4586c4fa239050af8e7214e02b0d0089e42d7be0997da2b4381842217491': '0.1.46-1',
    '855025b3b08b333c761a3247bff20c13083b2418a70862b5068a323e52328294': '0.1.48-1',
    'e2b81b7439b45e0b716362fa416b94ca15b10c368d4bd8540700f8b1ec3f450c': '0.1.49-1',
}[sha(archive)]
assert not work.exists() and not output.exists(), 'Keep previous builds; use new work/output directories'
version = read(source / 'package.json')['version']
assert re.fullmatch(r'\d+\.\d+\.\d+', version)
build_targets = read(source / 'kylin-build-targets.json')
assert build_targets['targets'] == ['node20', 'chrome126']
assert sha(source / 'scripts/build.ts') == build_targets['buildScriptAfterSha256']
work.mkdir(parents=True)
base, stage, verify = (work / name for name in ['base', 'stage', 'verification'])
subprocess.run(['dpkg-deb', '-x', str(archive), str(base)], check=True)
subprocess.run(['dpkg-deb', '-e', str(archive), str(base / 'DEBIAN')], check=True)
copy(base, stage)
app, runtime = (stage / 'opt/dsh-desktop/resources' / name for name in ['app', 'runtime'])
assert read(runtime / 'kylin-build.json')['debianVersion'] == base_version
pins = read(source / 'runtime/dependencies.json')
core = pins['dsh']
node_replaced = bool(args.node_distribution)
if not node_replaced and base_version in ('0.1.58-1', '0.1.59-1', '0.1.64-1', '0.1.65-1', '0.1.66-1', '0.1.68-1', '0.1.70-1'):
    previous = read(runtime / 'kylin-build.json')
    if previous['node'] != pins['node'] or previous.get('nodeSha256') != sha(runtime / 'node/bin/node'):
        raise ValueError('This core requires the tested Node 24.22.3 old-world SDK')
if node_replaced:
    if not (args.runtime_source and args.builtin_binding and args.builtin_sha256):
        raise ValueError('A Node SDK upgrade needs its matching builtin loader and JS runtime')
    sdk = Path(args.node_distribution).resolve()
    assert sha(sdk / 'bin/node') == args.node_sha256
    header = (sdk / 'include/node/node_version.h').read_text()
    built_version = '.'.join(re.search(r'^#define NODE_' + part + r'_VERSION\s+(\d+)', header, re.M)[1]
                             for part in ('MAJOR', 'MINOR', 'PATCH'))
    assert built_version == pins['node']
    node_abi = re.search(r'^#define NODE_MODULE_VERSION (\d+)$', header, re.M)[1]
    binding = Path(args.builtin_binding).resolve()
    assert sha(binding) == args.builtin_sha256
    shutil.rmtree(runtime / 'node')
    copy(sdk, runtime / 'node')
    assert 'node/bin/node' in (runtime / 'bin/node').read_text(), 'Expected the Desktop Node launcher'
runtime_upgrade = None
if args.runtime_source:
    fresh = Path(args.runtime_source).resolve()
    assert read(fresh / 'node_modules/@deepseek-ai/dsh/package.json')['version'] == core
    # These ABI1 builds are deliberately retained at the versions recorded by
    # the verified base. Never copy native binaries from the build host.
    ports = {'koffi', 'node-pty', 'sharp', 'node-addon-require-builtin',
        '@deepseek-ai/node-addon-system-linux-loong64', '@vscode/ripgrep-linux-loong64'}
    if node_replaced:
        ports.remove('node-addon-require-builtin')
    def packages(root):
        paths = list(root.glob('*/package.json')) + list(root.glob('@*/*/package.json'))
        return {read(p)['name']: p.parent for p in paths}
    old_packages, new_packages = packages(runtime / 'node_modules'), packages(fresh / 'node_modules')
    assert all(name in old_packages for name in ports)
    speech = '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice'
    speech_originals = {'index.js': '286792bd82085586fbb0869aa32b3e3733425b4059a517465abed97dd710a15a',
        'worker.js': 'cf530352910d233d96eed917a7ff5ef8b64632491c3cd2ebfdc89377eb24a2ec'}
    speech_port = work / 'speech-port'
    copy(old_packages[speech], speech_port)
    for name, expected in speech_originals.items():
        assert sha(new_packages[speech] / 'lib' / name) == expected, 'Rebase the offline LoongArch speech port'
    if core in ('0.3.0-alpha.1', '0.3.0-rc.2', '0.4.0-alpha.1', '0.4.1-alpha.1'):
        wasm = '@deepseek-ai/libreoffice-kit-wasm'
        wasm_archive = Path(args.office_wasm or '').resolve()
        assert wasm_archive.is_file() and sha(wasm_archive) == 'ca6f0dc6189c2f8a9bf6cc489a04a4ee547b7b747fa0739d2d651e843137301a', 'Expected the verified libreoffice-kit-wasm 0.2.4 archive'
        with tarfile.open(wasm_archive) as bundle:
            assert all(m.name.startswith('package/') and '..' not in Path(m.name).parts and (m.isdir() or m.isfile()) for m in bundle)
            for member in bundle:
                target = work / 'office-wasm' / member.name
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with target.open('xb') as out:
                        shutil.copyfileobj(bundle.extractfile(member), out)
        new_packages[wasm] = work / 'office-wasm/package'
        assert wasm in new_packages and read(new_packages[wasm] / 'package.json')['version'] == '0.2.4', 'Supply the portable 0.2.4 Office engine for LoongArch'
        # Remove superseded Harness JS packages only when the new graph no longer ships them.
        for name, directory in old_packages.items():
            if name.startswith('@deepseek-ai/dsh-') and name not in ports and name not in new_packages:
                shutil.rmtree(directory)
    installed = []
    for name, directory in new_packages.items():
        # There is no LoongArch Computer Use provider. Exclude native helpers built for the packaging host.
        if name in ports or name in {'@deepseek-ai/dsh-cua-windows', '@deepseek-ai/dsh-cua-macos'}:
            continue
        metadata = read(directory / 'package.json')
        def accepts(values, target):
            return not values or target not in [v[1:] for v in values if v.startswith('!')] and (not any(not v.startswith('!') for v in values) or target in values)
        if not accepts(metadata.get('os'), 'linux') or not accepts(metadata.get('cpu'), 'loong64'):
            continue
        if name == '@deepseek-ai/dsh-cua-animations':
            target = work / 'cua-animations'
            copy(directory, target)
            if (target / 'native/bin').exists(): shutil.rmtree(target / 'native/bin')
            directory = target
        # The Office package publishes frame-forwarding addons for macOS and Windows.
        # On Linux its supported frontend is the optional WASM package.
        if name == '@deepseek-ai/libreoffice-kit':
            directory_copy = work / 'libreoffice-kit'
            copy(directory, directory_copy)
            prebuilds = directory_copy / 'frame-forwarding/prebuilds'
            if prebuilds.exists():
                for platform in ('darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64'):
                    if (prebuilds / platform).is_dir(): shutil.rmtree(prebuilds / platform)
            directory = directory_copy
        for path in directory.rglob('*'):
            if path.is_file():
                with path.open('rb') as f: header = f.read(4)
                assert header[:2] != b'MZ' and header not in [b'\x7fELF', *[bytes.fromhex(x) for x in ['cffaedfe', 'feedfacf', 'cafebabe']]], 'Unreviewed host-native file: ' + str(path)
        target = runtime / 'node_modules' / name
        if target.is_symlink(): target.unlink()
        elif target.exists(): shutil.rmtree(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        copy(directory, target)
        installed.append({'name': name, 'version': metadata['version']})
    if node_replaced:
        builtin = runtime / 'node_modules/node-addon-require-builtin'
        builtin_target = builtin / 'build/nodeabi' / f'node-v{node_abi}-linux-loong64-gnu/require_builtin.node'
        builtin_target.parent.mkdir(parents=True)
        shutil.copy2(binding, builtin_target)
    target_speech = runtime / 'node_modules' / speech
    for name in speech_originals: shutil.copy2(speech_port / 'lib' / name, target_speech / 'lib' / name)
    assert sha(speech_port / 'runtime/assets.json') == sha(target_speech / 'runtime/assets.json')
    shutil.rmtree(target_speech / 'runtime')
    copy(speech_port / 'runtime', target_speech / 'runtime')
    for name in ['app', 'plugins']:
        shutil.rmtree(runtime / name)
        copy(fresh / name, runtime / name)
    metadata = read(fresh / 'package.json')
    metadata.setdefault('overrides', {}).update({'koffi': read(old_packages['koffi'] / 'package.json')['version'], 'sharp': read(old_packages['sharp'] / 'package.json')['version']})
    save(runtime / 'package.json', metadata)
    runtime_upgrade = {'core': core, 'copiedPackages': installed,
        'retainedNativePackages': {name: read(old_packages[name] / 'package.json')['version'] for name in sorted(ports)},
        'offlineSpeechPortPreserved': True}
else:
    assert read(runtime / 'node_modules/@deepseek-ai/dsh/package.json')['version'] == core, 'A core upgrade requires --runtime-source'
shutil.rmtree(app / 'dist')
copy(source / 'dist', app / 'dist')
for path in [app / 'dist', *(app / 'dist').rglob('*')]:
    assert not path.is_symlink()
    path.chmod(0o755 if path.is_dir() or path.stat().st_mode & 0o111 else 0o644)
package = read(app / 'package.json'); package['version'] = version; save(app / 'package.json', package)
for name in ['README.md', 'README.en.md']:
    shutil.copy2(source / name, app / name)
    (app / name).chmod(0o644)
for directory in ['app', 'node_modules/dsh-desktop-surface']:
    patch = source / '.runtime' / directory / 'desktop.patch.yml'
    assert patch.read_text().count('id: ui-cua') == 1 and './cua-x11.mjs' in patch.read_text()
    shutil.copy2(patch, runtime / directory / 'desktop.patch.yml')
    for name in ['index.ts', 'legacy-settings.ts', 'browser-use.ts', 'task-notifications.ts', 'cua-x11.mjs', 'cua-x11.py']:
        target = runtime / directory / name
        shutil.copy2(source / 'dist/runtime' / name, target); target.chmod(0o644)
for name in ['legacy-settings.js', 'browser-use.js', 'task-notifications.js']:
    compiled = runtime / 'node_modules/dsh-desktop-surface' / name
    shutil.copy2(source / '.runtime/node_modules/dsh-desktop-surface' / name, compiled); compiled.chmod(0o644)
if base_version not in ('0.1.65-1', '0.1.66-1', '0.1.68-1', '0.1.70-1') or args.runtime_source:
    subprocess.run([sys.executable, str(source / 'scripts/kylin/cua-platform.py'), str(runtime)], check=True)
if core in ('0.3.0-rc.2', '0.4.0-alpha.1', '0.4.1-alpha.1'):
    if base_version not in ('0.1.66-1', '0.1.68-1', '0.1.70-1') or args.runtime_source:
        subprocess.run(['node', str(source / 'scripts/kylin/ptc-compat.mjs'), str(runtime)], check=True)
    subprocess.run(['node', str(source / 'scripts/kylin/voice-input.mjs'), str(runtime)], check=True)
for relative, mode in [('usr/bin/dsh-browser-cdp', 0o755), ('usr/share/applications/dsh-browser-cdp.desktop', 0o644)]:
    target = stage / relative
    shutil.copy2(source / 'scripts/kylin' / target.name, target); target.chmod(mode)
subprocess.run(['/bin/sh', '-n', str(stage / 'usr/bin/dsh-browser-cdp')], check=True)
doc = stage / 'usr/share/doc/dsh-desktop/README.Browser-Use'
shutil.copy2(source / 'docs/KYLIN_BROWSER_USE.md', doc); doc.chmod(0o644)
meta = read(runtime / 'runtime.json')
meta.update(desktopVersion=version, desktopPackageVersion=version + '-1', dsh=core)
if node_replaced:
    meta.update(node=pins['node'], nodeCompatibility='Old-world ABI1 build meeting the upstream engine requirement on glibc 2.28.')
save(runtime / 'runtime.json', meta)
build = read(runtime / 'kylin-build.json')
build.update(app=version, dsh=core, debianVersion=version + '-1', sourceCommit=args.source_commit,
    builtAt=datetime.datetime.now(datetime.timezone.utc).isoformat(), basePackageSha256=sha(archive),
    computerUse='DSH CUA with Kylin X11 provider, foreground actions and session consent',
    browserUse='Exclusive official CDP attach on loopback 127.0.0.1:9222 with native LBrowser discovery',
    taskNotifications='Completed/interrupted task notifications; LauncherEntry count plus red numeric window/tray icon for UKUI',
    inheritedValidation={'baseVersion': base_version, 'checks': build.get('currentValidation')},
    currentValidation={'compiledTargets': build_targets['targets'], 'physicalKylinGuiTested': False})
if node_replaced:
    build.update(node=pins['node'], nodeSha256=args.node_sha256, upstreamMinimumNode=pins['node'], nodeRequirementException=False)
    build['hostDependencyFix'].update(version=read(builtin / 'package.json')['version'],
        node=pins['node'], abi='node-v' + node_abi, nativeSha256=args.builtin_sha256,
        nativeSourceArchiveSha256='8a8d738ec4601ef362cb011f13b39568abd8d26d174cf60eee17261ed91f725f')
if runtime_upgrade: build['runtimeUpgrade'] = runtime_upgrade
save(runtime / 'kylin-build.json', build)
notes = stage / 'usr/share/doc/dsh-desktop/README.Kylin'
notes.write_text('DSH Desktop ' + version + ' / core ' + core + ' / Kylin V10 old-world ABI1\n\n'
    f"Browser Use: see README.Browser-Use. Electron {build['electron']}, Node {build['node']}, Python {build['python']}.\n"
    'Computer Use: enable in Plugins on an unlocked local X11 desktop. Physical input requires session approval.\n'
    'Background tasks notify on completion or unexpected interruption. Deliberate Stop is silent.\n'
    'Unread session counts use LauncherEntry plus a red numeric window/tray icon for UKUI.\n'
    'No user extensions are preinstalled; existing user profiles/plugins are preserved.\n'
    'Physical Kylin/LBrowser GUI has not been tested for this package.\n')
assert read(runtime / 'node_modules/@deepseek-ai/dsh/package.json')['version'] == core
assert read(runtime / 'local-plugins/package.json') == {'private': True}
assert [p.name for p in (runtime / 'local-plugins').iterdir()] == ['package.json']
assert not any((runtime / 'plugins').iterdir()), 'Unexpected bundled user plugin'
for name in ['dsh-p2p-collab', 'dsh-side-chat', 'dsh-univer-office', 'dsh-whale-widget', 'rea-mcp']:
    assert not (runtime / 'node_modules' / name).exists() and not (runtime / 'plugins' / name).exists(), name
for name in read(runtime / 'package.json')['dependencies']:
    assert read(runtime / 'node_modules' / name / 'package.json')['name'] == name, name

# The LoongArch SDK, its old-world native addons and the portable Office engine remain available offline.
if core in ('0.3.0-alpha.1', '0.3.0-rc.2', '0.4.0-alpha.1', '0.4.1-alpha.1'):
    # Liftoff on the old-world Node build fails inside LibreOfficeKit initialization.
    # TurboFan converts the same document, but cold compilation needs a longer timeout.
    launcher = runtime / 'bin/node'
    command = 'exec "$dsh_runtime_root/node/bin/node" --experimental-strip-types --expose-internals "$@"'
    original = launcher.read_text()
    patched_command = command.replace('--experimental-strip-types', '--no-liftoff --experimental-strip-types')
    if base_version in ('0.1.64-1', '0.1.65-1', '0.1.66-1', '0.1.68-1', '0.1.70-1'):
        assert original.count(patched_command) == 1
    else:
        assert original.count(command) == 1, 'Review the Kylin Node launcher before changing its WASM flags'
        launcher.write_text(original.replace(command, patched_command))
    subprocess.run(['/bin/sh', '-n', str(launcher)], check=True)
    office_service = runtime / 'node_modules/@deepseek-ai/dsh-office-kit/lib/index.js'
    if base_version in ('0.1.64-1', '0.1.65-1', '0.1.66-1', '0.1.68-1', '0.1.70-1') and not args.runtime_source:
        assert sha(office_service) == '4d2ad234b228cade4f073243f25cc457981ae9a06f54bb06c38c876db6377b15'
    else:
        expected = ('f97ae14924d04dee382ae7c30d2767f352b3b70b328e37e2a67184f24529aa3c' if core == '0.4.1-alpha.1'
                    else '5b1b64f5f362134046eed99e051b69aab0c92a0e97407c679487a8edb5aec195')
        assert sha(office_service) == expected, 'Review the upstream Office timeout'
        default_timeout = 'timeoutMs: z.natural().min(1).max(2147483647).default(6e4)'
        service = office_service.read_text()
        assert service.count(default_timeout) == 1
        office_service.write_text(service.replace(default_timeout, default_timeout.replace('6e4', '3e5')))
    build['officeWasm'] = {'nodeFlag': '--no-liftoff', 'defaultTimeoutMs': 300000}
    removed_bytes = 0
    for path in runtime.rglob('*.map'):
        if path.is_file() and re.search(r'\.(?:[cm]?[jt]sx?|css)\.map$', path.name):
            removed_bytes += path.stat().st_size
            path.unlink()
    account = runtime / 'node_modules/@deepseek-ai/dsh-client-ui-settings-account'
    client = (account / 'lib/client.js').read_text()
    for path in (account / 'src/client/assets').glob('*'):
        matches = [p for p in (account / 'lib/assets').glob(path.stem + '-*' + path.suffix)
                   if p.name in client and re.fullmatch(r'[a-f0-9]+', p.stem[len(path.stem)+1:])]
        if len(matches) == 1 and path.read_bytes() == matches[0].read_bytes():
            removed_bytes += path.stat().st_size
            path.unlink()
    build['removedSourceMapAndDuplicateAssetBytes'] = removed_bytes
    save(runtime / 'kylin-build.json', build)

# The package installs as root. A private checkout must not make the Desktop
# host or its remote modules unreadable to the logged-in Kylin user.
for directory in [runtime / 'app', runtime / 'node_modules/dsh-desktop-surface']:
    for path in [directory, *directory.rglob('*')]:
        assert not path.is_symlink()
        path.chmod(0o755 if path.is_dir() or path.stat().st_mode & 0o111 else 0o644)

files, links, native, md5 = [], [], [], []
for path in stage.rglob('*'):
    rel = path.relative_to(stage).as_posix()
    if path.is_symlink():
        assert path.resolve().exists() and stage in path.resolve().parents
        links.append({'path': rel, 'target': os.readlink(path)}); continue
    if not rel.startswith('DEBIAN/'):
        required = 0o005 if path.is_dir() else 0o004
        assert path.stat().st_mode & required == required, 'Not accessible to a desktop user: ' + rel
    if not path.is_file(): continue
    with path.open('rb') as f: header = f.read(64)
    if header[:4] == b'\x7fELF':
        assert header[4:6] == b'\x02\x01' and struct.unpack_from('<H', header, 18)[0] == 258
        assert struct.unpack_from('<I', header, 48)[0] == 3, rel
        if node_replaced and path == runtime / 'node/bin/node':
            assert sha(path) == args.node_sha256
        elif node_replaced and path == builtin_target:
            assert sha(path) == args.builtin_sha256
        else:
            assert sha(path) == sha(base / rel), 'Native binary changed: ' + rel
        native.append({'path': rel, 'sha256': sha(path), 'machine': 258, 'flags': '0x3'})
    else:
        assert header[:2] != b'MZ' and header[:4] not in [bytes.fromhex(x) for x in ['cffaedfe', 'feedfacf', 'cafebabe']], rel
    if rel.startswith('DEBIAN/'): continue
    files.append({'path': rel, 'bytes': path.stat().st_size, 'mode': stat.S_IMODE(path.stat().st_mode), 'sha256': sha(path)})
    md5.append(hashlib.md5(path.read_bytes()).hexdigest() + '  ' + rel)
assert len(native) == 92
control = stage / 'DEBIAN/control'
text = re.sub(r'^Version:.*$', 'Version: ' + version + '-1', control.read_text(), flags=re.M)
text = re.sub(r'^Installed-Size:.*$', 'Installed-Size: ' + str(math.ceil(sum(f['bytes'] for f in files) / 1024)), text, flags=re.M)
control.write_text(text)
(stage / 'DEBIAN/md5sums').write_text('\n'.join(sorted(md5)) + '\n')
output.mkdir(parents=True)
installer = output / ('DSH-Desktop-' + version + '-Kylin-V10-loongarch64.deb')
partial = installer.with_suffix('.deb.part')
subprocess.run(['dpkg-deb', '--root-owner-group', '--build', str(stage), str(partial)], check=True)
subprocess.run(['dpkg-deb', '-x', str(partial), str(verify)], check=True)
for row in files:
    path = verify / row['path']
    assert not path.is_symlink() and path.stat().st_size == row['bytes'] and sha(path) == row['sha256'] and stat.S_IMODE(path.stat().st_mode) == row['mode'], row['path']
assert {p.relative_to(verify).as_posix() for p in verify.rglob('*') if p.is_file() and not p.is_symlink()} == {r['path'] for r in files}
for row in links: assert os.readlink(verify / row['path']) == row['target']
assert subprocess.check_output(['dpkg-deb', '-f', str(partial), 'Version'], text=True).strip() == version + '-1'
partial.rename(installer)
result = {**build, 'installer': str(installer), 'sha256': sha(installer), 'bytes': installer.stat().st_size,
    'archiveVerified': True, 'nativeElfFiles': len(native), 'allNativeFilesUnchangedFromBase': not node_replaced,
    'fileCount': len(files), 'anonymousManifestVerified': True, 'preinstalledUserPlugins': [], 'signed': False}
save(output / 'artifact.json', result); save(output / 'elf-audit.json', native)
save(work / 'payload-manifest.json', files); save(work / 'symlinks.json', links)
shutil.copy2(doc, output / 'BROWSER-USE.md')
(output / 'SHA256SUMS.txt').write_text(result['sha256'] + '  ' + installer.name + '\n')
print(json.dumps(result, ensure_ascii=False, indent=2))
