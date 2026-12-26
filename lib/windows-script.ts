import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function windowsScript(
  source: string,
  signal: AbortSignal,
  timeout: number,
  extra: Record<string, string> = {},
) {
  const exe = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const { stdout } = await execute(
    exe,
    [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-EncodedCommand",
      Buffer.from(source, "utf16le").toString("base64"),
    ],
    { windowsHide: true, signal, timeout, env: { ...process.env, ...extra } },
  );
  return stdout.trim();
}
