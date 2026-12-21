import type { AllPreferences } from '@mongodb-js/compass-preferences-model';
import type { BrowserWindow } from 'electron';
import { dialog } from 'electron';
import { checkConnectionStringPolicy } from '@mongodb-js/connection-string-policy';
import { createLogger, mongoLogId } from '@mongodb-js/compass-logging';
import { redactConnectionString } from 'mongodb-connection-string-url';
import { UUID } from 'bson';
import COMPASS_ICON from './icon';

const { log } = createLogger('COMPASS-AUTO-CONNECT-MAIN');

export type AutoConnectPreferences = Partial<
  Pick<
    AllPreferences,
    | 'file'
    | 'positionalArguments'
    | 'passphrase'
    | 'username'
    | 'password'
    | 'trustedConnectionString'
  >
> & { shouldAutoConnect: boolean };

// What @mongodb-js/connection-string-policy can flag by name. An unescaped "&"
// in a password turns the rest of it into an "option name", so any other name
// must never reach the prompt, the terminal or the log.
const RISKY_OPTIONS = new Set([
  'ssl/tls',
  'allowPartialTrustChain',
  'ALPNProtocols',
  'auth',
  'autoEncryption',
  'ca',
  'checkServerIdentity',
  'ciphers',
  'crl',
  'ecdhCurve',
  'keepAliveInitialDelay',
  'lookup',
  'minDHSize',
  'mongodbLogComponentSeverities',
  'mongodbLogMaxDocumentLength',
  'mongodbLogPath',
  'pkFactory',
  'proxyHost',
  'proxyPort',
  'raw',
  'rejectUnauthorized',
  'secureContext',
  'secureProtocol',
  'serializeFunctions',
  'servername',
  'session',
  'tlsAllowInvalidCertificates',
  'tlsAllowInvalidHostnames',
  'tlsCAFile',
  'tlsInsecure',
  'authMechanismProperties.ENVIRONMENT',
  'authMechanismProperties.SERVICE_HOST',
  'authMechanismProperties.SERVICE_NAME',
  'authMechanismProperties.SERVICE_REALM',
  'authMechanismProperties.ALLOWED_HOSTS',
  'authMechanismProperties.OIDC_CALLBACK',
  'authMechanismProperties.OIDC_HUMAN_CALLBACK',
]);

let autoConnectWindow: BrowserWindow['id'] | undefined = undefined;
const browserWindowStates = new Map<
  BrowserWindow['id'],
  { url?: string; connectionId?: string; disconnected?: boolean }
>();

export function resetForTesting(): void {
  autoConnectWindow = undefined;
  browserWindowStates.clear();
}

async function hasUserConfirmedConnectionAttempt(
  displayConnectionString: string,
  optionNames: string
): Promise<boolean> {
  log.info(
    mongoLogId(1_001_000_292),
    'validation',
    'Asking for confirmation on whether to automatically connect with connection string',
    {
      connectionString: displayConnectionString,
    }
  );
  const options = optionNames && `\n\nOptions to check: ${optionNames}`;
  const answer = await dialog.showMessageBox({
    type: 'info',
    title: 'Connect to a MongoDB deployment',
    icon: COMPASS_ICON,
    message: 'Are you sure that you want to proceed?',
    detail: `This MongoDB connection string contains options that are typically not set by default and may present a security risk. Are you sure that you want to connect to this cluster?\n\n${displayConnectionString}${options}`,
    buttons: ['Connect', 'Cancel'],
    defaultId: 1,
  });
  const positive = answer.response === 0;
  log.info(
    mongoLogId(1_001_000_293),
    'validation',
    'Received confirmation on whether to automatically connect with connection string',
    {
      connectionString: displayConnectionString,
      positive,
    }
  );
  return positive;
}

export function registerMongoDbUrlForBrowserWindow(
  bw:
    | (Pick<BrowserWindow, 'id'> & Partial<Pick<BrowserWindow, 'once'>>)
    | undefined
    | null,
  url: string
): void {
  if (!bw) {
    return;
  }
  const { id } = bw;
  bw.once?.('closed', () => browserWindowStates.delete(id));
  browserWindowStates.set(id, { url });
}

export function registerConnectionIdForBrowserWindow(
  bw:
    | (Pick<BrowserWindow, 'id'> & Partial<Pick<BrowserWindow, 'once'>>)
    | undefined
    | null,
  connectionId: string
): void {
  if (!bw) {
    return;
  }
  const { id } = bw;
  bw.once?.('closed', () => browserWindowStates.delete(id));
  browserWindowStates.set(id, { connectionId });
}

