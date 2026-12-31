# 打开报告：确保本地服务已运行，再由浏览器访问 http://127.0.0.1:<Port>/
# 通过本地服务而非直接打开 html，是因为「读取最新备份、指定备份文件夹、导出长图、打印 PDF」均依赖该服务。
#
# Node 运行时按以下顺序查找：
#   1. 安装包内置的 node\node.exe（发行版必然存在，用户无需自行安装 Node）
#   2. 环境变量 HISTORY_INSIGHTS_NODE 指定的路径（自动化测试使用）
#   3. PATH 中的 node（以仓库源码运行，或用户已安装 Node）
#   4. 常见 Node 安装目录
# 全部未命中时输出明确提示并提供下载入口，不会静默退出。
param([int]$Port = 4173, [switch]$NoOpen)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$url = "http://127.0.0.1:$Port/"
$downloadUrl = 'https://nodejs.org/zh-cn/download'

function Test-Listening([int]$p) {
  return [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)
}

function Find-Node {
  $bundled = Join-Path $here 'node\node.exe'
  if (Test-Path $bundled) { return @{ Path = $bundled; Source = '内置运行时' } }

  if ($env:HISTORY_INSIGHTS_NODE -and (Test-Path $env:HISTORY_INSIGHTS_NODE)) {
    return @{ Path = $env:HISTORY_INSIGHTS_NODE; Source = 'HISTORY_INSIGHTS_NODE 指定' }
  }

  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and (Test-Path $cmd.Source)) { return @{ Path = $cmd.Source; Source = 'PATH 里的 Node' } }

  $candidates = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { return @{ Path = $c; Source = '常见安装目录' } } }

  return $null
}

if (Test-Listening $Port) { if (-not $NoOpen) { Start-Process $url }; exit 0 }

$nodeInfo = Find-Node
if (-not $nodeInfo) {
  $msg = @(
    '没有找到可用的 Node.js 运行时，报告页面起不来。',
    '',
    '装的发行版：说明安装包里的 node\node.exe 不见了，多半是解压不完整或被安全软件删掉了——重新运行一次 Setup 最省事。',
    '用仓库源码跑的：装一个 Node.js（LTS 版即可）后再双击本文件。',
    '',
    '点「是」打开 Node.js 下载页，点「否」退出。'
  ) -join "`r`n"

  if ($env:HISTORY_INSIGHTS_NO_NODE_DIALOG -eq '1') {
    Write-Host $msg
    exit 1
  }

  Add-Type -AssemblyName System.Windows.Forms
  $answer = [System.Windows.Forms.MessageBox]::Show($msg, 'History Insights 需要 Node.js',
    [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
  if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) { Start-Process $downloadUrl }
  exit 1
}

Write-Host ('使用 Node 运行时：' + $nodeInfo.Path + '（' + $nodeInfo.Source + '）')
$env:PORT = "$Port"
Start-Process -FilePath $nodeInfo.Path -ArgumentList 'server.mjs' -WorkingDirectory (Join-Path $here 'app\server') -WindowStyle Hidden

for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 250
  if (Test-Listening $Port) { break }
}

if (-not $NoOpen) { Start-Process $url }
