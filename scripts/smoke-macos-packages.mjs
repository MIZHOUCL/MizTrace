/** 在本机架构上分别检查从 DMG 拷出及从 ZIP 展开的 App。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw new Error('需要在 macOS 上运行');
const root = fileURLToPath(new URL('../', import.meta.url));
const release = path.join(root, 'desktop', 'out', 'release', 'MizTrace-macOS-' + process.arch);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'miztrace-mac-check-'));
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', timeout: 150_000 });
function verify(source) {
  const app = path.join(folder, source, 'MizTrace.app');
  const binary = path.join(app, 'Contents', 'MacOS', 'MizTrace');
  const runtime = path.join(app, 'Contents', 'Resources', 'runtime', 'node');
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
  for (const file of [binary, runtime]) run('/usr/bin/lipo', [file, '-verify_arch', arch]);
  if (process.env.MIZTRACE_REQUIRE_MAC_SIGNING === '1') {
    run(process.execPath, [path.join(root, 'scripts', 'verify-macos-release.mjs'), app]);
  }
  console.log('Checking ' + source + ' on macOS ' + arch);
  run(process.execPath, [path.join(root, 'scripts', 'desktop-smoke.mjs'), binary]);
}
const mount = path.join(folder, 'volume');
let mounted = false;
try {
  fs.mkdirSync(mount);
  run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, release + '.dmg']);
  mounted = true;
  fs.mkdirSync(path.join(folder, 'DMG'));
  run('/usr/bin/ditto', [path.join(mount, 'MizTrace.app'), path.join(folder, 'DMG', 'MizTrace.app')]);
  run('/usr/bin/hdiutil', ['detach', mount]);
  mounted = false;
  verify('DMG');
  run('/usr/bin/ditto', ['-x', '-k', release + '.zip', path.join(folder, 'ZIP')]);
  verify('ZIP');
} finally {
  if (mounted) run('/usr/bin/hdiutil', ['detach', mount]);
  fs.rmSync(folder, { recursive: true, force: true });
}
