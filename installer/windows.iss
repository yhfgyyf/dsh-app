#ifndef AppVersion
  #error AppVersion must be provided
#endif
#ifndef SourceDir
  #error SourceDir must be provided
#endif
#ifndef OutputDir
  #error OutputDir must be provided
#endif
#ifndef NodeSHA256
  #error NodeSHA256 must be provided
#endif
#define NodePath "resources\runtime\bin\node.exe"

[Setup]
AppId=io.dsh.desktop
AppName=DSH Desktop
AppVersion={#AppVersion}
AppPublisher=yhfgyyf
AppPublisherURL=https://github.com/yhfgyyf/dsh-app
AppSupportURL=https://github.com/yhfgyyf/dsh-app/issues
DefaultDirName={localappdata}\Programs\DSH Desktop
DefaultGroupName=DSH Desktop
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
OutputDir={#OutputDir}
OutputBaseFilename=DSH-Desktop-{#AppVersion}-Windows-x64-Setup
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\DSH Desktop.exe
CloseApplications=yes
SetupLogging=yes
SetupIconFile=..\assets\icon.ico

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; Old desktop adapters are absent from the new payload. An overlay install would leave them behind.
Type: files; Name: "{app}\resources\runtime\app\computer-use.ts"
Type: files; Name: "{app}\resources\runtime\node_modules\dsh-desktop-surface\computer-use.ts"
Type: files; Name: "{app}\resources\runtime\node_modules\dsh-desktop-surface\computer-use.js"
Type: filesandordirs; Name: "{app}\resources\runtime\computer-use"; Check: BundledLegacyComputerUse

[Files]
Source: "{#SourceDir}\{#NodePath}"; DestDir: "{app}\resources\runtime\bin"; Flags: ignoreversion; Check: InstallNode
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "\{#NodePath}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\DSH Desktop"; Filename: "{app}\DSH Desktop.exe"; AppUserModelID: "io.dsh.desktop"
Name: "{autodesktop}\DSH Desktop"; Filename: "{app}\DSH Desktop.exe"; AppUserModelID: "io.dsh.desktop"; Tasks: desktopicon

[Run]
Filename: "{app}\DSH Desktop.exe"; Description: "{cm:LaunchProgram,DSH Desktop}"; Flags: nowait postinstall skipifsilent

[Code]
function BundledLegacyComputerUse: Boolean;
var
  Manifest: String;
begin
  { Match the private Desktop SDK manifest for trycua 0.25.0. Leave unrecognized directories alone. }
  Manifest := ExpandConstant('{app}\resources\runtime\computer-use\package.json');
  Result := FileExists(Manifest);
  if Result then
    Result := CompareText(GetSHA256OfFile(Manifest), '163d34bb112b357828f4a489d977e413e2bbbe5d5577bec18baa33436b2a76ec') = 0;
end;

function InstallNode: Boolean;
var
  Path: String;
begin
  Path := ExpandConstant('{app}\{#NodePath}');
  Result := True;
  if FileExists(Path) then
    Result := CompareText(GetSHA256OfFile(Path), '{#NodeSHA256}') <> 0;
  if not Result then
    Log('Reusing verified node.exe: ' + Path);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Path: String;
  Probe: TFileStream;
begin
  Result := '';
  Path := ExpandConstant('{app}\{#NodePath}');
  if not FileExists(Path) then Exit;
  try
    if not InstallNode then Exit;
    { Open the existing file for read/write without truncating it. }
    Probe := TFileStream.Create(Path, $0042);  { fmOpenReadWrite or fmShareDenyNone }
    Probe.Free;
  except
    Log('Node preflight failed: ' + GetExceptionMessage);
    Result := 'Cannot update ' + Path + #13#10 +
      'Save your work and quit DSH Desktop from the tray. Close programs using this copy of Node.js, ' +
      'check your installation folder permissions, then retry.';
  end;
end;
