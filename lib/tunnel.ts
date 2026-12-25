import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";

const socket = (folder: string) => join(folder, "health.sock");

// Log lines of the client may carry the tunnel id or a rejected key.
export const redact = (text: string) =>
  text.replace(/(sk-|tunnel_)[\w-]+/g, "$1…").slice(0, 300);

function warning(line: string) {
  try {
    const { level, msg, error } = JSON.parse(line);
    if (!["WARN", "ERROR"].includes(level)) return;
    return redact(String(msg) + (error ? ": " + String(error) : ""));
  } catch {
    return redact(line);
  }
}

export type Tunnel = {
  client: string;
  folder: string;
  server: string;
  // The plugin token that BB checks on every request.
  token: string;
  apiKey: string;
  tunnelId: string;
};

// The client runs as a child of BB, because BB may live in its own network
// namespace where a separate service cannot reach the loopback address.
export async function runTunnel(
  { client, folder, server, token, apiKey, tunnelId }: Tunnel,
  warn: (text: string) => void,
  signal: AbortSignal,
) {
  // Other users can read a command line, so both secrets stay out of it.
  const tokenFile = join(folder, "plugin-token");
  await writeFile(tokenFile, token, { mode: 0o600 });
  signal.throwIfAborted();
  const header = "x-bb-plugin-token: file:" + tokenFile;
  const child = spawn(
    client,
    [
      "run",
      "--mcp.server-url=" + server,
      "--mcp.extra-headers=" + header,
      "--mcp.discovery-extra-headers=" + header,
      "--mcp.oauth-discovery=disabled",
      "--health.unix-socket=" + socket(folder),
      "--log.level=warn",
      "--log.format=json",
    ],
    {
      cwd: folder,
      // Nothing else from the BB environment is passed on.
      env: {
        HOME: folder,
        PATH: "/usr/bin:/bin",
        CONTROL_PLANE_API_KEY: apiKey,
        CONTROL_PLANE_TUNNEL_ID: tunnelId,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  // A rejected key repeats the same line several times a second.
  let last: string | undefined;
  for (const input of [child.stdout, child.stderr])
    createInterface({ input }).on("line", (line) => {
      const text = warning(line);
      if (text && text !== last) warn((last = text));
    });
  let force: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    child.kill("SIGTERM");
    force = setTimeout(() => child.kill("SIGKILL"), 5000);
  };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    if (!signal.aborted) throw new Error("The tunnel client exited: " + code);
  } finally {
    clearTimeout(force);
    signal.removeEventListener("abort", stop);
  }
}

function health(socketPath: string, path: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const req = request({ socketPath, path, signal }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (part) => (body += part));
      res.on("end", () => resolve(body));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

export async function tunnelState(folder: string) {
  try {
    const signal = AbortSignal.timeout(3000);
    const path = socket(folder);
    const [control, ready] = await Promise.all([
      health(path, "/health/control-plane", signal),
      health(path, "/readyz", signal),
    ]);
    if (/probe (timed out|failed)/.test(ready))
      return "cannot reach this plugin";
    const { status, details } = JSON.parse(control);
    if (status === "ok") return "connected to OpenAI";
    return details?.consecutive_failures
      ? "OpenAI refuses the connection"
      : "connecting";
  } catch {
    return "not running";
  }
}
