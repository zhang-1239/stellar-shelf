/**
 * 宿主半身：保证本地书架服务在运行时是活的。
 * 页面由 Client 半身用 iframe 呈现，这里只管进程、目录与端口。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE_PORT = Number(process.env.SHELF_PORT || 7317);

/** 找到应用根目录：打包版（server 在包内）优先，其次开发时的上一级 */
function findApp() {
  const candidates = [
    process.env.SHELF_APP_DIR,
    HERE,                              // dist 结构：server/ 与 public/ 就在包根
    path.resolve(HERE, '..'),          // 开发结构：plugin/ 的上一级是仓库根
    'D:\\Reading',
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'server', 'index.js'))) return dir;
    } catch { /* ignore */ }
  }
  return null;
}

/** 打包安装时，数据写到用户目录，别写进 node_modules */
function dataDirFor(appRoot) {
  if (process.env.SHELF_DATA_DIR) return process.env.SHELF_DATA_DIR;
  if (appRoot !== HERE) return undefined;             // 开发时用仓库自带 data/
  const dir = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'stellar-shelf'
  );
  try { fs.mkdirSync(dir, { recursive: true }); return dir; } catch { return undefined; }
}

async function isUp(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(700) });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return !!(data && data.ok);
  } catch {
    return false;
  }
}

/** 端口可能被占，服务会自己往后找；这里先在区间内探一遍 */
async function findRunning() {
  const ports = Array.from({ length: 13 }, (_, i) => BASE_PORT + i);
  const hits = await Promise.all(ports.map(async (p) => ((await isUp(p)) ? p : 0)));
  return hits.find(Boolean) || 0;
}

/** 等本地服务起来，最多等 ms 毫秒 */
async function waitUntilUp(ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await findRunning()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/**
 * 能跑这个服务的 Node 运行时。
 *
 * Desktop 版里 process.execPath 是 Electron 壳，必须带 ELECTRON_RUN_AS_NODE=1
 * 才会按 Node 运行；不带的话它会再开一个 Harness 窗口然后退出，服务根本没起来。
 * DSH 也通过 DSH_NODE_EXECUTABLE 暴露了同一个可执行文件。
 */
function runtimeCandidates() {
  const list = [];
  const add = (exe, asNode) => {
    if (!exe) return;
    if (exe !== 'node') {
      try { if (!fs.existsSync(exe)) return; } catch { return; }
    }
    if (list.some((x) => x.exe === exe)) return;
    list.push({ exe, asNode });
  };

  add(process.env.DSH_NODE_EXECUTABLE, true);
  add(process.execPath, !!process.versions?.electron);

  if (process.versions?.electron && process.resourcesPath) {
    const bundled = process.platform === 'win32'
      ? path.join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
      : path.join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node');
    add(bundled, false);
  }

  add('node', false);
  return list;
}

function openLog(dataDir) {
  try {
    const dir = dataDir || path.join(os.tmpdir(), 'stellar-shelf-logs');
    fs.mkdirSync(dir, { recursive: true });
    return fs.openSync(path.join(dir, 'server.log'), 'a');
  } catch {
    return null;
  }
}

function logLine(fd, message) {
  const line = `[${new Date().toISOString()}] [stellar-shelf] ${message}\n`;
  try { if (fd !== null) fs.writeSync(fd, line); } catch { /* ignore */ }
  try { console.error(line.trim()); } catch { /* ignore */ }
}

export function apply(ctx) {
  const appRoot = findApp();
  let child = null;
  let starting = false;
  let stopping = false;

  if (!appRoot) {
    console.error('[stellar-shelf] 找不到 server/index.js，请用 SHELF_APP_DIR 指向应用目录');
  }

  async function start() {
    if (stopping || starting || child || !appRoot) return;
    starting = true;
    let logFd = null;
    try {
      if (await findRunning()) return;

      const dataDir = dataDirFor(appRoot);
      logFd = openLog(dataDir || path.join(os.homedir(), '.stellar-shelf'));
      logLine(logFd, `starting; execPath=${process.execPath}; dshNode=${process.env.DSH_NODE_EXECUTABLE || '(none)'}; electron=${process.versions?.electron || '(no)'}`);

      const script = path.join(appRoot, 'server', 'index.js');
      for (const rt of runtimeCandidates()) {
        if (stopping) break;
        logLine(logFd, `try runtime: ${rt.exe}${rt.asNode ? ' (ELECTRON_RUN_AS_NODE=1)' : ''}`);

        const env = { ...process.env, ...(rt.asNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) };
        if (dataDir) env.SHELF_DATA_DIR = dataDir;

        let proc;
        try {
          proc = spawn(rt.exe, [script], {
            cwd: appRoot,
            windowsHide: true,
            stdio: ['ignore', logFd ?? 'ignore', logFd ?? 'ignore'],
            env,
          });
        } catch (err) {
          logLine(logFd, `spawn failed: ${err.message}`);
          continue;
        }

        child = proc;
        let exited = false;
        proc.on('error', (err) => {
          exited = true;
          logLine(logFd, `child error: ${err.message}`);
          if (child === proc) child = null;
        });
        proc.on('exit', (code, signal) => {
          exited = true;
          logLine(logFd, `child exit code=${code} signal=${signal}`);
          if (child === proc) child = null;
        });

        const up = await waitUntilUp(15000);
        if (up) {
          logLine(logFd, `server is up (pid ${proc.pid})`);
          return;
        }
        logLine(logFd, 'server did not become ready with this runtime');
        if (!exited) {
          try { proc.kill(); } catch { /* ignore */ }
        }
        if (child === proc) child = null;
      }

      logLine(logFd, 'all runtimes failed');
    } catch (err) {
      if (logFd !== null) logLine(logFd, `start error: ${err.message}`);
    } finally {
      starting = false;
      if (logFd !== null) { try { fs.closeSync(logFd); } catch { /* ignore */ } }
    }
  }

  if (appRoot) {
    start();
    // 自愈：服务意外退出或第一次没起来时，隔一会儿再试一次
    const timer = setInterval(() => { start(); }, 15000);
    ctx.effect(() => () => {
      stopping = true;
      clearInterval(timer);
      if (child) {
        try { child.kill(); } catch { /* ignore */ }
        child = null;
      }
    }, 'stellar-shelf local server');
  }
}
