import type { Diagnostic } from "../core/index.ts";

export class DataError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(diagnostics.map(({ severity, file, line, reason }) =>
      severity + " " + file + (line === undefined ? "" : ":" + line) + " " + reason
    ).join("\n"));
    this.name = "DataError";
  }
}

export function throwIfErrors(diagnostics: Diagnostic[]): void {
  diagnostics.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    return (a.line ?? 0) - (b.line ?? 0);
  });
  if (diagnostics.some(d => d.severity === "error")) throw new DataError(diagnostics);
}

// 保存側の列位置は BOM を含む原文に対するもの。
export function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}
