/**
 * 构建前的环境准备：把 Node 的临时目录指到工作区里。
 *
 * 起因：esbuild 用 os.tmpdir() 放构建期的临时文件，而系统临时目录
 * （%LOCALAPPDATA%\Temp）里可能残留被其它进程独占锁住的文件。esbuild 的
 * 同步读取路径在删临时文件时没有兜底，unlinkSync 抛出
 * 「Access is denied」就会让整个构建失败：
 *
 *   [vite:esbuild-transpile] remove ...\esbuild-xxxx: Access is denied.
 *
 * 换到工作区里的目录后这个锁就不存在了。目录放在 .dsh/ 下（已被 .gitignore
 * 忽略），构建结束不清理 —— 里面只有 esbuild 自己的临时文件，下次构建会覆盖。
 *
 * 用法：node scripts/prepare-build.mjs <要执行的命令> [参数...]
 *   例如 node scripts/prepare-build.mjs npx vite build
 * 命令找不到时直接以 127 退出，不假装成功。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const tempDir = join(root, '.dsh', 'tmp');
mkdirSync(tempDir, { recursive: true });

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('用法：node scripts/prepare-build.mjs <命令> [参数...]');
  process.exit(1);
}

const result = spawnSync(command, args, {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  cwd: root,
  env: { ...process.env, TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir },
});

// spawnSync 启动失败（如命令不存在）时 error 非空、status 为 null
if (result.error) {
  console.error(`无法启动 ${command}：${result.error.message}`);
  process.exit(127);
}
process.exit(result.status ?? 1);
