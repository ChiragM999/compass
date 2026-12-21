import { URL, URLSearchParams } from 'node:url';
import type { Agent } from 'node:https';
import { spawn } from 'node:child_process';
import { shell, app } from 'electron';
import type Electron from 'electron';
import type {
  AuthFlowType,
  MongoDBOIDCError,
  MongoDBOIDCPlugin,
  MongoDBOIDCPluginOptions,
} from '@mongodb-js/oidc-plugin';
import type * as OidcPlugin from '@mongodb-js/oidc-plugin';
import type * as DevtoolsConnect from '@mongodb-js/devtools-connect';
import type { HadronIpcMain } from '@mongodb-js/hadron-ipc';
import { ipcMain } from '@mongodb-js/hadron-ipc';
import { createLogger, mongoLogId } from '@mongodb-js/compass-logging';
import { createIpcTrack } from '@mongodb-js/compass-telemetry';
import type { RequestInit, Response } from '@mongodb-js/devtools-proxy-support';
import { SecretStore } from './secret-store';
import { OidcPluginLogger } from './oidc-plugin-logger';
import type {
  AtlasServiceBackendPreset,
  AtlasUserInfo,
  AtlasServiceConfig,
} from './util';
import {
  throwIfNotOk,
  throwIfNetworkTrafficDisabled,
  throwIfAtlasSignInDisabled,
  getAtlasConfigForPreset,
  getTrackingUserInfo,
  getJWTTokenPayload,
} from './util';
import { ATLAS_ADMIN_API_AUTH_ENDPOINTS } from './atlas-admin-api-auth-endpoints';

const { log } = createLogger('COMPASS-ATLAS-SERVICE');
const track = createIpcTrack();

const REDIRECT_URI = 'http://127.0.0.1:0/compass/oauth/callback';

const TOKEN_TYPE_TO_HINT = {
  accessToken: 'access_token',
  refreshToken: 'refresh_token',
} as const;

interface CompassAuthHTTPClient {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

export type CompassAuthServiceOptions = {
  getAtlasServiceBackendPreset(): AtlasServiceBackendPreset | undefined;
  isNetworkTrafficAllowed(): boolean;
  isAtlasSignInEnabled(): boolean;
  getBrowserCommandForOIDCAuth(): string | undefined;
  onSignIn(auid: string): Promise<void>;
};

export class CompassAuthService {
  private constructor() {
    // singleton
  }

  private static initPromise: Promise<void> | null = null;

  private static httpClient: CompassAuthHTTPClient;

  private static oidcPluginLogger = new OidcPluginLogger();

  private static plugin: MongoDBOIDCPlugin | null = null;

  private static loadPlugin: (() => Promise<MongoDBOIDCPlugin>) | null = null;

  private static currentUser: AtlasUserInfo | null = null;

  private static signInPromise: Promise<AtlasUserInfo> | null = null;

  private static getUserAgent = () => `${app.getName()}/${app.getVersion()}`;

  private static fetch = async (
    url: string,
    init: RequestInit = {}
  ): Promise<Response> => {
    this.throwIfNetworkTrafficDisabled();
    // @ts-expect-error node-fetch types `signal` without throwIfAborted; remove once devtools-proxy-support exports a RequestInit with the global AbortSignal
    init.signal?.throwIfAborted();
    log.info(
      mongoLogId(1_001_000_299),
      'AtlasService',
      'Making an unauthenticated fetch',
      { url }
    );
    try {
      const res = await this.httpClient.fetch(url, {
        ...init,
        headers: {
          ...init.headers,
          'User-Agent': this.getUserAgent(),
        },
      });
      await throwIfNotOk(res);
      return res;
    } catch (err) {
      log.info(mongoLogId(1_001_000_301), 'AtlasService', 'Fetch errored', {
        url,
        err,
      });
      throw err;
    }
  };

  private static secretStore = new SecretStore();

  private static ipcMain:
    Pick<HadronIpcMain, 'createHandle' | 'handle' | 'broadcast'> | undefined =
    ipcMain;

