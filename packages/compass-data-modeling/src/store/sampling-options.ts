export type SamplingOptions = {
  sampleSize: number;
  allDocuments: boolean;
  automatic?: boolean;
  maximumSampleSize?: number;
};

export const AUTOMATIC_BATCH_SIZE = 100;
export const AUTOMATIC_MINIMUM = 300;
export const AUTOMATIC_DEFAULT_MAXIMUM = 500;

export const DEFAULT_SAMPLING_OPTIONS: SamplingOptions = {
  sampleSize: 100,
  allDocuments: false,
  automatic: true,
  maximumSampleSize: AUTOMATIC_DEFAULT_MAXIMUM,
};

export function getAutomaticMaximum(options: SamplingOptions): number {
  return options.maximumSampleSize ?? AUTOMATIC_DEFAULT_MAXIMUM;
}

export function getSamplingMode(options: SamplingOptions) {
  if (options.allDocuments) return 'allDocuments';
  return options.automatic ? 'automatic' : 'sampleSize';
}

export function areSamplingOptionsValid(options: SamplingOptions): boolean {
  switch (getSamplingMode(options)) {
    case 'allDocuments':
      return true;
    case 'automatic': {
      const maximum = getAutomaticMaximum(options);
      return Number.isSafeInteger(maximum) && maximum >= AUTOMATIC_MINIMUM;
    }
    case 'sampleSize':
      return !isNaN(options.sampleSize) && options.sampleSize > 0;
  }
}
