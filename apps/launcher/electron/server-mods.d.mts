export class ServerModsError extends Error {
  readonly code: 'INVALID_MANIFEST' | 'PROTECTED_PATH' | 'DOWNLOAD_FAILED' | 'VERIFY_FAILED';
  constructor(code: string, message: string, cause?: unknown);
}

export interface ServerModFile {
  path: string;
  size: number;
  sha256: string;
}

export interface ServerModsManifest {
  formatVersion: 1;
  version: string;
  files: ServerModFile[];
  plugins: string[];
  /** Base-game plugins (Creation Club) required but never downloaded. */
  basePlugins?: Array<{ name: string; size: number; sha256: string }>;
  /** Files older manifests listed and this one does not. */
  retiredFiles?: Array<{ path: string; sha256: string }>;
  totalBytes: number;
}

export interface HashCache {
  /** True when hash() would answer from the cache without reading the file. */
  isKnown?(fullPath: string, stat?: import('node:fs').Stats): boolean;
  hash(fullPath: string): Promise<string>;
  adopt(fromDir: string, toDir: string): number;
  save(): void;
}

export function isSafeRelativePath(rel: string): boolean;
export function validateManifest(manifest: unknown): ServerModsManifest;
export function createHashCache(cacheFile: string | null, opts?: { saveEvery?: number }): HashCache;
export function planServerModSync(input: {
  onProgress?: (p: { done: number; total: number; read: number }) => void;
  manifest: ServerModsManifest;
  gamePath: string;
  baseGamePath?: string;
  hashCache?: HashCache;
  /** List every file, present or not. */
  force?: boolean;
}): Promise<{ toDownload: ServerModFile[]; totalBytes: number; upToDate: number; missingBase: string[] }>;
export function installServerMods(input: {
  gamePath: string;
  baseUrl: string;
  toDownload: ServerModFile[];
  fetchImpl?: typeof fetch;
  onProgress?: (p: { file: string; index: number; count: number; bytesDone: number; bytesTotal: number }) => void;
  /** Test seam for retry waits. */
  sleep?: (ms: number) => Promise<void>;
  /** Attempts per file on 429/503/network errors (default 5). */
  maxAttempts?: number;
}): Promise<{ installed: string[] }>;
export const SERVER_PLUGINS_STATE_FILE: string;
export const RETIRED_SERVER_PLUGINS: readonly string[];
/** Drops plugins a previous sync managed that the server no longer sends; `removed` names them. */
export function enableServerPlugins(input: { gamePath: string; plugins: string[] }): { changed: boolean; removed: string[] };
export function orderCreationClub(input: { gamePath: string; profilePath: string; order: string[] }): { changed: boolean };
export function dataPathOf(gamePath: string, rel: string): string;
export const SERVER_FILES_STATE_FILE: string;
export const REMOVED_MODS_DIR: string;
export const REMOVED_KEEP_DAYS: number;
export function removeRetiredServerFiles(input: {
  gamePath: string;
  manifest: ServerModsManifest;
  hashCache?: HashCache;
  now?: number;
}): Promise<{ removed: string[]; failed: Array<{ path: string; error: string }>; backupDir: string | null }>;
export function recordServerFiles(input: { gamePath: string; manifest: ServerModsManifest }): void;