  private static options: CompassAuthServiceOptions;
  private static config: AtlasServiceConfig;

  private static openExternal(url: string) {
    const browserCommandForOIDCAuth =
      this.options.getBrowserCommandForOIDCAuth();
    if (browserCommandForOIDCAuth) {
      // NB: While it's possible to pass `openBrowser.command` option directly
      // to oidc-plugin properties, it's not possible to do dynamically. To
      // avoid recreating oidc-plugin every time user changes
      // `browserCommandForOIDCAuth` preference (which will cause loosing
      // internal plugin auth state), we copy oidc-plugin `openBrowser.command`
      // option handling to our openExternal method
      const child = spawn(browserCommandForOIDCAuth, [url], {
        shell: true,
        stdio: 'ignore',
        detached: true,
      });
      child.unref();
      return child;
    }
    return shell.openExternal(url);
  }

  private static getAllowedAuthFlows(): AuthFlowType[] {
    if (!this.signInPromise) {
      throw new Error(
        'Auth flows are not allowed when sign in is not triggered by user'
      );
    }
    return ['auth-code'];
  }

  private static createMongoDBOIDCPlugin = async (
    options: MongoDBOIDCPluginOptions
  ): Promise<MongoDBOIDCPlugin> => {
    // Signing out replaces the logger, keep the one this plugin was created for
    const logger = this.oidcPluginLogger;
    const oidcPlugin: typeof OidcPlugin = await import(
      // @ts-expect-error the types of this package don't cover its esm entry point
      '@mongodb-js/oidc-plugin'
    );
    const devtoolsConnect: typeof DevtoolsConnect = await import(
      // @ts-expect-error same as above
      '@mongodb-js/devtools-connect'
    );
    oidcPlugin.hookLoggerToMongoLogWriter(logger, log.unbound, 'AtlasService');
    return oidcPlugin.createMongoDBOIDCPlugin({
      ...options,
      redirectServerRequestHandler:
        devtoolsConnect.oidcServerRequestHandler.bind(null, {
          productName: 'Compass',
          productDocsLink: 'https://www.mongodb.com/docs/compass',
        }),
    });
  };

  // The plugin brings in an http server and an OpenID client, so it is created
  // with the first token request instead of at startup
  private static setupPlugin(
    serializedState?: string | (() => Promise<string | undefined>)
  ) {
    let loading: Promise<MongoDBOIDCPlugin> | undefined;
    const load = async () => {
      try {
        const state =
          typeof serializedState === 'function'
            ? await serializedState()
            : serializedState;
        const plugin = await this.createPlugin(state);
        if (this.loadPlugin !== loadPlugin) {
          // The service was reset while this plugin was loading, it must not
          // replace the new one or continue to sign in
          await plugin.destroy();
          throw new Error('Atlas service was reset while signing in');
        }
        return (this.plugin = plugin);
      } catch (err) {
        // Let the next request try again
        loading = undefined;
        throw err;
      }
    };
    const loadPlugin = () => (loading ??= load());
    this.plugin = null;
    this.loadPlugin = loadPlugin;
  }

  private static async createPlugin(
    serializedState?: string
  ): Promise<MongoDBOIDCPlugin> {
    // Allows tests to extend or disable (with `0`) the time the oidc-plugin
    // waits for the opened browser to reach the auth URL. The default is 10s which
    // may be too short for E2E tests, causing flaky failures.
    const openBrowserTimeoutOverride =
      process.env.COMPASS_OIDC_OPEN_BROWSER_TIMEOUT_OVERRIDE;

    return await this.createMongoDBOIDCPlugin({
      skipNonceInAuthCodeRequest: true,
      defaultScopes: ['offline_access'],
      discoveryAlgorithm: 'oauth2',
      redirectURI: REDIRECT_URI,
      openBrowser: async ({ url }) => {
        await this.openExternal(url);
      },
      ...(openBrowserTimeoutOverride !== undefined && {
        openBrowserTimeout: Number(openBrowserTimeoutOverride),
      }),
      allowedFlows: this.getAllowedAuthFlows.bind(this),
      logger: this.oidcPluginLogger,
      serializedState,
      customFetch: this
        .fetch as unknown as MongoDBOIDCPluginOptions['customFetch'],
    });
  }

