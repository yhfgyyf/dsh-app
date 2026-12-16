$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$artifact = Get-Content (Join-Path $root 'release/latest-windows.json') -Raw | ConvertFrom-Json
$data = Join-Path $root ('.test-data/installer-' + [guid]::NewGuid().ToString())
$install = Join-Path $data 'Install With Spaces'
$config = Join-Path $data 'user-home'
New-Item -ItemType Directory -Path $config -Force | Out-Null
$sentinel = Join-Path $config 'keep-on-uninstall.txt'
Set-Content -Path $sentinel -Value 'DSH user data must survive uninstall'
$installLog = Join-Path $data 'install.log'
$exe = Join-Path $install 'DSH Desktop.exe'
$node = Join-Path $install 'resources/runtime/bin/node.exe'

# Exercise direct Setup without letting Restart Manager close the test processes.
function Invoke-DirectSetup([string]$log) {
  $setup = Start-Process -FilePath $artifact.installer -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS', ('/DIR="' + $install + '"'), ('/LOG="' + $log + '"')) -Wait -PassThru
  return $setup.ExitCode
}

New-Item -ItemType Directory -Path (Split-Path $node) -Force | Out-Null
Set-Content -LiteralPath $node -Value 'different runtime'
$lock = [IO.File]::Open($node, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
  $blocked = Invoke-DirectSetup (Join-Path $data 'locked-different.log')
} finally { $lock.Dispose() }
if ($blocked -ne 7 -or (Test-Path $exe)) { throw "Locked different Node should stop before extraction (exit $blocked)" }
# The regular install must replace the different file once the handle is released.
$setup = Start-Process -FilePath $artifact.installer -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/DIR="' + $install + '"'), ('/LOG="' + $installLog + '"')) -Wait -PassThru
if ($setup.ExitCode -ne 0) {
  if (Test-Path $installLog) {
    Select-String -Path $installLog -Pattern 'Exception|Error[ :]|aborted|failed:' -Context 2,4 | Select-Object -Last 8 | Out-String | Write-Output
    Get-Content $installLog -Tail 20 | Write-Output
  }
  throw "Installer failed: $($setup.ExitCode)"
}
if (!(Test-Path $exe) -or !(Test-Path $node)) { throw 'Installed binaries are missing' }
# Recreate the private SDK manifest shipped through Desktop 0.1.63 before overlaying Setup.
$legacy = Join-Path $install 'resources/runtime/computer-use'
New-Item -ItemType Directory -Path (Join-Path $legacy 'bin') -Force | Out-Null
Set-Content -LiteralPath (Join-Path $legacy 'bin/cua-driver.exe') -Value 'retired SDK fixture'
$legacyPackage = @'
{
  "name": "dsh-desktop-computer-use-runtime",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "dependencies": {
    "@trycua/cua-driver": "0.25.0"
  }
}
'@
[IO.File]::WriteAllText((Join-Path $legacy 'package.json'), ($legacyPackage.Replace("`r", '') + "`n"), [Text.Encoding]::ASCII)
$retryLog = Join-Path $data 'locked-identical.log'
$linger = Start-Process -FilePath $node -ArgumentList @('-e', 'setInterval(()=>{},1000)') -WindowStyle Hidden -PassThru
try {
  $retry = Invoke-DirectSetup $retryLog
  if ($retry -ne 0 -or $linger.HasExited -or !(Select-String -LiteralPath $retryLog -SimpleMatch 'Reusing verified node.exe' -Quiet)) {
    throw "Direct reinstall did not preserve the running identical Node (exit $retry)"
  }
} finally {
  if (!$linger.HasExited) { $linger.Kill(); $linger.WaitForExit() }
}
if (Test-Path $legacy) { throw 'Overlay installation left the retired Computer Use SDK behind' }
$shortcut = Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/DSH Desktop/DSH Desktop.lnk'
$shortcutItem = (New-Object -ComObject Shell.Application).NameSpace((Split-Path $shortcut)).ParseName((Split-Path $shortcut -Leaf))
if (!$shortcutItem -or $shortcutItem.ExtendedProperty('System.AppUserModel.ID') -ne 'io.dsh.desktop') { throw 'Installed shortcut lacks the task notification / overlay identity' }
& node (Join-Path $root 'scripts/verify-windows-runtime.ts') $install $artifact.app
if ($LASTEXITCODE -ne 0) { throw 'Installed runtime verification failed' }
$env:DSH_HOME = $config
$env:DSH_DESKTOP_CONFIG_HOME = $config
$env:DSH_DESKTOP_DATA_DIR = Join-Path $data 'desktop-state'
$env:DSH_TELEMETRY_DISABLED = '1'
& node (Join-Path $root 'scripts/test-windows-update.ts') $install $artifact.installer (Join-Path $data 'updates')
if ($LASTEXITCODE -ne 0) { throw 'Installed application update failed' }
& node (Join-Path $root 'scripts/verify-windows-runtime.ts') $install $artifact.app
if ($LASTEXITCODE -ne 0) { throw 'Updated runtime verification failed' }