export const getConnectionStringFromArgs = (args?: string[]) => args?.[0];

const shouldPreventAutoConnect = async ({
  connectionString,
  trustedConnectionString,
}: {
  connectionString?: string;
  trustedConnectionString?: boolean;
}) => {
  if (!connectionString) {
    return false;
  }
  const { withinPolicy, unparseable, flaggedOptions } =
    checkConnectionStringPolicy(connectionString);
  if (trustedConnectionString || withinPolicy) return false;

  const displayConnectionString = unparseable
    ? '<invalid connection string>'
    : redactConnectionString(connectionString)
        .replace(/^mongodb(?:\+srv)?:\/\//i, '')
        .split(/[/?]/, 1)[0];
  const optionNames = [
    ...new Set(
      flaggedOptions.map((name) =>
        RISKY_OPTIONS.has(name) ? name : 'an unknown option'
      )
    ),
  ].join(', ');
  log.warn(
    mongoLogId(1_001_000_291),
    'validation',
    'Connection string contains disallowed options',
    {
      connectionString: displayConnectionString,
      flaggedOptions: optionNames,
    }
  );

  const options = optionNames && ` (${optionNames})`;
  process.stderr.write(
    `The "${displayConnectionString}" connection string contains options that are typically not set by default and may present a security risk${options}. You are required to confirm this connection attempt. Set --trustedConnectionString to allow connecting to any connection string without confirmation. Do not use this flag if you do not trust the source of the connection string.\n`
  );
  return !(await hasUserConfirmedConnectionAttempt(
    displayConnectionString,
    optionNames
  ));
};

export async function getWindowAutoConnectPreferences(
  bw: Pick<BrowserWindow, 'id'> | undefined | null,
  preferences: {
    getPreferences(): Omit<AutoConnectPreferences, 'shouldAutoConnect'>;
  }
): Promise<AutoConnectPreferences> {
  if (!bw) {
    return { shouldAutoConnect: false };
  }

  const { id } = bw;

  // First Window to auto-connect wins.
  autoConnectWindow ??= id;

  const windowState = browserWindowStates.get(id);

  // Auto connect to any connection ID, right away
  if (windowState?.connectionId) {
    return {
      positionalArguments: [windowState.connectionId],
      shouldAutoConnect: true,
    };
  }

  // Do not auto-connect in Compass windows other than the primary/first-created one.
  // Do auto-connect if this is a new window on macos that has been opened via open-url.
  if (autoConnectWindow !== id && !windowState?.url) {
    return { shouldAutoConnect: false };
  }

  // Do not auto-connect if the window is known to ever have been disconnected explicitly.
  if (windowState?.disconnected) {
    return { shouldAutoConnect: false };
  }

  // Do not auto-connect if open-url contains disallowed options
  // and the user canceled such connection attempt.
  if (
    await shouldPreventAutoConnect({
      connectionString: windowState?.url,
    })
  ) {
    return { shouldAutoConnect: false };
  }

  if (windowState?.url) {
    return {
      positionalArguments: [windowState.url],
      shouldAutoConnect: true,
    };
  }

  const {
    file,
    positionalArguments,
    passphrase,
    username,
    password,
    trustedConnectionString,
  } = preferences.getPreferences();

  // Auto connect to any connection ID, right away
  if (
    !file &&
    positionalArguments?.length === 1 &&
    UUID.isValid(positionalArguments[0])
  ) {
    return {
      positionalArguments: [positionalArguments[0]],
      shouldAutoConnect: true,
    };
  }

  // The about: accounts for webdriverio in the e2e tests appending the argument for every run
  if (
    !file &&
    (!positionalArguments?.length ||
      positionalArguments?.every((arg) => arg.startsWith('about:')))
  ) {
    return { shouldAutoConnect: false };
  }

  // Do not auto-connect if the connection string from cli contains disallowed options
  // and the user canceled such connection attempt.
  if (
    !file &&
    (await shouldPreventAutoConnect({
      connectionString: getConnectionStringFromArgs(positionalArguments),
      trustedConnectionString: !!trustedConnectionString,
    }))
  ) {
    return { shouldAutoConnect: false };
  }

  return {
    file,
    positionalArguments,
    passphrase,
    username,
    password,
    shouldAutoConnect: true,
  };
}
