export const CONNECTION_SETTINGS_ERROR_CODES: Readonly<{
  INVALID_GAME_PATH: 'INVALID_GAME_PATH';
  EMPTY_TICKET: 'EMPTY_TICKET';
  INVALID_SERVER_HOST: 'INVALID_SERVER_HOST';
  INVALID_SERVER_PORT: 'INVALID_SERVER_PORT';
  INVALID_EXISTING_JSON: 'INVALID_EXISTING_JSON';
  INVALID_EXISTING_SHAPE: 'INVALID_EXISTING_SHAPE';
  WRITE_FAILED: 'WRITE_FAILED';
  VERIFY_FAILED: 'VERIFY_FAILED';
}>;

export type ConnectionSettingsErrorCode =
  (typeof CONNECTION_SETTINGS_ERROR_CODES)[keyof typeof CONNECTION_SETTINGS_ERROR_CODES];

export class ConnectionSettingsError extends Error {
  readonly code: ConnectionSettingsErrorCode;
  constructor(
    code: keyof typeof CONNECTION_SETTINGS_ERROR_CODES,
    message: string,
    cause?: unknown
  );
}

export interface PrepareConnectionSettingsInput {
  gamePath: string;
  ticket: string;
  serverIp: string;
  serverPort: number | string;
  discordId?: string;
  /** Label shown in the stock client's main-menu authorization widget. */
  displayName?: string | null;
  /** Panel address for the main-menu character select (Data/Platform/UI/oathbound-session.js). */
  panelUrl?: string;
}

export interface RemoteAuthData {
  session: string;
  masterApiId: number;
  discordUsername: string;
  discordDiscriminator: null;
  discordAvatar: null;
}

export function buildRemoteAuthData(input: { ticket: string; displayName?: string | null }): RemoteAuthData;
export function buildMenuSessionScript(input: { ticket: string; panelUrl: string }): string;
export function serializeRemoteAuthData(authData: Record<string, unknown>): string;
export function parseRemoteAuthData(contents: string): Record<string, unknown> | null;

export interface PreparedConnectionSettings {
  configPath: string;
  clientSettingsPath: string;
  /** Data/Platform/PluginsNoLoad/auth-data-no-load.js */
  authDataPath: string;
  /** Data/Platform/UI/oathbound-session.js, or null when it was not written */
  menuSessionPath: string | null;
  config: Record<string, unknown>;
  clientSettings: Record<string, unknown>;
}

export function prepareConnectionSettings(
  input: PrepareConnectionSettingsInput
): PreparedConnectionSettings;
