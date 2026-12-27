// Shared, bounded local input for tools. Reports and logs are data, never instructions.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safePath, sensitivePath } from "./change-review.mjs";

export const hash = value => createHash("sha256").update(value).digest("hex");
export const plain = obj => obj !== null && typeof obj === "object" && !Array.isArray(obj);
export { sensitivePath };

export function fileInfo(root, name) {
  if (!safePath(name) || sensitivePath(name)) throw Error("Expected a non-sensitive, project-relative path");
  let current = root, stat;
  for (const part of name.split("/")) {
    current = path.join(current, part);
    try { stat = fs.lstatSync(current); } catch { throw Error("Project file is unavailable: " + name); }
    if (stat.isSymbolicLink()) throw Error("Symbolic links are out of scope");
  }
  if (!stat.isFile() || fs.realpathSync(current) !== current) throw Error("Expected a regular file in the project");
  return { full: current, stat };
}

export function readLocal(root, name, limit = 1024 * 1024) {
  const { full, stat } = fileInfo(root, name);
  if (stat.size > limit) throw Error("Input file exceeds the byte limit");
  const fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const actual = fs.fstatSync(fd);
    if (actual.dev !== stat.dev || actual.ino !== stat.ino || !actual.isFile() || actual.size > limit) throw Error("File changed while being read");
    const bytes = Buffer.alloc(actual.size + 1);
    let n = 0;
    while (n < bytes.length) {
      const count = fs.readSync(fd, bytes, n, bytes.length - n, null);
      if (!count) break;
      n += count;
    }
    if (n !== actual.size) throw Error("File changed while being read");
    const data = bytes.subarray(0, n);
    if (data.includes(0)) throw Error("Binary input is unsupported");
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data), sha: hash(data), stat: actual, full };
  } finally { fs.closeSync(fd); }
}

export function jsonFile(root, name) {
  const { text, sha } = readLocal(root, name);
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw Error("Expected valid JSON in " + name); }
  if (!plain(value)) throw Error("Expected a JSON object in " + name);
  return { value, sha };
}
