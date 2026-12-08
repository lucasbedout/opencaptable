// OCF packages on disk: a zip holding OCF_MANIFEST_FILE plus the files it lists (spec layout), or a
// lone manifest .json that lists no other file. Reading checks sizes, the manifest's file_type and
// version, each listed file's file_type and md5, and never follows a path outside the zip.
import JSZip from "jszip";
import { createHash } from "node:crypto";
import { OCF_FILE_LISTS, type OcfFileList, type OcfManifest, type OcfObject, type OcfPackage } from "./types";
import { MANIFEST_FILE, serialize } from "./export";

export class OcfError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Zip the files of an export (manifest at the root, as in the OCF samples). */
export async function zipOcf(files: Record<string, unknown>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, serialize(content));
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

export const MAX_OCF_ENTRIES = 200;
export const MAX_OCF_UNZIPPED = 20 * 1024 * 1024;

export function isOcfFileName(name: string): boolean {
  const n = name.toLowerCase();
  return n.endsWith(".zip") || n.endsWith(".json");
}

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new OcfError(`${what} is not valid JSON.`);
  }
}

const isManifest = (v: unknown): v is OcfManifest =>
  !!v && typeof v === "object" && (v as { file_type?: unknown }).file_type === "OCF_MANIFEST_FILE";

/** "a/b/./c.json", relative to the manifest's folder; null when it leaves the package. */
function resolvePath(dir: string, path: string): string | null {
  const parts = `${dir}${path}`.replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(p);
  }
  return out.join("/");
}

function checkManifest(m: OcfManifest, warnings: string[]) {
  if (!m.issuer || typeof m.issuer !== "object") throw new OcfError("The OCF manifest has no issuer.");
  if (typeof m.ocf_version !== "string") throw new OcfError("The OCF manifest has no ocf_version.");
  if (!m.ocf_version.startsWith("1.")) throw new OcfError(`OCF version ${m.ocf_version} is not supported (1.x only).`);
  if (m.ocf_version !== "1.2.0") warnings.push(`This package uses OCF ${m.ocf_version}; it was read with the 1.2.0 rules.`);
}

function itemsOf(content: unknown, expected: string, name: string): OcfObject[] {
  const c = content as { file_type?: unknown; items?: unknown };
  if (!c || typeof c !== "object" || c.file_type !== expected) throw new OcfError(`${name} is not an ${expected}.`);
  if (!Array.isArray(c.items)) throw new OcfError(`${name} has no items list.`);
  return c.items.filter((i): i is OcfObject => !!i && typeof i === "object" && typeof (i as OcfObject).object_type === "string");
}

const emptyObjects = () => Object.fromEntries(Object.keys(OCF_FILE_LISTS).map((k) => [k, []])) as unknown as Record<OcfFileList, OcfObject[]>;

/** Parse an uploaded OCF package. Warnings are things read but worth telling the admin. */
export async function readOcfPackage(fileName: string, bytes: Uint8Array): Promise<{ pkg: OcfPackage; warnings: string[] }> {
  const warnings: string[] = [];
  const objects = emptyObjects();
  if (!isZip(bytes)) {
    if (!fileName.toLowerCase().endsWith(".json")) throw new OcfError("This is not a zip file.");
    const m = parseJson(new TextDecoder().decode(bytes), "The file");
    if (!isManifest(m)) throw new OcfError("This JSON is not an OCF manifest (file_type OCF_MANIFEST_FILE).");
    checkManifest(m, warnings);
    const listed = (Object.keys(OCF_FILE_LISTS) as OcfFileList[]).some((k) => Array.isArray(m[k]) && (m[k] as unknown[]).length > 0);
    if (listed) throw new OcfError("This manifest lists other OCF files: upload the whole package as a .zip.");
    return { pkg: { manifest: m, objects }, warnings };
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new OcfError("The zip file cannot be opened.");
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length > MAX_OCF_ENTRIES) throw new OcfError(`The zip holds ${entries.length} files; the limit is ${MAX_OCF_ENTRIES}.`);
  // Sizes declared in the zip directory, checked before anything is inflated.
  const declared = entries.reduce((s, f) => s + Number((f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0);
  if (declared > MAX_OCF_UNZIPPED) throw new OcfError("The zip is too large once unpacked (20 MB max).");
  let read = 0;
  const text = async (f: JSZip.JSZipObject) => {
    const s = await f.async("string");
    read += s.length;
    if (read > MAX_OCF_UNZIPPED) throw new OcfError("The zip is too large once unpacked (20 MB max).");
    return s;
  };

  // The manifest: the .json whose file_type is OCF_MANIFEST_FILE (usually Manifest.ocf.json at the root).
  const jsons = entries.filter((f) => f.name.toLowerCase().endsWith(".json") && !f.name.startsWith("__MACOSX/"));
  const ordered = [...jsons].sort((a, b) => Number(/manifest/i.test(b.name)) - Number(/manifest/i.test(a.name)) || a.name.length - b.name.length);
  let manifest: OcfManifest | null = null;
  let manifestPath = "";
  for (const f of ordered) {
    const v = parseJson(await text(f), f.name);
    if (isManifest(v)) {
      manifest = v;
      manifestPath = f.name;
      break;
    }
  }
  if (!manifest) throw new OcfError("No OCF manifest (file_type OCF_MANIFEST_FILE) in this zip.");
  checkManifest(manifest, warnings);
  const dir = manifestPath.includes("/") ? manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1) : "";

  for (const [key, fileType] of Object.entries(OCF_FILE_LISTS) as [OcfFileList, string][]) {
    const refs = manifest[key];
    if (refs === undefined) continue;
    if (!Array.isArray(refs)) throw new OcfError(`${key} in the manifest must be a list.`);
    for (const ref of refs as { filepath?: unknown; md5?: unknown }[]) {
      const path = typeof ref?.filepath === "string" ? resolvePath(dir, ref.filepath) : null;
      const f = path ? zip.file(path) : null;
      if (!path || !f) throw new OcfError(`The manifest lists ${String(ref?.filepath ?? "a file")}, which is not in the zip.`);
      const raw = await text(f);
      const sum = createHash("md5").update(raw).digest("hex");
      if (typeof ref.md5 === "string" && ref.md5.toLowerCase() !== sum) warnings.push(`${path}: its md5 does not match the manifest (the file was changed after export).`);
      objects[key].push(...itemsOf(parseJson(raw, path), fileType, path));
    }
  }
  return { pkg: { manifest, objects }, warnings };
}

export { MANIFEST_FILE };
