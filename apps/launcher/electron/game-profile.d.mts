export const PROFILE_DIR: string;
export const PROFILE_INIS: readonly string[];
export const SHARED_DIRS: readonly string[];
export class ProfileError extends Error {
  code: string;
  details?: unknown;
}
export function profileRoot(gamePath: string): string;
export function profileDocsDir(gamePath: string): string;
export function hasOpenSession(gamePath: string): boolean;
export function listProfileGameFiles(gamePath: string): string[];
export function deploySession(input: { gamePath: string; docsDir: string; now?: number }): { deployed: number; setAside: number };
export function undeploySession(input: { gamePath: string }): { returned: number; restored: number; captured: number };
export function migrateIntoProfile(input: { gamePath: string; skseRootFiles?: string[] }): { migrated: boolean; moved: number };
export function seedProfileInis(input: { gamePath: string; docsDir: string }): string;
export function resolveDataFile(gamePath: string, name: string): string;
export function listSessionData(gamePath: string): string[];
