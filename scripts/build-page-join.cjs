const { existsSync, statSync } = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
function ensureJoinHelper(appDir) {
  const exe = path.join(appDir, 'resources', 'page-join', 'page-join.exe');
  const inputs = ['render.py', 'motion_join.py', 'build.ps1'].map((f) => path.join(appDir, 'scripts', 'page-join', f));
  if (existsSync(exe) && inputs.every((f) => statSync(f).mtimeMs <= statSync(exe).mtimeMs)) return;
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(appDir, 'scripts', 'page-join', 'build.ps1')], {
    cwd: appDir,
    windowsHide: true,
    stdio: 'inherit',
  });
}
module.exports = ({ packager }) => ensureJoinHelper(packager.projectDir);
module.exports.ensureJoinHelper = ensureJoinHelper;