$updateReport = Get-Content (Join-Path $data 'updates/report.json') -Raw | ConvertFrom-Json
$application = Get-Process -Id $updateReport.newPid
$corePid = $null
try {
  $deadline = (Get-Date).AddSeconds(60)
  do {
    Start-Sleep -Milliseconds 500
    $application.Refresh()
    if ($application.HasExited) { throw 'Installed application exited during startup' }
    $core = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($application.Id)" | Where-Object { $_.ExecutablePath -eq $node } | Select-Object -First 1
    if ($core) { $corePid = $core.ProcessId }
    $transport = Join-Path $env:DSH_DESKTOP_DATA_DIR 'core/desktop-transport.json'
    $ready = $corePid -and $application.MainWindowHandle -ne 0 -and (Test-Path $transport)
  } until ($ready -or (Get-Date) -gt $deadline)
  if (!$ready) { throw 'Installed application did not create its window and owned core' }
  $profileManifestPath = Join-Path $env:DSH_DESKTOP_DATA_DIR 'core/profiles/desktop/local-plugins/package.json'
  $profileManifest = Get-Content $profileManifestPath -Raw | ConvertFrom-Json -AsHashtable
  if ($profileManifest.Count -ne 1 -or $profileManifest['private'] -ne $true) { throw 'Installed active profile is missing its anonymous local-plugins manifest' }
  if (!$application.CloseMainWindow()) { throw 'Application window could not receive close request' }
  # Window close deliberately preserves the Host for phone connections.
  if ($application.WaitForExit(1000)) { throw 'Closing the window unexpectedly exited the background application' }
  if (!(Get-Process -Id $corePid -ErrorAction SilentlyContinue)) { throw 'Window close stopped the owned core' }
  $port = (Get-Content $transport -Raw | ConvertFrom-Json).port
  $response = Invoke-WebRequest -Uri "http://127.0.0.1:$port/" -NoProxy -SkipHttpErrorCheck -TimeoutSec 5
  if ($response.StatusCode -ne 401) { throw 'Background core no longer serves its protected transport' }
  # Reopening the installed executable restores the same window/Host, then use
  # the real menu's explicit Quit action instead of treating close as quit.
  Start-Process -FilePath $exe -Wait
  $deadline = (Get-Date).AddSeconds(10)
  do {
    $application.Refresh()
    if ($application.MainWindowHandle -eq 0) { Start-Sleep -Milliseconds 100 }
  } until ($application.MainWindowHandle -ne 0 -or (Get-Date) -gt $deadline)
  if ($application.MainWindowHandle -eq 0) { throw 'Reopening did not restore the background window' }
  & powershell.exe -NoProfile -NonInteractive -STA -File (Join-Path $PSScriptRoot 'quit-windows-test-app.ps1') -ApplicationId $application.Id
  if ($LASTEXITCODE -ne 0) { throw 'Application Quit menu could not be invoked' }
  if (!$application.WaitForExit(20000)) { throw 'Application did not exit after explicit Quit' }
  Start-Sleep -Milliseconds 500
  if (Get-Process -Id $corePid -ErrorAction SilentlyContinue) { throw 'Owned core survived application exit' }
} finally {
  if (!$application.HasExited) { Stop-Process -Id $application.Id -Force }
  if ($corePid -and (Get-Process -Id $corePid -ErrorAction SilentlyContinue)) { Stop-Process -Id $corePid -Force }
}
$uninstall = Start-Process -FilePath (Join-Path $install 'unins000.exe') -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') -Wait -PassThru
if ($uninstall.ExitCode -ne 0 -or (Test-Path $exe)) { throw 'Silent uninstall failed' }
if (!(Test-Path $sentinel)) { throw 'Uninstall removed user data' }
$report = @{ status = 'pass'; update = $updateReport; checks = @('silent per-user installation into a path with spaces', 'installed app.asar and complete runtime match package', 'installed external content-find window and preload match production build', 'installed runtime excludes dsh-p2p-collab and contains an anonymous local-plugins manifest', 'installed core version matches the pinned DSH version', 'restart icon completes an external update and retains a complete previous-app backup', 'updated app.asar and complete runtime match package', 'bundled Node runs without system Node', 'updated application automatically creates a native window and owned core', 'installed app initializes an anonymous local-plugins manifest in its active profile', 'closing the window preserves the app and protected Host transport', 'reopening restores the same application window', 'explicit Quit through the real application menu releases its core', 'silent uninstall preserves user data') }
$report.checks += 'installed Start Menu shortcut carries io.dsh.desktop notification / overlay identity'
$report.checks += 'direct setup stops before extraction on locked different Node, replaces it after release and reuses locked identical Node'
$report | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $root '.test-data/windows-installer-report.json')
$report | ConvertTo-Json -Depth 4 | Write-Output
