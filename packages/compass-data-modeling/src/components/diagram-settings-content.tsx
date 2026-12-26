import {
  Body,
  css,
  cx,
  FormFieldContainer,
  Icon,
  Label,
  palette,
  Radio,
  RadioGroup,
  spacing,
  TextInput,
  Toggle,
  useDarkMode,
  WarningSummary,
} from '@mongodb-js/compass-components';
import React, { useCallback, useMemo } from 'react';
import {
  areSamplingOptionsValid,
  AUTOMATIC_MINIMUM,
  getAutomaticMaximum,
  getSamplingMode,
  type SamplingOptions,
} from '../store/sampling-options';

const LARGE_SAMPLE_SIZE_THRESHOLD = 100;

const errorStyles = css({
  marginTop: spacing[600],
  marginBottom: spacing[600],
});

const sampleSizeContainerStyles = css({
  display: 'flex',
  flexDirection: 'column',
  gap: spacing[100],
  marginBottom: 0,
});

const samplingOptionGapStyles = css({ paddingTop: spacing[400] });

const samplingOptionDetailStyles = css({
  display: 'grid',
  gap: spacing[200],
  marginTop: spacing[200],
  marginInlineStart: 20 + spacing[200],
});

const sampleSizeLabelStyles = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  gap: spacing[200],
});

const radioGroupStyles = css({
  flexDirection: 'column',
  gap: 0,
  marginTop: spacing[200],
});

const sampleSizeInputStyles = css({ width: 80 });

const warningTextStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[100],
  color: palette.yellow.dark2,
});

const errorTextStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[100],
  color: palette.red.base,
});

const warningTextContainerStyles = css({
  marginTop: spacing[200],
});

const warningIconStyles = css({
  alignSelf: 'flex-start',
});

const infoTextStyles = css({
  color: palette.gray.dark1,
});

const infoTextStylesDark = css({
  color: palette.gray.light1,
});

type DiagramSettingsContentProps = {
  automaticallyInferRelationships: boolean;
  samplingOptions: SamplingOptions;
  error?: Error;
  onAutomaticallyInferRelationshipsToggle: (newVal: boolean) => void;
  onSamplingOptionsChange: (newVal: SamplingOptions) => void;
};

const InferRelationshipsHeaderStyles = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  marginBottom: spacing[200],
  marginTop: spacing[600],
});

const inferRelationshipLabelId = 'infer-relationships-label';
const inferRelationshipToggleId = 'infer-relationships-toggle';
const inferRelationshipDescriptionId = 'infer-relationships-description';
const samplingOptionsDescriptionId = 'sampling-options-description';

export const DiagramSettingsContent: React.FunctionComponent<
  DiagramSettingsContentProps
