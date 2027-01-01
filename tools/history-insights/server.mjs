import { createServer } from 'node:http';
import { createWriteStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { renderPng, renderPdf } from './exporter.mjs';
import { buildMetaEndpoint } from './meta-source.mjs';
import { VERSION, REPO } from './version.mjs';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)));
const exportDir = join(root, '.export-tmp');
const execFileAsync = promisify(execFile);

const configDir = process.env.APPDATA ? join(process.env.APPDATA, 'HistoryInsights') : join(root, '.config');
const configFile = join(configDir, 'config.json');
// 更新检查结果落盘缓存：成功 6 小时内不再打 GitHub，失败只压 10 分钟，别把一次断网缓存成大半天。
const updateCacheFile = join(configDir, 'update-cache.json');
const UPDATE_OK_TTL = 6 * 60 * 60 * 1000;
const UPDATE_FAIL_TTL = 10 * 60 * 1000;
const releasesApi = `https://api.github.com/repos/${REPO}/releases/latest`;
const releasePage = `https://github.com/${REPO}/releases`;
const backupPatterns = [/^bvh_history_backup.*\.json$/i, /^.*history.*\.json$/i];

// 浏览器自己设的下载目录：Chromium 系记在 User Data\<Profile>\Preferences 的 download.default_directory，
// Firefox 记在 prefs.js 的 browser.download.dir。只读配置文件，读不到就安静跳过。
// 结果缓存一次，findLatestBackup 每次调用时不必重复读这些大文件。
let browserDirsCache = null;
function browserDownloadDirs() {
  if (browserDirsCache) return browserDirsCache;
  if (process.platform !== 'win32') { browserDirsCache = []; return browserDirsCache; }
  const local = process.env.LOCALAPPDATA || '';
  const roaming = process.env.APPDATA || '';
  const found = [];

  const chromiumPrefs = [];
  const userDataRoots = [
    join(local, 'Google', 'Chrome', 'User Data'),
    join(local, 'Microsoft', 'Edge', 'User Data'),
    join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'),
    join(local, 'Vivaldi', 'User Data'),
    join(local, 'Chromium', 'User Data'),
    join(local, '360Chrome', 'Chrome', 'User Data'),
  ];
  for (const userData of userDataRoots) {
    if (!existsSync(userData)) continue;
    let profiles = [];
    try {
      profiles = readdirSync(userData, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .filter((n) => n === 'Default' || /^Profile \d+$/.test(n));
    } catch { continue; }
    for (const profile of profiles) chromiumPrefs.push(join(userData, profile, 'Preferences'));
  }
  // Opera 的 Preferences 直接放在 Opera Stable 目录里，没有 Default 这一层
  const operaPrefs = join(roaming, 'Opera Software', 'Opera Stable', 'Preferences');
  if (existsSync(operaPrefs)) chromiumPrefs.push(operaPrefs);

  for (const file of chromiumPrefs) {
    if (!existsSync(file)) continue;
    try {
      const prefs = JSON.parse(readFileSync(file, 'utf8'));
      for (const key of ['download', 'savefile']) {
        const dir = prefs?.[key]?.default_directory;
        if (typeof dir === 'string' && dir.trim()) found.push(dir.trim());
      }
    } catch { /* 浏览器正在写这个文件时可能是半截 JSON，忽略 */ }
  }

  const firefoxRoot = join(roaming, 'Mozilla', 'Firefox', 'Profiles');
  if (existsSync(firefoxRoot)) {
    let profiles = [];
    try { profiles = readdirSync(firefoxRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { profiles = []; }
    for (const profile of profiles) {
      const prefsJs = join(firefoxRoot, profile, 'prefs.js');
      if (!existsSync(prefsJs)) continue;
      try {
        const text = readFileSync(prefsJs, 'utf8');
        const m = text.match(/user_pref\("browser\.download\.dir",\s*("(?:[^"\\]|\\.)*")\)/);
        if (m) {
          const dir = JSON.parse(m[1]);
          if (typeof dir === 'string' && dir.trim()) found.push(dir.trim());
        }
      } catch { /* prefs.js 里出现异常行时忽略 */ }
    }
  }

  browserDirsCache = found.filter((dir) => {
    try { return existsSync(dir); } catch { return false; }
  });
  return browserDirsCache;
}

// 浏览器下载目录里可能混着别的 json，只有严格命名的备份才认（宽松的 *history*.json 只用于标准目录）
function isBrowserDir(dir) {
  return browserDownloadDirs().includes(dir);
}

// 找备份的目录：用户指定过就优先用它（长期记住，存在用户配置里），没指定就扫这台机器默认会放文件的位置。
// 不写死任何人的私人路径：默认认 Downloads / Desktop / Documents / OneDrive，再加浏览器自己设的下载目录。
function defaultBackupDirs() {
  const home = homedir();
  return [
    process.env.HISTORY_DIR,
    join(home, 'Downloads'),
    join(home, 'Desktop'),
    join(home, 'Documents'),
    join(home, 'OneDrive', 'Downloads'),
    join(home, 'OneDrive', 'Desktop'),
    ...browserDownloadDirs()
  ].filter(Boolean);
}

async function readConfig() {
  try { return JSON.parse(await readFile(configFile, 'utf8')); } catch { return {}; }
}

async function saveConfig(patch) {
  const next = { ...(await readConfig()), ...patch };
  await mkdir(configDir, { recursive: true });
  await writeFile(configFile, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function backupDirs() {
  const { backupDir } = await readConfig();
  const saved = typeof backupDir === 'string' ? backupDir.trim() : '';
  return [...new Set([saved, ...defaultBackupDirs()].filter(Boolean))];
}

/* ------------------------------------------------------------ 版本与更新检查 */
// 版本号只认 version.mjs；这里把 'v1.0.2'、'1.0.2-beta' 都拆成数字段比较，避免字符串比大小出错。
function versionParts(value) {
  return String(value || '').replace(/^v/i, '').split(/[.\-+_]/).map(part => Number.parseInt(part, 10) || 0);
}

function compareVersion(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

// 查最新 Release。这是本项目唯一的外发请求：一次匿名 HTTPS GET，
// 不带备份内容、不带设备标识，只为拿 tag 和资产下载地址。
async function fetchLatestRelease() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(releasesApi, {
      headers: { 'User-Agent': `HistoryInsights/${VERSION}`, Accept: 'application/vnd.github+json' },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(res.status === 404 ? '仓库还没有发布版本' : `GitHub 返回 ${res.status}`);
    const data = await res.json();
    const tag = String(data.tag_name || '').replace(/^v/i, '').trim();
    if (!tag) throw new Error('最新 Release 里没有版本号');
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const assetUrl = suffix => {
      const hit = assets.find(item => String(item.name || '').toLowerCase().endsWith(suffix));
      return hit ? String(hit.browser_download_url || '') : '';
    };
    return {
      latest: tag,
      // 更新说明只留前 4000 字，足够看修了什么，不至于让页面拉一屏
      notes: String(data.body || '').slice(0, 4000),
      url: String(data.html_url || releasePage),
      setupUrl: assetUrl('-setup.exe'),
      portableUrl: assetUrl('-portable.zip')
    };
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('请求 GitHub 超时');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function updatePayload(state) {
  const latest = state.ok ? String(state.latest || '') : '';
  return {
    ok: !!state.ok,
    current: VERSION,
    latest,
    hasUpdate: !!state.ok && compareVersion(latest, VERSION) > 0,
    // updatePayload 会同时给出 newerThanRemote，供前端在「本地版本高于远端」时避免误报「已是最新 <远端版本>」
    newerThanRemote: !!state.ok && compareVersion(VERSION, latest) > 0,
    // 页面据此决定按钮是「立即更新」还是退回「下载安装包」：前者要服务端有安装版结构和可下载的包
    autoInstall: !!state.ok && compareVersion(latest, VERSION) > 0 && !!state.portableUrl && !!installRoot(),
    installable: !!installRoot(),
    notes: state.notes || '',
    url: state.url || releasePage,
    setupUrl: state.setupUrl || '',
    portableUrl: state.portableUrl || '',
    checkedAt: Number(state.checkedAt) || 0,
    ...(state.ok ? {} : { reason: state.reason || '网络不通' })
  };
}

async function checkUpdate(force = false) {
  const cached = await readFile(updateCacheFile, 'utf8').then(text => JSON.parse(text)).catch(() => null);
  const age = cached ? Date.now() - (Number(cached.checkedAt) || 0) : Infinity;
  const ttl = cached && cached.ok ? UPDATE_OK_TTL : UPDATE_FAIL_TTL;
  if (!force && cached && age >= 0 && age < ttl) return updatePayload(cached);

  let fresh;
  try {
    fresh = { ok: true, ...(await fetchLatestRelease()), checkedAt: Date.now() };
  } catch (error) {
    fresh = { ok: false, reason: error.message || '网络不通', checkedAt: Date.now() };
  }
  await mkdir(configDir, { recursive: true }).catch(() => {});
  await writeFile(updateCacheFile, JSON.stringify(fresh, null, 2), 'utf8').catch(() => {});
  return updatePayload(fresh);
}

/* ------------------------------------------------------------ 一键自更新 */
// 自更新仅在安装版结构下启用：<Dir>\app\server\server.mjs 与 <Dir>\version.txt 同时存在。
// 从源码目录或便携解压目录直接运行时不存在该结构，此时不具备覆盖安装条件，应引导用户使用安装包。
function installRoot() {
  // root 为 <Dir>\app\server，向上两级为安装根；源码目录下向上两级为 tools\，由下列判据排除
  const dir = resolve(root, '..', '..');
  const looksInstalled =
    existsSync(join(dir, 'app', 'server', 'server.mjs')) &&
    existsSync(join(dir, 'launch.ps1')) &&
    existsSync(join(dir, 'version.txt'));
  return looksInstalled ? dir : '';
}

const UPDATE_DIR = join(tmpdir(), 'HistoryInsights-Update');
const MAX_UPDATE_BYTES = 200 * 1024 * 1024;

// 更新任务状态，供 /update/progress 轮询；同一时刻只允许一个更新任务。
let updateTask = { active: false, phase: '', version: '', got: 0, total: 0, error: '' };
let updateRunning = false;

// 下载发行包到临时目录。直连 github release 资产在国内网络中常于传输中途被重置，处理策略为：
//   1. 优先使用代理——环境变量 HTTP(S)_PROXY/ALL_PROXY，其次 Windows 系统代理（与浏览器共用同一配置）；
//   2. 下载由系统自带 curl.exe 完成，使用 -C - 断点续传，并内置重试；
//   3. 完成后按远端总长度复核，避免续传产生不完整文件。
const CURL = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'curl.exe') : 'curl.exe';

function proxyFromEnv() {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const value = String(process.env[key] || '').trim();
    if (value) return value;
  }
  return '';
}

// 读取 Windows 系统代理：ProxyEnable=1 时，ProxyServer 取值形如 127.0.0.1:7890 或 http=...;https=...。
// 系统代理未启用时返回空串，调用方按直连处理。
async function proxyFromSystem() {
  if (process.platform !== 'win32') return '';
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  try {
    const { stdout: enabled } = await execFileAsync('reg', ['query', key, '/v', 'ProxyEnable']);
    if (!/0x1\b/i.test(enabled)) return '';
    const { stdout: server } = await execFileAsync('reg', ['query', key, '/v', 'ProxyServer']);
    const raw = (server.match(/ProxyServer\s+REG_SZ\s+(.+)/) || [])[1]?.trim() || '';
    if (!raw) return '';
    if (!raw.includes('=')) return /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
    const https = (raw.match(/https=([^;]+)/i) || [])[1] || (raw.match(/http=([^;]+)/i) || [])[1];
    if (!https) return '';
    return /^[a-z]+:\/\//i.test(https) ? https : `http://${https}`;
  } catch {
    return '';
  }
}

async function resolveProxy() {
  return proxyFromEnv() || await proxyFromSystem();
}

// 取远端总长度：HEAD 读响应头，取最后一段 content-length（跟随后重定向）
async function remoteSize(url, proxy) {
  const args = ['-L', '--silent', '--show-error', '--head', '--dump-header', '-', url];
  if (proxy) args.unshift('--proxy', proxy);
  try {
    const { stdout } = await execFileAsync(CURL, args, { timeout: 60 * 1000, maxBuffer: 512 * 1024 });
    const matches = [...stdout.matchAll(/content-length:\s*(\d+)/gi)];
    return Number(matches.length ? matches[matches.length - 1][1] : 0);
  } catch {
    return 0;
  }
}

async function downloadAsset(url, dest, onProgress = () => {}) {
  if (!existsSync(CURL)) throw new Error('系统缺少 curl.exe，无法下载发行包');
  await mkdir(dirname(dest), { recursive: true });

  const proxy = await resolveProxy();
  const total = await remoteSize(url, proxy);
  if (total > MAX_UPDATE_BYTES) throw new Error('发行包体积异常，已中止');

  const current = (await stat(dest).catch(() => null))?.size || 0;
  if (total && current === total) return total;
  if (total && current > total) await rm(dest, { force: true });

  const ticker = setInterval(() => {
    stat(dest).then(info => onProgress(info.size, total)).catch(() => {});
  }, 500);

  const args = [
    '-L', '--fail', '--silent', '--show-error',
    '--retry', '6', '--retry-delay', '2', '--retry-all-errors',
    '--continue-at', '-', '-o', dest, url
  ];
  if (proxy) args.unshift('--proxy', proxy);

  try {
    await execFileAsync(CURL, args, { timeout: 30 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    const detail = String(error.stderr || error.message || '').trim().split('\n').pop();
    throw new Error(`下载失败：${detail || '未知错误'}${proxy ? `（代理 ${proxy}）` : '（直连）'}`);
  } finally {
    clearInterval(ticker);
  }

  const size = (await stat(dest).catch(() => null))?.size || 0;
  onProgress(size, total || size);
  if (total && size !== total) throw new Error(`发行包不完整（${size}/${total} 字节）`);
  if (size < 1024 * 1024) throw new Error('发行包体积异常，已中止');
  return size;
}

// 生成一次性 PowerShell 更新脚本：解压发行包后调用 install.ps1，由后者停止旧服务、覆盖程序文件并启动新版本。
// 安装成功不显示任何窗口；仅在失败时弹出提示框说明原因。
// 该脚本必须以 UTF-8 BOM 写出：PowerShell 5.1 读取无 BOM 的 UTF-8 文件时按系统 ANSI 解码，
// 其中的中文内容会被破坏并导致整份脚本解析失败。
function updateScript({ zipFile, workDir, targetDir, version }) {
  const quote = value => String(value).replace(/'/g, "''");
  return '\uFEFF' + `$ErrorActionPreference = 'Stop'
$zip = '${quote(zipFile)}'
$work = '${quote(workDir)}'
$target = '${quote(targetDir)}'
try {
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $work | Out-Null
  Expand-Archive -LiteralPath $zip -DestinationPath $work -Force
  & (Join-Path $work 'install.ps1') -Source $work -Dir $target -Version '${quote(version)}' -NoAsk
  Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
} catch {
  try { Set-Content -LiteralPath (Join-Path (Split-Path -Parent $zip) 'update-error.log') -Value ($_.Exception.ToString()) -Encoding utf8 } catch { }
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show(
    '自动更新没有完成：' + [Environment]::NewLine + [Environment]::NewLine + $_.Exception.Message +
    [Environment]::NewLine + [Environment]::NewLine + '可以到发布页手动下载安装包再试一次。',
    'History Insights 更新失败', 'OK', 'Warning') | Out-Null
  exit 1
}`;
}

// 下载并准备更新脚本。dryRun 仅完成下载与脚本生成、不启动安装器，用于核对链路。
async function prepareSelfUpdate({ dryRun = false } = {}) {
  if (!dryRun && updateRunning) {
    return { ok: false, fallback: false, error: '已有更新任务在执行，请等待其结束' };
  }
  const target = installRoot();
  if (!target) {
    return { ok: false, fallback: true, error: '当前运行的不是安装版，请使用安装包升级' };
  }
  const state = await checkUpdate(true);
  if (!state.ok) return { ok: false, fallback: false, error: `获取最新版本失败：${state.reason || '网络不通'}` };
  if (!state.hasUpdate) return { ok: false, fallback: false, error: `当前 ${VERSION} 已是最新版本` };
  if (!state.portableUrl) {
    return { ok: false, fallback: true, error: '该版本未提供可自动安装的发行包，请从发布页下载' };
  }

  if (!dryRun) {
    updateRunning = true;
    updateTask = { active: true, phase: 'download', version: state.latest, got: 0, total: 0, error: '' };
  }

  const versionDir = join(UPDATE_DIR, state.latest);
  const zipFile = join(versionDir, `HistoryInsights-${state.latest}-portable.zip`);
  const workDir = join(versionDir, 'unpacked');

  let size;
  try {
    size = await downloadAsset(state.portableUrl, zipFile, (got, total) => {
      updateTask.got = got;
      updateTask.total = total;
    });
  } catch (error) {
    if (!dryRun) {
      updateRunning = false;
      updateTask = { active: false, phase: 'error', version: state.latest, got: 0, total: 0, error: error.message };
    }
    throw error;
  }

  const scriptText = updateScript({ zipFile, workDir, targetDir: target, version: state.latest });
  const scriptFile = join(versionDir, `update-${Date.now()}.ps1`);
  await writeFile(scriptFile, scriptText, 'utf8');

  const base = {
    ok: true,
    version: state.latest,
    current: VERSION,
    size,
    target,
    zipFile,
    workDir,
    scriptFile
  };
  if (dryRun) return { ...base, scriptText, dryRun: true, started: false };

  // 先返回响应再启动安装流程：install.ps1 会按端口终止当前服务，
  // 若顺序相反，前端只能观察到连接被重置，无法获得正常的完成响应。
  updateTask.phase = 'install';
  setTimeout(() => {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptFile];
    const fail = reason => {
      updateTask = { active: false, phase: 'error', version: state.latest, got: size, total: size, error: `启动更新脚本失败：${reason}` };
      writeFile(join(versionDir, 'update-error.log'), `${reason}\n${scriptFile}\n`, 'utf8').catch(() => {});
    };
    try {
      // 不能用 detached：Windows 下 node 会给子进程加上 DETACHED_PROCESS，powershell
      // 在这种没有控制台的环境里不报错、不输出、直接以 0 退出，脚本一行都不执行。
      // 实测四组对照（detached+ignore ×2、非 detached+ignore、detached+pipe），唯一变量就是 detached。
      // 父进程被 install.ps1 终止后系统不会连带杀子进程，所以不需要 detached 也能活到安装结束。
      const child = spawn('powershell.exe', args, { stdio: 'ignore', windowsHide: true });
      // spawn 找不到可执行文件走的是异步 error 事件，try/catch 抓不到，不监听就是静默失败。
      child.on('error', error => fail(error.message));
      child.on('exit', code => {
        if (code !== 0 && updateTask.phase === 'install') fail(`安装脚本以 ${code} 退出`);
      });
    } catch (error) {
      fail(error.message);
    }
  }, 800);

  return { ...base, started: true };
}

// 让用户选一个长期存放备份的文件夹，路径记进配置，下次自动用这个目录。
// 用的是和「选文件」同一个资源管理器对话框（IFileDialog）的「选文件夹」模式：有地址栏、能直接粘路径，
// 并且从当前找到备份的位置打开，不用在旧式树形框里一层层点。
const pickScript = String.raw`
$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Runtime.InteropServices;

public class HiFolderPicker
{
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialog { }

    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int fdap);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItem ppsi);

    public static string Pick(string initial, string title)
    {
        IFileDialog dialog = (IFileDialog)new FileOpenDialog();
        uint options;
        dialog.GetOptions(out options);
        // FOS_PICKFOLDERS(0x20) | FOS_FORCEFILESYSTEM(0x40) | FOS_PATHMUSTEXIST(0x800)
        dialog.SetOptions(options | 0x20u | 0x40u | 0x800u);
        if (title != null && title.Length > 0) dialog.SetTitle(title);
        if (initial != null && initial.Length > 0)
        {
            try
            {
                Guid iid = typeof(IShellItem).GUID;
                IShellItem folder;
                SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out folder);
                dialog.SetFolder(folder);
                Marshal.ReleaseComObject(folder);
            }
            catch { }
        }
        if (dialog.Show(IntPtr.Zero) != 0)
        {
            Marshal.ReleaseComObject(dialog);
            return null;
        }
        IShellItem result;
        dialog.GetResult(out result);
        string path = "";
        if (result != null)
        {
            // SIGDN_FILESYSPATH
            result.GetDisplayName(0x80058000u, out path);
            Marshal.ReleaseComObject(result);
        }
        Marshal.ReleaseComObject(dialog);
        return path;
    }
}
'@
Add-Type -TypeDefinition $code -Language CSharp
$path = [HiFolderPicker]::Pick($env:HI_PICK_INIT, $env:HI_PICK_TITLE)
if ($path) { [IO.File]::WriteAllText($env:HI_PICK_OUT, $path, (New-Object System.Text.UTF8Encoding($false))) }
`;

async function pickBackupDir(initialDir) {
  if (process.platform !== 'win32') throw new Error('这个按钮目前只在 Windows 上可用，其他系统把目录填进配置文件的 backupDir 即可');
  const stamp = Date.now();
  const resultFile = join(tmpdir(), `history-insights-pick-${stamp}.txt`);
  const scriptFile = join(tmpdir(), `history-insights-pick-${stamp}.ps1`);
  await writeFile(scriptFile, `\uFEFF${pickScript}`, 'utf8');
  try {
    await execFileAsync('powershell.exe', ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile], {
      timeout: 300000,
      env: {
        ...process.env,
        HI_PICK_INIT: initialDir || '',
        HI_PICK_TITLE: '选择存放观看历史备份的文件夹',
        HI_PICK_OUT: resultFile
      }
    });
  } catch { /* 用户点取消或窗口被关掉，当作没选 */ } finally {
    await rm(scriptFile, { force: true }).catch(() => {});
  }
  const chosen = await readFile(resultFile, 'utf8').catch(() => '');
  await rm(resultFile, { force: true }).catch(() => {});
  return chosen.trim();
}

async function findLatestBackup() {
  // 严格命名（bvh_history_backup*.json）优先；没有才退回宽松的 *history*.json。
  // 子目录也一起扫，所以按日期分文件夹存放的备份同样能被「读最新备份」找到。
  const items = await listBackups();
  return items.find(item => item.strict) || items[0] || null;
}

// 扫到的所有备份（新的在前），给「本机文件」那张勾选表用。
// 除了扫描根目录本身，往下再走几层子目录：很多人会把备份按日期/来源分文件夹放
// （下载\哔哩哔哩历史\、下载\2026-11\ 这种），只扫顶层会漏掉。
const MAX_SCAN_DEPTH = 3;
const MAX_SCAN_DIRS = 3000;

async function listBackups() {
  const dirs = await backupDirs();
  const seen = new Set();
  const items = [];
  let visited = 0;

  async function walk(dir, depth, browserDir) {
    if (visited >= MAX_SCAN_DIRS) return;
    visited += 1;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (depth >= MAX_SCAN_DEPTH) continue;
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        await walk(join(dir, entry.name), depth + 1, browserDir);
        continue;
      }
      if (!entry.isFile()) continue;
      const strict = backupPatterns[0].test(entry.name);
      // 浏览器下载目录里只认严格命名的备份；宽松的 *history*.json 只用在用户直接指定的扫描目录顶层，
      // 免得子目录里的无关 json 被当成备份。
      const loose = !strict && depth === 0 && !browserDir && backupPatterns[1].test(entry.name);
      if (!strict && !loose) continue;
      const file = join(dir, entry.name);
      if (seen.has(file)) continue;
      try {
        const info = await stat(file);
        seen.add(file);
        items.push({ file, name: entry.name, dir, size: info.size, mtimeMs: info.mtimeMs, strict });
      } catch { /* 读不到就跳过 */ }
    }
  }

  for (const dir of dirs) await walk(dir, 0, isBrowserDir(dir));
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function openBrowser(url) {
  const [command, args] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  try { spawn(command, args, { detached: true, stdio: 'ignore' }).unref(); } catch { /* 打不开浏览器就留着地址让人自己点 */ }
}
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8' };

// 导出接口：前端把导入的原始文件内容连同主题一起发过来，这里写一份临时副本，
// 再让一台干净的浏览器去渲染。页面本身不参与排版，所以不会抖、也不会带上插件挂件。
async function readBody(request, limit = 64 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('数据过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleExport(request, response, mode) {
  let payload;
  try {
    payload = JSON.parse(await readBody(request));
  } catch (error) {
    response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`导出参数不合法：${error.message}`);
    return;
  }
  const { text, texts, names = [], theme = 'light', print = false, width = 1440 } = payload || {};
  const sources = Array.isArray(texts) && texts.length ? texts : text ? [text] : [];
  if (!sources.length) { response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('缺少数据内容'); return; }

  // 多个备份（比如不同日期导出的历史）先在这里合并去重，再交给渲染浏览器，
  // 这样导出结果和页面上看到的完全一致。
  let content = sources[0];
  if (sources.length > 1) {
    const { loadHistory, mergeHistories } = await import('./analytics.mjs');
    const parts = sources.map((source, index) => loadHistory(source, String(names[index] || '')));
    content = JSON.stringify({ records: mergeHistories(parts).records });
  }

  await mkdir(exportDir, { recursive: true });
  const token = randomUUID();
  const dataFile = join(exportDir, `${token}.json`);
  await writeFile(dataFile, content, 'utf8');

  const params = new URLSearchParams({ autoload: `/export-tmp/${token}.json`, theme: String(theme), export: mode });
  // 把原名带进页面：否则导出稿的标题栏会显示临时文件的那串 uuid
  const displayName = String((payload.names && payload.names[0]) || payload.filename || 'history.json');
  params.set('name', displayName);
  if (print) params.set('print', '1');
  const url = `http://127.0.0.1:${port}/index.html?${params.toString()}`;

  try {
    const buffer = mode === 'pdf'
      ? await renderPdf(url, { width: Number(width), height: 1000 })
      : await renderPng(url, { width: Number(width), height: Number(payload.height) || 900 });
    const subtype = mode === 'pdf' ? 'application/pdf' : 'image/png';
    const stamp = new Date().toISOString().slice(0, 10);
    response.writeHead(200, {
      'Content-Type': subtype,
      'Content-Length': buffer.length,
      'Content-Disposition': `attachment; filename="history-insights-${stamp}.${mode === 'pdf' ? 'pdf' : 'png'}"`,
      'Cache-Control': 'no-store'
    });
    response.end(buffer);
  } catch (error) {
    response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`导出失败：${error.message}`);
  } finally {
    await rm(dataFile, { force: true }).catch(() => {});
  }
}

const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);

  if (request.method === 'POST' && (pathname === '/export/png' || pathname === '/export/poster')) { await handleExport(request, response, 'png'); return; }
  if (request.method === 'POST' && pathname === '/export/pdf') { await handleExport(request, response, 'pdf'); return; }

  // 导出用的临时数据副本，只在渲染期间存在
  if (pathname.startsWith('/export-tmp/')) {
    const name = pathname.slice('/export-tmp/'.length);
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) { response.writeHead(403).end('Forbidden'); return; }
    try {
      const file = join(exportDir, name);
      await stat(file);
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(await readFile(file));
    } catch { response.writeHead(404).end('Not found'); }
    return;
  }

  // 查一下 GitHub 上有没有更新的正式版。默认走缓存（6 小时），force=1 强制重查。
  if (pathname === '/update/check') {
    const here = new URL(request.url, 'http://localhost');
    const result = await checkUpdate(here.searchParams.get('force') === '1');
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(result));
    return;
  }

  // 更新进度：更新期间前端轮询，返回阶段与已下载字节数
  if (pathname === '/update/progress') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(updateTask));
    return;
  }

  // 一键自更新：由本地服务下载发行包、解压并覆盖当前安装，完成后自动启动新版本，
  // 用户无需自行定位文件或重复运行安装程序。
  // body 传 {"dryRun":true} 时仅下载并生成脚本，不启动安装器，用于核对下载与脚本链路。
  if (request.method === 'POST' && pathname === '/update/install') {
    try {
      let dryRun = false;
      if ((request.headers['content-type'] || '').includes('application/json')) {
        const body = await readBody(request, 4096).catch(() => '');
        if (body) dryRun = JSON.parse(body).dryRun === true;
      }
      const result = await prepareSelfUpdate({ dryRun });
      const code = result.ok ? 200 : (result.fallback ? 409 : 500);
      response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(result));
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ ok: false, error: error.message || '自动更新失败' }));
    }
    return;
  }

  // 一键启动用：告诉页面最新备份叫什么、在哪；内容本身走 /local/latest.json
  // 平台元数据：BV → 分区号、BV → 平台标签。两个端点共用同一组来源，
  // 依次为脚本补齐缓存（data/*.json）与脚本导出的 platform-meta 表，后读覆盖先读。
  // 文件缺失时按空表处理，页面判定退回标题关键词。
  if (pathname === '/region-cache' || pathname === '/tag-cache') {
    const payload = JSON.stringify(buildMetaEndpoint(root, pathname === '/tag-cache'));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(payload);
    return;
  }

  if (pathname === '/local/info') {
    const latest = await findLatestBackup();
    const config = await readConfig();
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({
      ...(latest ? { found: true, name: latest.name, dir: latest.dir, size: latest.size, mtime: latest.mtimeMs } : { found: false }),
      savedDir: config.backupDir || '',
      configFile,
      searched: await backupDirs()
    }));
    return;
  }

  // 记住用户选的长期目录；也可以直接传 dir 字符串（其他系统走这条路）
  if (request.method === 'POST' && pathname === '/local/config') {
    try {
      let dir = '';
      if ((request.headers['content-type'] || '').includes('application/json')) {
        dir = String(JSON.parse(await readBody(request, 1024 * 1024)).dir || '').trim();
      }
      if (dir) {
        const info = await stat(dir).catch(() => null);
        if (!info || !info.isDirectory()) {
          response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false, error: '这个路径不是文件夹' }));
          return;
        }
      }
      await saveConfig({ backupDir: dir });
      const latest = await findLatestBackup();
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ ok: true, savedDir: dir, ...(latest ? { found: true, name: latest.name, dir: latest.dir } : { found: false }) }));
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false, error: error.message }));
    }
    return;
  }

  // 弹一个原生文件夹选择框，选完就记下来；打开时定位到当前备份所在的目录
  if (request.method === 'POST' && pathname === '/local/pick') {
    try {
      const config = await readConfig();
      const before = await findLatestBackup();
      const startDir = (config.backupDir || '').trim() || (before ? before.dir : join(homedir(), 'Downloads'));
      const dir = await pickBackupDir(startDir);
      if (!dir) {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false, cancelled: true }));
        return;
      }
      await saveConfig({ backupDir: dir });
      const latest = await findLatestBackup();
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ ok: true, savedDir: dir, ...(latest ? { found: true, name: latest.name, dir: latest.dir } : { found: false }) }));
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false, error: error.message }));
    }
    return;
  }

  // 扫到的全部备份，给页面上的勾选表用
  if (pathname === '/local/list.json') {
    const items = await listBackups();
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ items, searched: await backupDirs() }));
    return;
  }

  // 按路径取其中一份（只允许取扫描结果里出现过的文件，不做任意路径读取）
  if (pathname === '/local/backup') {
    const here = new URL(request.url, 'http://localhost');
    const wanted = decodeURIComponent(here.searchParams.get('path') || '');
    const items = await listBackups();
    const hit = items.find(item => item.file === wanted);
    if (!hit) { response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found'); return; }
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Backup-Name': encodeURIComponent(hit.name),
      'X-Backup-Dir': encodeURIComponent(hit.dir)
    });
    response.end(await readFile(hit.file));
    return;
  }

  if (pathname === '/local/latest.json') {
    const latest = await findLatestBackup();
    if (!latest) {
      response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ found: false, searched: await backupDirs() }));
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Backup-Name': encodeURIComponent(latest.name),
      'X-Backup-Dir': encodeURIComponent(latest.dir)
    });
    response.end(await readFile(latest.file));
    return;
  }

  const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const target = resolve(root, requested);
  if (target !== root && !target.startsWith(root + sep)) { response.writeHead(403).end('Forbidden'); return; }
  try {
    const body = await readFile(target);
    response.writeHead(200, { 'Content-Type': types[extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(body);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
});

const port = Number(process.env.PORT || 4173);
const shouldOpen = process.argv.includes('--open') || process.env.OPEN === '1';
const baseUrl = `http://127.0.0.1:${port}`;

async function openDashboard() {
  const latest = await findLatestBackup().catch(() => null);
  const url = latest ? `${baseUrl}/index.html?autoload=/local/latest.json` : `${baseUrl}/index.html`;
  openBrowser(url);
  console.log(`已在浏览器打开：${url}`);
  if (!latest) {
    const dirs = await backupDirs();
    console.log(`还没找到备份文件，页面里可以指定一个长期存放的文件夹。找过的位置：${dirs.join('、')}`);
  }
}

server.on('error', async error => {
  if (error.code === 'EADDRINUSE') {
    console.log(`端口 ${port} 已经在用，说明服务早就在跑，直接打开页面就行：${baseUrl}`);
    if (shouldOpen) await openDashboard();
    process.exit(0);
  }
  throw error;
});

server.listen(port, '127.0.0.1', () => {
  console.log(`History Insights: ${baseUrl}`);
  if (shouldOpen) openDashboard();
});
