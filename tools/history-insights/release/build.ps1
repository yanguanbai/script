# 打发行包：一个双击就能装的 Setup.exe + 一个解压即用的便携 zip。
# 用法（在仓库根目录）：powershell -ExecutionPolicy Bypass -File tools\history-insights\release\build.ps1
param(
  [switch]$SkipNode,
  [string]$Version = ''
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$stage = Join-Path $here '.stage'
$dist = Join-Path $here 'dist'
$payloadZip = Join-Path $stage 'payload.zip'

# 版本号只认 version.mjs，别在打包脚本里再写一份，否则 exe、version.txt、页面显示会各说各话
if (-not $Version) {
  $versionFile = Join-Path $root 'version.mjs'
  if (-not (Test-Path $versionFile)) { throw '找不到 version.mjs' }
  $matched = [regex]::Match((Get-Content $versionFile -Raw), "VERSION\s*=\s*'([^']+)'")
  if (-not $matched.Success) { throw 'version.mjs 里没有 VERSION 定义' }
  $Version = $matched.Groups[1].Value
}
Write-Host ('版本：' + $Version)

Write-Host '1/5 生成单文件网页'
Push-Location $root
node build-standalone.mjs | Out-Null
Pop-Location

Write-Host '2/5 收集程序文件'
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force (Join-Path $stage 'app') | Out-Null
New-Item -ItemType Directory -Force (Join-Path $stage 'app\server') | Out-Null
New-Item -ItemType Directory -Force $dist | Out-Null

Copy-Item (Join-Path $root '观看报告.html') (Join-Path $stage 'app\观看报告.html')
# 页面与服务端文件清单：静态页面写死，脚本模块从两个入口递归解析相对 import 自动收集。
# 漏一个的表现分两种：服务端起不来（ERR_MODULE_NOT_FOUND），或 worker 起不来——页面永远停在
# "正在本机读取文件"且不报错。所以这里既递归收集，也在打包前按同样的图做一次自检。
$serverFiles = @('index.html', 'observatory.css', 'README.md')
$entries = @('server.mjs', 'app.js', 'worker.js', 'exporter.mjs', 'version.mjs', 'analytics.mjs')
$queue = [System.Collections.Generic.Queue[string]]::new()
foreach ($entry in $entries) { $queue.Enqueue($entry) }
$resolved = [System.Collections.Generic.HashSet[string]]::new()
while ($queue.Count -gt 0) {
  $name = $queue.Dequeue()
  if (-not $resolved.Add($name)) { continue }
  $file = Join-Path $root $name
  if (-not (Test-Path $file)) { throw ('打包缺少入口文件：' + $name) }
  $serverFiles += $name
  $text = [System.IO.File]::ReadAllText($file)
  # 同一目录内的相对导入：./xxx.mjs、./xxx.js（vendor 目录整体复制，单独处理）
  foreach ($match in [regex]::Matches($text, "from\s+'\./([A-Za-z0-9_.-]+\.(?:mjs|js))'")) {
    $queue.Enqueue($match.Groups[1].Value)
  }
  foreach ($match in [regex]::Matches($text, "from\s+'\./vendor/([A-Za-z0-9_.-]+)'")) {
    $queue.Enqueue('vendor\' + $match.Groups[1].Value)
  }
}
foreach ($name in $serverFiles) {
  $file = Join-Path $root $name
  if (-not (Test-Path $file)) { throw ('打包缺少文件：' + $name) }
  $targetDir = Join-Path $stage 'app\server'
  if ($name.StartsWith('vendor\')) {
    $targetDir = Join-Path $targetDir 'vendor'
    New-Item -ItemType Directory -Force $targetDir | Out-Null
    $name = $name.Substring(7)
  }
  Copy-Item $file $targetDir -Force
}
# 平台元数据不随包走：data/tag-cache.json、platform-meta.json 都带着观看过的 BV 号，
# 混进发行包等于把它们推到远端。运行期从用户数据目录（%APPDATA%\HistoryInsights\data）读取，
# 升级覆盖安装只动 app 目录，不会碰这份数据。
# vendor 目录整体带上（含许可证文本）；上面按 import 图的收集已经把用到的模块放进去了。
New-Item -ItemType Directory -Force (Join-Path $stage 'app\server\vendor') | Out-Null
Copy-Item (Join-Path $root 'vendor\*') (Join-Path $stage 'app\server\vendor') -Recurse -Force
# PowerShell 脚本统一以 UTF-8（含 BOM）写出。Windows PowerShell 5.1 读取无 BOM 的 UTF-8
# 文件时按系统 ANSI 代码页解码，脚本中的中文内容会被破坏，进而导致整份脚本解析失败。
foreach ($name in 'install.ps1', 'launch.ps1', 'uninstall.ps1') {
  $source = Join-Path $here "payload\$name"
  $target = Join-Path $stage $name
  $text = [System.IO.File]::ReadAllText($source)
  [System.IO.File]::WriteAllText($target, $text, (New-Object System.Text.UTF8Encoding($true)))
}
Copy-Item (Join-Path $here 'payload\许可说明.txt') $stage
# 快捷方式图标：从 assets 里的 512 底图现场生成多尺寸 ico，避免仓库里存二进制大文件
powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'build-icons.ps1') | Out-Null
Copy-Item (Join-Path $here 'payload\history-insights-dark.ico') $stage
Copy-Item (Join-Path $here 'payload\history-insights-light.ico') $stage

if (-not $SkipNode) {
  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  if ($nodeExe) {
    New-Item -ItemType Directory -Force (Join-Path $stage 'node') | Out-Null
    Copy-Item $nodeExe (Join-Path $stage 'node\node.exe')
    Write-Host ('   内置 Node.js：' + [Math]::Round((Get-Item $nodeExe).Length / 1MB, 1) + ' MB')
  } else {
    Write-Host '   没找到 node.exe，导出功能将依赖用户自己安装 Node.js'
  }
}

Write-Host '3/5 打包 payload.zip'
# 装包自检：app\server 里每个模块的相对 import 都必须能在包内解析。
# 服务端缺文件表现为启动即崩，worker 侧缺文件表现为页面无声卡死，两种都要在打包时挡掉。
$missing = @()
$checkQueue = [System.Collections.Generic.Queue[string]]::new()
foreach ($entry in $entries) { $checkQueue.Enqueue($entry) }
$checked = [System.Collections.Generic.HashSet[string]]::new()
while ($checkQueue.Count -gt 0) {
  $name = $checkQueue.Dequeue()
  if (-not $checked.Add($name)) { continue }
  $file = Join-Path (Join-Path $stage 'app\server') $name
  if (-not (Test-Path $file)) { $missing += $name; continue }
  $text = [System.IO.File]::ReadAllText($file)
  foreach ($match in [regex]::Matches($text, "from\s+'\./([A-Za-z0-9_.-]+\.(?:mjs|js))'")) {
    $checkQueue.Enqueue($match.Groups[1].Value)
  }
  foreach ($match in [regex]::Matches($text, "from\s+'\./vendor/([A-Za-z0-9_.-]+)'")) {
    $checkQueue.Enqueue('vendor\' + $match.Groups[1].Value)
  }
}
if ($missing.Count -gt 0) { throw ('打包缺少模块：' + (($missing | Sort-Object -Unique) -join '、')) }
# 便携包也要能一键用：根上放一个 ASCII 的启动脚本，网页顺带改名成 report.html
$bundleHtml = Join-Path $stage 'app\观看报告.html'
if (Test-Path $bundleHtml) { Copy-Item $bundleHtml (Join-Path $stage 'app\report.html') -Force }
$launchCmd = @'
@echo off
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0launch.ps1"
'@
[IO.File]::WriteAllText((Join-Path $stage '打开报告.cmd'), $launchCmd, (New-Object System.Text.ASCIIEncoding))

Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $payloadZip -CompressionLevel Optimal

Write-Host '4/5 生成安装入口'
$installCmd = @"
@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "`$z = Join-Path `$env:TEMP ('HistoryInsights-Setup-' + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Force -Path `$z | Out-Null; Expand-Archive -Path 'payload.zip' -DestinationPath `$z -Force; try { & (Join-Path `$z 'install.ps1') -Source `$z -Version '$Version' } finally { Remove-Item -Recurse -Force `$z -ErrorAction SilentlyContinue }"
"@
[IO.File]::WriteAllText((Join-Path $stage 'install.cmd'), $installCmd, (New-Object System.Text.ASCIIEncoding))

$sed = @"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=0
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=$dist\HistoryInsights-Setup.exe
FriendlyName=History Insights $Version
AppLaunched=install.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
SourceFiles=SourceFiles

[Strings]
FILE0="payload.zip"
FILE1="install.cmd"

[SourceFiles]
SourceFiles0=$stage\

[SourceFiles0]
%FILE0%=
%FILE1%=
"@
[IO.File]::WriteAllText((Join-Path $stage 'setup.sed'), $sed, (New-Object System.Text.ASCIIEncoding))

Write-Host '5/5 生成 Setup.exe'
Remove-Item (Join-Path $dist 'HistoryInsights-Setup.exe') -Force -ErrorAction SilentlyContinue
Start-Process 'C:\Windows\System32\iexpress.exe' -ArgumentList "/N /Q $(Join-Path $stage 'setup.sed')" -Wait -WindowStyle Hidden
Copy-Item $payloadZip (Join-Path $dist "HistoryInsights-$Version-portable.zip") -Force

$exe = Get-Item (Join-Path $dist 'HistoryInsights-Setup.exe') -ErrorAction SilentlyContinue
if (-not $exe) { throw '安装包生成失败' }
Write-Host ('完成：' + $exe.FullName + '（' + [Math]::Round($exe.Length / 1MB, 1) + ' MB）')
Write-Host ('便携包：' + (Join-Path $dist "HistoryInsights-$Version-portable.zip"))