> = ({
  automaticallyInferRelationships,
  samplingOptions,
  error,
  onAutomaticallyInferRelationshipsToggle,
  onSamplingOptionsChange,
}) => {
  const handleSamplingOptionChange = useCallback(
    (change: Partial<SamplingOptions>) => {
      onSamplingOptionsChange({
        ...samplingOptions,
        ...change,
      });
    },
    [onSamplingOptionsChange, samplingOptions]
  );

  const handleRadioGroupChange = useCallback(
    (evt: React.ChangeEvent<HTMLInputElement>) => {
      handleSamplingOptionChange({
        allDocuments: evt.target.value === 'allDocuments',
        automatic: evt.target.value === 'automatic',
      });
    },
    [handleSamplingOptionChange]
  );

  const handleSampleSizeInputChange = useCallback(
    (evt: React.ChangeEvent<HTMLInputElement>) => {
      handleSamplingOptionChange({
        sampleSize: parseInt(evt.target.value, 10),
        allDocuments: false,
        automatic: false,
      });
    },
    [handleSamplingOptionChange]
  );

  const mode = getSamplingMode(samplingOptions);
  const maximum = getAutomaticMaximum(samplingOptions);
  const finiteInputValue = (value: number) =>
    isNaN(value) ? '' : value.toString();
  const areSamplingOptionsInvalid = useMemo(
    () => !areSamplingOptionsValid(samplingOptions),
    [samplingOptions]
  );
  const isLargeSampleSize = useMemo(
    () =>
      !areSamplingOptionsInvalid &&
      mode === 'sampleSize' &&
      samplingOptions.sampleSize > LARGE_SAMPLE_SIZE_THRESHOLD,
    [mode, samplingOptions.sampleSize, areSamplingOptionsInvalid]
  );

  const darkMode = useDarkMode();

  if (error) {
    return (
      <div className={errorStyles}>
        <WarningSummary warnings={[error.message]} />
      </div>
    );
  }
  return (
    <>
      <div className={InferRelationshipsHeaderStyles}>
        <Label
          id={inferRelationshipLabelId}
          htmlFor={inferRelationshipToggleId}
        >
          Automatically infer relationships
        </Label>
        <Toggle
          id={inferRelationshipToggleId}
          aria-labelledby={inferRelationshipLabelId}
          aria-describedby={inferRelationshipDescriptionId}
          checked={automaticallyInferRelationships}
          onChange={(checked) => {
            onAutomaticallyInferRelationshipsToggle(checked);
          }}
          size="small"
        ></Toggle>
      </div>
      <div
        id={inferRelationshipDescriptionId}
        className={cx(infoTextStyles, darkMode && infoTextStylesDark)}
      >
        Analysis process will try to automatically discover relationships in
        selected collections. This operation will run multiple find requests
        against indexed fields of the collections and{' '}
        <strong>
          will take additional time per collection being analyzed.
        </strong>
      </div>
      <FormFieldContainer className={sampleSizeContainerStyles}>
        <Body id="sampling-options-label" weight="bold">
          Document sampling
        </Body>
        <Body
          id={samplingOptionsDescriptionId}
          className={cx(infoTextStyles, darkMode && infoTextStylesDark)}
        >
          Reads random documents from each collection.
        </Body>
        <RadioGroup
          className={radioGroupStyles}
          onChange={handleRadioGroupChange}
          value={mode}
          bold={false}
          role="radiogroup"
          aria-labelledby="sampling-options-label"
          aria-describedby={samplingOptionsDescriptionId}
        >
          <Radio value="automatic">Automatic (recommended)</Radio>
          <div className={samplingOptionDetailStyles}>
            <Body>Stops when no new fields appear.</Body>
            {mode === 'automatic' && (
              <div className={sampleSizeLabelStyles}>
                <span>At most</span>
                <TextInput
                  id="maximum-sample-size-input"
                  aria-label="Maximum documents per collection"
                  type="number"
                  min={AUTOMATIC_MINIMUM}
                  sizeVariant="small"
                  className={sampleSizeInputStyles}
                  value={finiteInputValue(maximum)}
                  onChange={(evt) =>
                    handleSamplingOptionChange({
                      maximumSampleSize: evt.target.valueAsNumber,
                    })
                  }
                />
                <span>documents per collection</span>
              </div>
            )}
          </div>
          <Radio value="sampleSize" className={samplingOptionGapStyles}>
            Fixed number
          </Radio>
          {mode === 'sampleSize' && (
            <div className={samplingOptionDetailStyles}>
              <div className={sampleSizeLabelStyles}>
                <TextInput
                  id="sample-size-input"
                  data-testid="sample-size-input"
                  aria-label="Sample size"
                  className={sampleSizeInputStyles}
                  sizeVariant="small"
                  type="number"
                  min={1}
                  value={finiteInputValue(samplingOptions.sampleSize)}
                  onChange={handleSampleSizeInputChange}
                />
                <span>documents per collection</span>
              </div>
            </div>
          )}
          <Radio value="allDocuments" className={samplingOptionGapStyles}>
            All documents
          </Radio>
          <div className={samplingOptionDetailStyles}>
            <Body>Can take long and puts load on the server.</Body>
          </div>
        </RadioGroup>
        {areSamplingOptionsInvalid && (
          <div
            className={cx(warningTextContainerStyles, errorTextStyles)}
            data-testid="sample-size-warning"
          >
            <Icon glyph="Warning" size="large" />
            <span>
              {mode === 'automatic'
                ? 'Enter a maximum of at least 300 documents.'
                : 'Invalid input'}
            </span>
          </div>
        )}
        {isLargeSampleSize && (
          <div
            className={cx(warningTextContainerStyles, warningTextStyles)}
            data-testid="sample-size-warning"
          >
            <Icon glyph="Warning" size="large" className={warningIconStyles} />
            <span>
              <strong>Warning:</strong> Consider your dataset size and the
              available resources on your device or browser.
            </span>
          </div>
        )}
      </FormFieldContainer>
    </>
  );
};