  static init(
    options: CompassAuthServiceOptions,
    httpClient: CompassAuthHTTPClient
  ): Promise<void> {
    this.httpClient = httpClient;
    this.options = options;
    this.config = getAtlasConfigForPreset(
      options.getAtlasServiceBackendPreset() ?? 'atlas'
    );
    return (this.initPromise ??= (async () => {
      if (this.ipcMain) {
        this.ipcMain.createHandle('AtlasService', this, [
          'getUserInfo',
          'isAuthenticated',
          'signIn',
          'signOut',
        ]);
      }
      this.attachOidcPluginLoggerEvents();
      log.info(
        mongoLogId(1_001_000_210),
        'AtlasService',
        'Atlas service initialized',
        { config: this.config }
      );
      if (!this.options.isAtlasSignInEnabled()) {
        this.setupPlugin(() => this.secretStore.getState());
        return;
      }
      const serializedState = await this.secretStore.getState();
      this.setupPlugin(serializedState);
      if (serializedState) {
        await this.restoreCurrentUser();
      }
    })());
  }

  private static throwIfNetworkTrafficDisabled() {
    throwIfNetworkTrafficDisabled(this.options.isNetworkTrafficAllowed());
  }

  private static throwIfAtlasSignInDisabled() {
    throwIfAtlasSignInDisabled(this.options.isAtlasSignInEnabled());
  }

  private static async requestOAuthToken({
    signal,
  }: { signal?: AbortSignal } = {}) {
    signal?.throwIfAborted();
    this.throwIfNetworkTrafficDisabled();
    // Even if we still have a usable token stored, we should not to use it
    // when Atlas sign in is disabled for the organization
    this.throwIfAtlasSignInDisabled();

    const plugin = this.plugin ?? (await this.loadPlugin?.());

    if (!plugin) {
      throw new Error(
        'Trying to use the oidc-plugin before service is initialised'
      );
    }

    return plugin.mongoClientOptions.authMechanismProperties.OIDC_HUMAN_CALLBACK(
      {
        idpInfo: {
          clientId: this.config.atlasLogin.clientId,
          issuer: this.config.atlasLogin.issuer,
        },
        // Required driver specific stuff
        version: 1,
        // While called timeoutContext, this is actually an abort signal that
        // plugin will listen to, not a timeout
        timeoutContext: signal,
      }
    );
  }

  private static attachOidcPluginLoggerEvents() {
    this.oidcPluginLogger.on('mongodb-oidc-plugin:refresh-failed', () => {
      this.currentUser = null;
      this.oidcPluginLogger.emit('atlas-service-token-refresh-failed');
      this.ipcMain?.broadcast('atlas-service-token-refresh-failed');
    });
    this.oidcPluginLogger.on('mongodb-oidc-plugin:refresh-succeeded', () => {
      this.oidcPluginLogger.emit('atlas-service-token-refreshed');
      this.ipcMain?.broadcast('atlas-service-token-refreshed');
    });
    this.oidcPluginLogger.on('atlas-service-signed-out', () => {
      this.ipcMain?.broadcast('atlas-service-signed-out');
    });
  }

  /**
   * Compass cannot use the introspect endpoint as it's a protected resource and Compass is an unauthenticated client.
   * This method returns the last known state, which might be corrected if the next token refresh fails.
   */
  static async isAuthenticated({
    signal,
  }: { signal?: AbortSignal } = {}): Promise<boolean> {
    signal?.throwIfAborted();
    if (!this.options.isAtlasSignInEnabled()) {
      return false;
    }
    await this.initPromise;
    return !!this.currentUser;
  }

