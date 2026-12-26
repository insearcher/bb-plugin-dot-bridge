import { spawn } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { request, type RequestOptions } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";

const socket = (folder: string) => join(folder, "health.sock");
const windows = process.platform === "win32";
const healthFile = (folder: string) => join(folder, "health.url");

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
  const tokenFile = join(folder, "plugin-token");
  if (windows) await rm(healthFile(folder), { force: true });
  else await writeFile(tokenFile, token, { mode: 0o600 });
  signal.throwIfAborted();
  const header =
    "x-bb-plugin-token: " +
    (windows ? "env:BB_PLUGIN_TOKEN" : "file:" + tokenFile);
  const child = spawn(
    client,
    [
      "run",
      "--mcp.server-url=" + server,
      "--mcp.extra-headers=" + header,
      "--mcp.discovery-extra-headers=" + header,
      "--mcp.oauth-discovery=disabled",
      ...(windows
        ? [
            "--health.listen-addr=127.0.0.1:0",
            "--health.url-file=" + healthFile(folder),
          ]
        : ["--health.unix-socket=" + socket(folder)]),
      "--log.level=warn",
      "--log.format=json",
    ],
    {
      cwd: folder,
      windowsHide: true,
      env: {
        ...(windows
          ? { SystemRoot: process.env.SystemRoot, BB_PLUGIN_TOKEN: token }
          : { HOME: folder, PATH: "/usr/bin:/bin" }),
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
    if (windows) await rm(healthFile(folder), { force: true });
  }
}

async function healthEndpoint(folder: string): Promise<RequestOptions> {
  if (!windows) return { socketPath: socket(folder) };
  const url = await readFile(healthFile(folder), "utf8");
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(url.trim());
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
    throw new Error("Invalid local health address");
  return { host: "127.0.0.1", port: Number(match[1]) };
}

function health(endpoint: RequestOptions, path: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const req = request({ ...endpoint, path, signal }, (res) => {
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
    const endpoint = await healthEndpoint(folder);
    const [control, ready] = await Promise.all([
      health(endpoint, "/health/control-plane", signal),
      health(endpoint, "/readyz", signal),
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
