import ConnectionString, {
  redactConnectionString,
} from 'mongodb-connection-string-url';
import type { ConnectionOptions } from './connection-options';

export { redactConnectionString };

export function redactConnectionOptions(options: ConnectionOptions) {
  let hosts: string[] | undefined;
  try {
    hosts = new ConnectionString(options.connectionString).hosts;
  } catch {
    // A malformed URI can contain credentials in any position.
  }
  return {
    hosts,
    hasSshTunnel: !!options.sshTunnel,
    useApplicationLevelProxy: !!options.useApplicationLevelProxy,
    hasOidcOptions: !!options.oidc,
    hasFleOptions: !!options.fleOptions,
  };
}
