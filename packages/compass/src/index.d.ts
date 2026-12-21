declare module '*.png' {
  declare const assetPath: string;
  export default assetPath;
}

declare module '*LICENSE' {
  declare const src: string;
  export default src;
}

declare module '*.less' {
  export default undefined;
}

declare module '*.css' {
  export default undefined;
}

declare module 'process' {
  declare global {
    namespace NodeJS {
      interface ProcessEnv {
        HADRON_APP_VERSION: string;
        HADRON_DISTRIBUTION:
          'compass' | 'compass-readonly' | 'compass-isolated';
        HADRON_PRODUCT:
          'compass-fast' | 'compass-fast-readonly' | 'compass-fast-isolated';
        HADRON_PRODUCT_NAME:
          | 'Compass Fast'
          | 'Compass Fast Readonly'
          | 'Compass Fast Isolated Edition';
        HADRON_READONLY: 'true' | 'false';
        HADRON_ISOLATED: 'true' | 'false';
        HADRON_CHANNEL: 'stable' | 'beta' | 'dev';
        HADRON_METRICS_INTERCOM_APP_ID?: string;
        HADRON_METRICS_SEGMENT_API_KEY?: string;
        HADRON_METRICS_SEGMENT_HOST?: string;
        HADRON_AUTO_UPDATE_ENDPOINT: string;
        HADRON_AUTO_UPDATE_ENDPOINT_OVERRIDE?: string;
        COMPASS_ATLAS_SERVICE_UNAUTH_BASE_URL_OVERRIDE?: string;
        COMPASS_CLIENT_ID_OVERRIDE?: string;
        COMPASS_E2E_SKIP_AI_OPT_IN?: string;
        COMPASS_OIDC_ISSUER_OVERRIDE?: string;
        COMPASS_ATLAS_AUTH_PORTAL_URL_OVERRIDE?: string;
      }
    }
  }
}
