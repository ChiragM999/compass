import { ConnectionString } from 'mongodb-connection-string-url';
import type { ConnectionOptions } from '@mongodb-js/mongodb-data-service';

const LOOPBACK_HOST = /^(localhost|127(\.\d+){3}|\[::1\])(:\d+)?$/i;

// The driver uses the first one that the server supports too, and sends
// everything uncompressed when there is none
const COMPRESSORS = {
  zstd: 'zstd,zlib',
  zlib: 'zlib',
} as const;

export type NetworkCompression = keyof typeof COMPRESSORS | 'none';

/**
 * Compressing costs CPU on both sides, which only pays off when the data goes
 * over a real network. Choosing `compressors` in the connection string wins.
 */
export function setNetworkCompression(compression: NetworkCompression) {
  return (options: Readonly<ConnectionOptions>): ConnectionOptions => {
    if (compression === 'none') {
      return options;
    }
    const url = new ConnectionString(options.connectionString);
    const isTunneled =
      !!options.sshTunnel ||
      !!options.useApplicationLevelProxy ||
      url.searchParams.has('proxyHost');
    if (
      url.searchParams.has('compressors') ||
      (!isTunneled && url.hosts.every((host) => LOOPBACK_HOST.test(host)))
    ) {
      return options;
    }
    url.searchParams.set('compressors', COMPRESSORS[compression]);
    return { ...options, connectionString: url.toString() };
  };
}
