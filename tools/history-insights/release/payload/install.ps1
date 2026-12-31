# History Insights 安装脚本（由安装包调用，也可手动执行）
# 安装目标为用户目录，无需管理员权限；快捷方式、开始菜单项与卸载登记均位于当前用户范围。
# 覆盖安装等同于升级：先停止正在运行的服务、清理旧程序文件，再写入新版本；用户配置（备份目录）不做改动。
param(
  [string]$Source = $PSScriptRoot,
  [string]$Dir = '',
  [string]$Version = '2.1.1',
  [switch]$NoShortcut,
  [switch]$NoLaunch,
  [switch]$NoAsk
)

$ErrorActionPreference = 'Stop'
if ($env:HISTORY_INSIGHTS_DIR) { $Dir = $env:HISTORY_INSIGHTS_DIR }
if ($env:HISTORY_INSIGHTS_NO_SHORTCUT -eq '1') { $NoShortcut = $true }
if ($env:HISTORY_INSIGHTS_NO_LAUNCH -eq '1') { $NoLaunch = $true }
if ($env:HISTORY_INSIGHTS_NO_ASK -eq '1') { $NoAsk = $true }
if ($env:HISTORY_INSIGHTS_VERSION) { $Version = $env:HISTORY_INSIGHTS_VERSION }
$Defaults = Join-Path $env:LOCALAPPDATA 'Programs\HistoryInsights'

if (-not $Dir) {
  # 已存在安装记录时沿用原位置升级，不再询问，避免每次升级重复弹框
  $existing = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\HistoryInsights' -Name InstallLocation -ErrorAction SilentlyContinue).InstallLocation
  if (-not $existing -and (Test-Path (Join-Path $Defaults 'version.txt'))) { $existing = $Defaults }
  if ($existing -and (Test-Path $existing)) {
    $Dir = $existing
    Write-Host ('沿用上次的安装位置：' + $Dir)
  }
}

# 首次安装：由用户选择安装位置。直接确认默认目录即可安装；取消则不写入任何文件。
if (-not $Dir -and -not $NoAsk) {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    New-Item -ItemType Directory -Force $Defaults | Out-Null
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = '选一个放置位置：安装程序会在你选的文件夹里自动新建 HistoryInsights 子文件夹（文件夹不存在也会创建）；如果选的文件夹本身就叫 HistoryInsights，就直接装进去。想用默认位置，什么都不改直接点「确定」。'
    $dialog.SelectedPath = $Defaults
    $dialog.ShowNewFolderButton = $true
    $result = $dialog.ShowDialog()
    if ($result -ne [System.Windows.Forms.DialogResult]::OK) {
      Write-Host '已取消安装，没有写入任何文件。'
      exit 1
    }
    # 所选为父目录：在其下创建 HistoryInsights 子目录，避免文件直接散落到通用目录中。
    # 若所选目录本身名为 HistoryInsights，则直接作为安装目录。
    $picked = $dialog.SelectedPath.TrimEnd('\')
    if (-not (Test-Path $picked)) { New-Item -ItemType Directory -Force $picked | Out-Null }
    # 选择完成后明确提示最终安装路径，避免出现安装位置不明确的情况
    Add-Type -AssemblyName System.Windows.Forms
    if ([IO.Path]::GetFileName($picked) -eq 'HistoryInsights') {
      $Dir = $picked
      $note = '（这个文件夹本身就叫 HistoryInsights，直接装在里面。）'
    } else {
      $Dir = Join-Path $picked 'HistoryInsights'
      $note = '（你选的是「' + (Split-Path $picked -Leaf) + '」，程序会在它下面新建 HistoryInsights 子文件夹，所有文件都放进去。这个文件夹本来不存在也可以，会自动创建。）'
    }
    $answer = [System.Windows.Forms.MessageBox]::Show(
      ('将安装到：' + $Dir + "`n`n" + $note),
      '确认安装位置', [System.Windows.Forms.MessageBoxButtons]::OKCancel, [System.Windows.Forms.MessageBoxIcon]::Question)
    if ($answer -ne [System.Windows.Forms.DialogResult]::OK) {
      Write-Host '已取消安装，没有写入任何文件。'
      exit 1
    }
  } catch {
    Write-Host '无法弹出目录选择框，改用默认位置。'
  }
}

