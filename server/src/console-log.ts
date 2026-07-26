import * as fs from "node:fs";

const CHUNK_BYTES = 64 * 1024;
const MAX_FILTER_SCAN_BYTES = 5 * 1024 * 1024;
const NEWLINE = 0x0a;

export interface LogInfo {
  exists: boolean;
  sizeBytes: number;
  mtime: Date | null;
}

export function logInfo(logPath: string): LogInfo {
  try {
    const st = fs.statSync(logPath);
    return { exists: true, sizeBytes: st.size, mtime: st.mtime };
  } catch {
    return { exists: false, sizeBytes: 0, mtime: null };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function countNewlines(buf: Buffer): number {
  let n = 0;
  for (const byte of buf) if (byte === NEWLINE) n++;
  return n;
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Reads the tail of a file without loading the whole thing into memory. */
function readTailBytes(logPath: string, maxBytes: number, minNewlines: number): string {
  let fd: number;
  try {
    fd = fs.openSync(logPath, "r");
  } catch {
    return "";
  }
  try {
    const size = fs.fstatSync(fd).size;
    const floor = Math.max(0, size - maxBytes);
    let pos = size;
    const chunks: Buffer[] = [];
    let newlines = 0;
    while (pos > floor) {
      const len = Math.min(CHUNK_BYTES, pos - floor);
      pos -= len;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, pos);
      chunks.unshift(buf);
      newlines += countNewlines(buf);
      if (newlines > minNewlines) break;
    }
    // Decoding once at the end keeps multi-byte characters intact across chunks.
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Without `filter`, returns the last `lines` lines.
 * With `filter`, scans the tail of the file and returns the last `lines` matches.
 * The filter is a case-insensitive regular expression.
 */
export function readLog(logPath: string, lines: number, filter?: string): string[] {
  if (filter === undefined || filter === "") {
    const text = readTailBytes(logPath, Number.MAX_SAFE_INTEGER, lines);
    return splitLines(text).slice(-lines);
  }
  const re = new RegExp(filter, "i");
  const text = readTailBytes(logPath, MAX_FILTER_SCAN_BYTES, Number.MAX_SAFE_INTEGER);
  return splitLines(text)
    .filter((line) => re.test(line))
    .slice(-lines);
}

/**
 * Blocks until a line matching `pattern` is appended, or the timeout expires.
 * Only lines written after the call started are considered.
 * A file that shrinks is treated as a GMod restart and re-read from the start.
 */
export async function waitForLine(
  logPath: string,
  pattern: string,
  timeoutMs: number,
  contextLines = 3,
  pollMs = 200,
): Promise<{ line: string; context: string[] } | null> {
  const re = new RegExp(pattern, "i");
  const deadline = Date.now() + timeoutMs;
  let pos = logInfo(logPath).sizeBytes;
  let carry = "";
  const recent: string[] = [];

  for (;;) {
    const info = logInfo(logPath);
    if (info.exists) {
      if (info.sizeBytes < pos) {
        pos = 0;
        carry = "";
      }
      if (info.sizeBytes > pos) {
        const fd = fs.openSync(logPath, "r");
        let text: string;
        try {
          const len = info.sizeBytes - pos;
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, pos);
          pos = info.sizeBytes;
          text = carry + buf.toString("utf8");
        } finally {
          fs.closeSync(fd);
        }
        const parts = text.split(/\r?\n/);
        carry = parts.pop() ?? "";
        for (const line of parts) {
          recent.push(line);
          if (recent.length > contextLines + 1) recent.shift();
          if (re.test(line)) return { line, context: [...recent] };
        }
      }
    }
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}