  static async restoreCurrentUser(): Promise<void> {
    try {
      const accessToken = await this.maybeGetToken({
        tokenType: 'accessToken',
        _skipWaitingForInit: true,
      });
      if (!accessToken) {
        this.currentUser = null;
        log.info(
          mongoLogId(1_001_000_437),
          'AtlasService',
          'Did not restore sign in state',
          { reason: 'No usable access token' }
        );
        return;
      }
      this.currentUser = this.getUserInfoFromAccessToken(accessToken);
      log.info(
        mongoLogId(1_001_000_438),
        'AtlasService',
        'Restored sign in state from stored token'
      );
    } catch {
      this.currentUser = null;
      log.info(
        mongoLogId(1_001_000_439),
        'AtlasService',
        'Did not restore sign in state',
        { reason: 'Failed to parse access token' }
      );
    }
  }

  static async signIn({
    signal,
  }: { signal?: AbortSignal } = {}): Promise<AtlasUserInfo> {
    if (this.signInPromise) {
      return this.signInPromise;
    }
    try {
      this.signInPromise = (async () => {
        signal?.throwIfAborted();
        this.throwIfNetworkTrafficDisabled();
        this.throwIfAtlasSignInDisabled();

        log.info(mongoLogId(1_001_000_218), 'AtlasService', 'Starting sign in');

        const startedAt = Date.now();

        try {
          const tokens = await this.requestOAuthToken({ signal });
          this.currentUser = this.getUserInfoFromAccessToken(
            tokens.accessToken
          );
          log.info(
            mongoLogId(1_001_000_219),
            'AtlasService',
            'Signed in successfully'
          );
          const { auid } = getTrackingUserInfo(this.currentUser);
          await this.options.onSignIn(auid);
          track('Atlas Sign In Success', {
            auid,
            duration: Date.now() - startedAt,
          });
          return this.currentUser;
        } catch (err) {
          const error = err as Error & Partial<MongoDBOIDCError>;
          track('Atlas Sign In Error', {
            error: error.message,
            error_code: error.codeName ?? error.name,
          });
          log.error(
            mongoLogId(1_001_000_220),
            'AtlasService',
            'Failed to sign in',
            { error: (err as Error).stack }
          );
          throw err;
        }
      })();
      return await this.signInPromise;
    } finally {
      this.signInPromise = null;
    }
  }

  static async signOut(): Promise<void> {
    const userInfo = this.currentUser;
    if (!userInfo) {
      throw new Error("Can't sign out if not signed in yet");
    }

    const loadPlugin = this.loadPlugin;
    const refreshToken = await this.maybeGetToken({
      tokenType: 'refreshToken',
    });
    if (this.loadPlugin !== loadPlugin) {
      return;
    }

    const plugin = this.plugin;
    this.oidcPluginLogger.removeAllListeners();
    this.oidcPluginLogger = new OidcPluginLogger();
    this.attachOidcPluginLoggerEvents();
    this.setupPlugin();
    this.currentUser = null;

    const clearStoredState = this.secretStore.setState(undefined);
    this.oidcPluginLogger.emit('atlas-service-signed-out');
    track('Atlas Sign Out', getTrackingUserInfo(userInfo));

    const revoke = refreshToken
      ? this.revokeToken(refreshToken, 'refreshToken').catch(() => {
          log.error(
            mongoLogId(1_001_000_393),
            'AtlasService',
            'Failed to revoke refresh token'
          );
        })
      : undefined;
    await Promise.all([clearStoredState, plugin?.destroy(), revoke]);
  }

  // For every case where we request token, if requesting token fails we still
  // want to send request to the backend to get a properly formatted backend
  // error instead of oidc-plugin errors
  static async maybeGetToken({
    tokenType,
    signal,
    _skipWaitingForInit = false,
  }: {
    tokenType?: 'accessToken' | 'refreshToken';
    signal?: AbortSignal;
    /**
     * @internal Only for use by `restoreCurrentUser`, which runs inside the
     * `initPromise` executor and would deadlock awaiting it.
     */
    _skipWaitingForInit?: boolean;
  }): Promise<string | undefined> {
    try {
      if (!_skipWaitingForInit) await this.initPromise;
      tokenType ??= 'accessToken';
      const token = await this.requestOAuthToken({ signal });
      return token[tokenType];
    } catch {
      // noop, just return undefined
    }
  }