if (-not $Dir) { $Dir = $Defaults }
if ($Dir -eq $env:USERPROFILE -or $Dir -eq ($env:USERPROFILE + '\')) { throw '不能直接装到用户主目录，请换一个文件夹（例如「文档\HistoryInsights」）。' }

Write-Host '正在安装到' $Dir

# ---------- 升级：把旧版本收拾干净 ----------
$port = 4173
$oldVersion = ''
$versionFile = Join-Path $Dir 'version.txt'
if (Test-Path $versionFile) { $oldVersion = (Get-Content $versionFile -Raw).Trim() }

# 旧版本可能仍在后台运行并占用 server.mjs，先按监听端口定位进程并终止，否则文件被锁定会导致复制失败
$conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($conn) {
  foreach ($c in $conn) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 600
}

# 程序文件整体重建：旧版本可能残留 report.html、观看报告.html 等历史文件，必须清除
$appDir = Join-Path $Dir 'app'
if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force }

New-Item -ItemType Directory -Force $Dir | Out-Null
Copy-Item (Join-Path $Source 'app') $Dir -Recurse -Force
if (Test-Path (Join-Path $Source 'node')) {
  New-Item -ItemType Directory -Force (Join-Path $Dir 'node') | Out-Null
  Copy-Item (Join-Path $Source 'node\*') (Join-Path $Dir 'node') -Force -Recurse
}
foreach ($name in @('uninstall.ps1', 'launch.ps1', '许可说明.txt')) {
  if (Test-Path (Join-Path $Source $name)) { Copy-Item (Join-Path $Source $name) $Dir -Force }
}
foreach ($ico in @('history-insights-dark.ico', 'history-insights-light.ico')) {
  if (Test-Path (Join-Path $Source $ico)) { Copy-Item (Join-Path $Source $ico) $Dir -Force }
}
[IO.File]::WriteAllText($versionFile, $Version, (New-Object System.Text.UTF8Encoding($false)))

# 快捷方式图标按系统深浅色主题选择对应版本；快捷方式图标不会随主题实时切换，因此在安装时确定
$icoFile = Join-Path $Dir 'history-insights-dark.ico'
if (Test-Path (Join-Path $Dir 'history-insights-light.ico')) {
  $appsLight = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme -ErrorAction SilentlyContinue).AppsUseLightTheme
  if ($appsLight -eq 1) { $icoFile = Join-Path $Dir 'history-insights-light.ico' }
}

# ---------- 入口 ----------
# .cmd 内容与文件名必须保持 ASCII：cmd 按系统 ANSI 代码页读取批处理文件，
# UTF-8 中文会被错误解码导致路径失效并直接退出，表现为双击无响应。
# 网页文件在安装时更名为 report.html，仅供离线打开使用，正常入口统一经由本地服务。
$htmlSource = Join-Path $Dir 'app\观看报告.html'
$htmlPlain = Join-Path $Dir 'app\report.html'
if (Test-Path $htmlSource) { Move-Item $htmlSource $htmlPlain -Force }

$openCmd = @'
@echo off
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0launch.ps1"
'@
$exportCmd = @'
@echo off
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0launch.ps1"
'@
[IO.File]::WriteAllText((Join-Path $Dir '打开报告.cmd'), $openCmd, (New-Object System.Text.ASCIIEncoding))
[IO.File]::WriteAllText((Join-Path $Dir '导出长图与PDF.cmd'), $exportCmd, (New-Object System.Text.ASCIIEncoding))

if (-not $NoShortcut) {
  $shell = New-Object -ComObject WScript.Shell
  $desktop = [Environment]::GetFolderPath('Desktop')
  $menu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\History Insights'
  New-Item -ItemType Directory -Force $menu | Out-Null

  $link = $shell.CreateShortcut((Join-Path $desktop '观看报告.lnk'))
  $link.TargetPath = Join-Path $Dir '打开报告.cmd'
  $link.WorkingDirectory = $Dir
  $link.IconLocation = $icoFile
  $link.Description = 'History Insights：本地分析 B 站观看历史'
  $link.Save()

  $link2 = $shell.CreateShortcut((Join-Path $menu '观看报告.lnk'))
  $link2.TargetPath = Join-Path $Dir '打开报告.cmd'
  $link2.WorkingDirectory = $Dir
  $link2.IconLocation = $icoFile
  $link2.Save()

  $link3 = $shell.CreateShortcut((Join-Path $menu '导出长图与 PDF.lnk'))
  $link3.TargetPath = Join-Path $Dir '导出长图与PDF.cmd'
  $link3.WorkingDirectory = $Dir
  $link3.IconLocation = $icoFile
  $link3.Save()

  $link4 = $shell.CreateShortcut((Join-Path $menu '卸载 History Insights.lnk'))
  $link4.TargetPath = 'powershell.exe'
  $link4.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Dir 'uninstall.ps1') + '"'
  $link4.IconLocation = "$env:SystemRoot\System32\shell32.dll,31"
  $link4.Save()

  # 写入「设置 - 应用 - 已安装应用」条目，使用户可正常卸载
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\HistoryInsights'
  New-Item -Path $key -Force | Out-Null
  $sizeKb = [int](((Get-ChildItem $Dir -Recurse -File | Measure-Object Length -Sum).Sum) / 1KB)
  Set-ItemProperty $key DisplayName 'History Insights 观看报告'
  Set-ItemProperty $key Publisher 'History Insights'
  Set-ItemProperty $key DisplayVersion $Version
  Set-ItemProperty $key InstallLocation $Dir
  Set-ItemProperty $key DisplayIcon $icoFile
  Set-ItemProperty $key EstimatedSize $sizeKb -Type DWord
  Set-ItemProperty $key NoModify 1 -Type DWord
  Set-ItemProperty $key NoRepair 1 -Type DWord
  Set-ItemProperty $key UninstallString ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Dir 'uninstall.ps1') + '"')
  Set-ItemProperty $key QuietUninstallString ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Dir 'uninstall.ps1') + '" -Quiet')
}

if ($oldVersion -and $oldVersion -ne $Version) { Write-Host ('已从 ' + $oldVersion + ' 升级到 ' + $Version) }
Write-Host ('安装完成。安装位置：' + $Dir)
if (-not $NoLaunch) { Start-Process (Join-Path $Dir '打开报告.cmd') }

