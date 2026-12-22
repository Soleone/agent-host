import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';

/** Starts a CLI by name. */
export function launch(command, args, options) {
  const [file, ...before] = process.platform === 'win32' ? windowsCommand(command, process.env.PATH) : [command];
  return spawn(file, [...before, ...args], { ...options, windowsHide: true });
}

/**
 * npm and pnpm install a CLI on Windows as a .cmd file, which Node only starts through a shell, where a prompt's quotes
 * and line breaks don't survive. It just runs a script with Node, so run that script directly.
 */
export function windowsCommand(command, path) {
  for (const folder of path.split(delimiter)) {
    if (existsSync(join(folder, `${command}.exe`))) return [join(folder, `${command}.exe`)];
    const shim = join(folder, `${command}.cmd`);
    if (!existsSync(shim)) continue;
    const script = readFileSync(shim, 'utf8').match(/"%(?:~dp0|dp0%)\\([^"]+\.[cm]?js)"/)?.[1];
    if (!script) throw new Error(`Can't tell what ${shim} runs`);
    return [process.execPath, resolve(dirname(shim), script)];
  }
  return [command];
}
