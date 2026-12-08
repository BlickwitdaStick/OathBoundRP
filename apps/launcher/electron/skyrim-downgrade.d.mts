export const SKYRIM_1170: {
  app: string;
  buildId: string;
  depots: ReadonlyArray<{ readonly id: string; readonly manifest: string; readonly bytes: number }>;
};
export class DowngradeError extends Error {}
export interface DowngradeProgress {
  phase: 'steam-exit' | 'download' | 'verify' | 'copy' | 'done';
  index?: number;
  count?: number;
  done?: number;
  total?: number;
}
export function steamPathFromRegOutput(out: string): string | null;
export function findSteamRoot(opts?: { run?: unknown; exists?: (p: string) => boolean }): Promise<string | null>;
export function steamappsDirOf(gamePath: string): string | null;
export function patchAppManifest(text: string): string;
export function depotDir(steamRoot: string, depotId: string): string;
export function copyScript(opts: { sources: string[]; dest: string; exitFile: string }): string;
export function backupGameFiles(gamePath: string): { dir: string; saved: string[] };
export function downgradeThroughSteam(opts: {
  gamePath: string;
  workDir: string;
  onProgress?: (p: DowngradeProgress) => void;
  deps?: Record<string, unknown>;
}): Promise<{ backupDir: string; warnings: string[] }>;
export function restoreSteamUpdates(gamePath: string): { changed: boolean; reason?: 'not-steam' | 'no-manifest' };
