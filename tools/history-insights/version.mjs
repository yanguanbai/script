// 版本号的唯一来源。
// server.mjs 用它作为「当前版本」对外提供，release/build.ps1 打包时也从这里读，
// 免得安装包版本、version.txt、页面显示的版本各说各话。
// 升级版本只改这一行；install.ps1 里手动运行时的默认值由 tests/wiring-check.mjs 校验一致性。
export const VERSION = '1.0.2';

// 更新检查打的是这个仓库的最新 Release，资产名按 -Setup.exe / -portable.zip 结尾识别。
export const REPO = 'yanguanbai/script';
