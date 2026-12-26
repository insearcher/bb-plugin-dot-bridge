import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";

const inflate = promisify(inflateRaw);
const version = "0.0.23";
const binary = "tunnel-client-runtime";
const executable = process.platform === "win32" ? binary + ".exe" : binary;
const prefix = "client-";
const timeout = 120_000;

export type Build = { url: string; sha256: string };
const build = (platform: string, sha256: string): Build => ({
  url: `https://github.com/openai/tunnel-client/releases/download/v${version}/${binary}-v${version}-${platform}.zip`,
  sha256,
});
// Checksums of the official release. A new version means a new plugin release.
const builds: Record<string, Build> = {
  "darwin-arm64": build(
    "darwin-arm64",
    "5fb7d5e74b655c7223e7f42e8ed3eea2e3544be98bfff4b4dddcd3848df4f870",
  ),
  "darwin-x64": build(
    "darwin-amd64",
    "f15338de9ec32acf76158603dd4e0d6a965c4880b73c96c54728965c90455eca",
  ),
  "linux-arm64": build(
    "linux-arm64",
    "ce2dd7b6b1a33ec09fdd6ea44879ed86ed1ff7170dc24f3b3ac7f31134e84fff",
  ),
  "linux-x64": build(
    "linux-amd64",
    "0283587a666e73943e6c1ecfc650e8b63eafa57aa1bd5a87aa6623d531bc8cbd",
  ),
  "win32-x64": build(
    "windows-amd64",
    "8e3ec48552c29c9c5fe030c6217afbbf0c92550821ff56b06e1aa89157e983ad",
  ),
  "win32-arm64": build(
    "windows-arm64",
    "1450571909ff50bba41d99d0039a580d97ff4d0d54732337226455daaa307469",
  ),
};
export const supported = (): Build | undefined =>
  builds[process.platform + "-" + process.arch];

export const clientPath = (folder: string) =>
  join(folder, prefix + version, executable);

// Node has no zip reader. The archive is read only after its checksum matches.
export async function unzip(zip: Buffer, name: string) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error("The archive is damaged");
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const names = zip.readUInt16LE(at + 28);
    const header = zip.readUInt32LE(at + 42);
    if (basename(zip.toString("utf8", at + 46, at + 46 + names)) === name) {
      const data =
        header +
        30 +
        zip.readUInt16LE(header + 26) +
        zip.readUInt16LE(header + 28);
      const body = zip.subarray(data, data + packed);
      return method === 0 ? body : inflate(body, { maxOutputLength: size });
    }
    at += 46 + names + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error("The archive has no " + name);
}

// Downloads the client once per version and returns its path.
export async function ensureClient(
  folder: string,
  { url, sha256 }: Build,
  signal: AbortSignal,
) {
  const path = clientPath(folder);
  if (
    await access(path).then(
      () => true,
      () => false,
    )
  )
    return path;
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });
  if (!response.ok)
    throw new Error(
      "Could not download the tunnel client: HTTP " + response.status,
    );
  const zip = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(zip).digest("hex") !== sha256)
    throw new Error("The tunnel client has a wrong checksum");
  const body = await unzip(zip, executable);
  const target = join(folder, prefix + version);
  await mkdir(target, { recursive: true, mode: 0o700 });
  // The final name appears only when the file is complete.
  await writeFile(path + ".part", body, { mode: 0o700 });
  await rename(path + ".part", path);
  for (const name of await readdir(folder))
    if (name.startsWith(prefix) && name !== prefix + version)
      await rm(join(folder, name), { recursive: true, force: true });
  return path;
}