  static async getUserInfo({
    signal: _signal,
  }: { signal?: AbortSignal } = {}): Promise<AtlasUserInfo> {
    // For now, the server is oauth only, so the user info is just a static sub from the access token.
    // Keeping this method for future when we might have more user info available
    if (!this.currentUser) {
      throw new Error('User info is not available, user is not signed in');
    }
    return Promise.resolve(this.currentUser);
  }

  private static getUserInfoFromAccessToken(
    accessToken: string
  ): AtlasUserInfo {
    try {
      const { sub } = getJWTTokenPayload(accessToken);
      if (typeof sub !== 'string') {
        throw new Error('Invalid sub claim in access token');
      }
      return { sub };
    } catch (err) {
      throw new Error('Failed to parse access token', err as Error);
    }
  }

  static async revoke({
    signal,
    tokenType = 'accessToken',
  }: {
    signal?: AbortSignal;
    tokenType?: 'accessToken' | 'refreshToken';
  } = {}): Promise<void> {
    this.throwIfNetworkTrafficDisabled();
    const token = await this.maybeGetToken({ signal, tokenType });
    await this.revokeToken(token ?? '', tokenType, signal);
  }

  private static async revokeToken(
    token: string,
    tokenType: 'accessToken' | 'refreshToken',
    signal?: AbortSignal
  ): Promise<void> {
    this.throwIfNetworkTrafficDisabled();
    // TODO(COMPASS-7094): use the discovery endpoint instead of hardcoding this
    const url = new URL(`${this.config.atlasLogin.issuer}/tokens/revoke`);

    await this.fetch(url.toString(), {
      method: 'POST',
      body: new URLSearchParams([
        ['token', token ?? ''],
        ['token_type_hint', TOKEN_TYPE_TO_HINT[tokenType]],
        ['client_id', this.config.atlasLogin.clientId],
      ]),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      signal,
    });

    log.info(
      mongoLogId(1_001_000_394),
      'AtlasService',
      'Signed out successfully'
    );
  }

  static async onExit() {
    const plugin = this.plugin;
    try {
      if (plugin) {
        const state = await plugin.serialize();
        if (this.plugin === plugin) {
          await this.secretStore.setState(state);
        }
      }
      await this.secretStore.flush();
    } catch (err) {
      log.warn(
        mongoLogId(1_001_000_221),
        'AtlasService',
        'Failed to save auth state',
        { error: (err as Error).stack }
      );
    }
  }

  static isAuthenticatedAtlasAdminApiRequest({
    url,
  }: {
    url: string;
  }): boolean {
    const parsedUrl = new URL(url);
    return (
      parsedUrl.origin === new URL(this.config.atlasAdminApiBaseUrl).origin &&
      ATLAS_ADMIN_API_AUTH_ENDPOINTS.some((endpoint) => {
        if (typeof endpoint === 'string') {
          return parsedUrl.pathname === endpoint;
        }
        return endpoint.test(parsedUrl.pathname);
      })
    );
  }

  static async handleAuthHeaders({
    requestHeaders,
    url,
  }: Pick<
    Electron.OnBeforeSendHeadersListenerDetails,
    'requestHeaders' | 'url'
  >): Promise<Electron.OnBeforeSendHeadersListenerDetails['requestHeaders']> {
    if (requestHeaders['X-Compass-Auth'] !== 'true') {
      return requestHeaders;
    }

    if (!this.isAuthenticatedAtlasAdminApiRequest({ url }))
      throw new Error('Invalid authenticated request URL.');

    const newHeaders = { ...requestHeaders };
    const token = await this.maybeGetToken({
      tokenType: 'accessToken',
    });
    if (token) {
      newHeaders.Authorization = `Bearer ${token}`;
    }

    delete newHeaders['X-Compass-Auth'];
    log.info(mongoLogId(1_001_000_248), 'AtlasService', 'Added auth headers', {
      url,
    });

    return newHeaders;
  }
}
