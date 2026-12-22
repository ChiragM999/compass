import React, { useCallback, useMemo, useState } from 'react';
import {
  Body,
  Button,
  Checkbox,
  Description,
  Label,
  TextInput,
  css,
  palette,
  spacing,
  cx,
  useDarkMode,
  useSyncStateOnPropChange,
} from '@mongodb-js/compass-components';

import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { DEFAULT_SAMPLE_SIZE, DEFAULT_LARGE_LIMIT } from '../../constants';

const aggregationCommentModeId = 'aggregation-comment-mode';
const aggregationCommentModeDescriptionId =
  'aggregation-settings-comment-mode-description';
const aggregationCommentModeLabelId = 'aggregation-settings-comment-mode-label';

const aggregationSampleSizeId = 'aggregation-sample-size';
const aggregationSampleSizeDescriptionId =
  'aggregation-settings-sample-size-description';
const aggregationSampleSizeLabelId = 'aggregation-settings-sample-size-label';

const aggregationLimitId = 'aggregation-limit';
const aggregationLimitDescriptionId = 'aggregation-settings-limit-description';
const aggregationLimitLabelId = 'aggregation-settings-limit-label';

const headerStyles = css({
  display: 'flex',
  padding: `${spacing[100]}px ${spacing[200]}px`,
  alignItems: 'center',
  justifyContent: 'space-between',
  borderBottom: `1px solid ${palette.gray.light2}`,
  boxShadow: `1px 1px 1px ${palette.gray.light2}`,
});

const headerDarkStyles = css({
  borderColor: palette.gray.dark2,
  boxShadow: `1px 1px 1px ${palette.gray.dark2}`,
});

const headerButtonGroupStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});

const containerStyles = css({
  borderLeft: `1px solid ${palette.gray.light2}`,
  boxShadow: `1px 1px 1px ${palette.gray.light2}`,
  background: palette.gray.light3,
  position: 'absolute',
  width: '580px',
  height: '100%',
  top: '0',
  right: '0px',
  transition: 'right 0.20s ease-in-out',
  fontSize: '1em',
  zIndex: 500,
});

const containerDarkStyles = css({
  background: palette.gray.dark3,
  borderColor: palette.gray.dark2,
  boxShadow: `1px 1px 1px ${palette.gray.dark2}`,
});

const inputGroupStyles = css({
  margin: spacing[200],
  padding: `${spacing[200]}px ${spacing[400]}px`,
  backgroundColor: palette.white,
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});

const inputGroupDarkStyles = css({
  backgroundColor: palette.black,
});

const inputControlStyles = css({
  flex: 'none',
  width: spacing[1400] * 2,
  marginLeft: 'auto',

  display: 'flex',
  justifyContent: 'flex-end',
});

const descriptionStyles = css({
  marginTop: spacing[200],
});

function isPositiveInteger(text: string) {
  return Number.isSafeInteger(Number(text)) && Number(text) > 0;
}

export type SettingsProps = {
  isCommenting: boolean;
  isExpanded: boolean;
  largeLimit: number;
  limit: number;
  settings: {
    limit: number;
    isCommentMode: boolean;
    isDirty: boolean;
    sampleSize: number;
  };
  toggleSettingsIsExpanded: () => void;
  toggleSettingsIsCommentMode: () => void;
  setSettingsSampleSize: (sampleSize: number) => void;
  setSettingsLimit: (limit: number) => void;
  applySettings: () => void;
};

function Settings({
  isCommenting,
  isExpanded,
  largeLimit,
  limit,
  settings,
  applySettings,
  setSettingsLimit,
  setSettingsSampleSize,
  toggleSettingsIsCommentMode,
  toggleSettingsIsExpanded,
}: SettingsProps) {
  const enableAggregationBuilderExtraOptions = usePreference(
    'enableAggregationBuilderExtraOptions'
  );
  const darkMode = useDarkMode();
  // The store only takes valid numbers, but a field is empty while typing
  const [sampleSizeText, setSampleSizeText] = useState<string>();
  const [limitText, setLimitText] = useState<string>();
  useSyncStateOnPropChange(() => {
    setSampleSizeText(undefined);
    setLimitText(undefined);
  }, [isExpanded]);
  const onSampleSizeChanged = useCallback(
    (evt: React.ChangeEvent<HTMLInputElement>) => {
      setSampleSizeText(evt.currentTarget.value);
      setSettingsSampleSize(Number(evt.currentTarget.value));
    },
    [setSettingsSampleSize]
  );

  const onLimitChanged = useCallback(
    (evt: React.ChangeEvent<HTMLInputElement>) => {
      setLimitText(evt.currentTarget.value);
      setSettingsLimit(Number(evt.currentTarget.value));
    },
    [setSettingsLimit]
  );

  const onApplyClicked = useCallback(() => {
    // Update the settings in the state.
    applySettings();

    // Hide the settings panel.
    toggleSettingsIsExpanded();
  }, [applySettings, toggleSettingsIsExpanded]);

  const aggregationLimit = useMemo(
    () => (settings.isDirty ? settings.limit : largeLimit),
    [settings, largeLimit]
  );
  const commentModeChecked = useMemo(
    () => (settings.isDirty ? settings.isCommentMode : isCommenting),
    [settings, isCommenting]
  );
  const sampleSize = useMemo(
    () => (settings.isDirty ? settings.sampleSize : limit),
    [settings, limit]
  );

  if (!isExpanded) {
    return null;
  }

  const sampleSizeValue = sampleSizeText ?? `${sampleSize}`;
  const limitValue = limitText ?? `${aggregationLimit}`;
  const isSampleSizeValid = isPositiveInteger(sampleSizeValue);
  const isLimitValid = isPositiveInteger(limitValue);

  return (
    <div className={cx(containerStyles, darkMode && containerDarkStyles)}>
      <div className={cx(headerStyles, darkMode && headerDarkStyles)}>
        <Body weight="medium">Settings</Body>
        <div className={headerButtonGroupStyles}>
          <Button
            data-testid="aggregation-settings-cancel"
            size="xsmall"
            onClick={toggleSettingsIsExpanded}
          >
            Cancel
          </Button>
          <Button
            data-testid="aggregation-settings-apply"
            size="xsmall"
            variant="primary"
            disabled={!isSampleSizeValid || !isLimitValid}
            onClick={onApplyClicked}
          >
            Apply
          </Button>
        </div>
      </div>
      <div className={cx(inputGroupStyles, darkMode && inputGroupDarkStyles)}>
        <div>
          <Label
            htmlFor={aggregationCommentModeId}
            id={aggregationCommentModeLabelId}
          >
            Comment Mode
          </Label>
          <Description
            className={descriptionStyles}
            id={aggregationCommentModeDescriptionId}
          >
            When enabled, adds helper comments to each stage. Only applies to
            new stages.
          </Description>
        </div>
        <div className={inputControlStyles}>
          <Checkbox
            id={aggregationCommentModeId}
            aria-labelledby={aggregationCommentModeLabelId}
            aria-describedby={aggregationCommentModeDescriptionId}
            type="checkbox"
            checked={commentModeChecked}
            onChange={toggleSettingsIsCommentMode}
          />
        </div>
      </div>
      <div className={cx(inputGroupStyles, darkMode && inputGroupDarkStyles)}>
        <div>
          <Label
            htmlFor={aggregationSampleSizeId}
            id={aggregationSampleSizeLabelId}
          >
            Number of Preview Documents
          </Label>
          <Description
            className={descriptionStyles}
            id={aggregationSampleSizeDescriptionId}
          >
            Specify the number of documents to show in the preview.
          </Description>
        </div>
        <div className={inputControlStyles}>
          <TextInput
            id={aggregationSampleSizeId}
            aria-labelledby={aggregationSampleSizeLabelId}
            aria-describedby={aggregationSampleSizeDescriptionId}
            type="number"
            min="0"
            placeholder={`${DEFAULT_SAMPLE_SIZE}`}
            value={sampleSizeValue}
            state={isSampleSizeValid ? 'none' : 'error'}
            errorMessage="Enter 1 or more"
            onChange={onSampleSizeChanged}
          />
        </div>
      </div>
      {enableAggregationBuilderExtraOptions && (
        <div className={cx(inputGroupStyles, darkMode && inputGroupDarkStyles)}>
          <div>
            <Label htmlFor={aggregationLimitId} id={aggregationLimitLabelId}>
              Limit
            </Label>
            <div id={aggregationLimitDescriptionId}>
              <Description className={descriptionStyles}>
                Limits input documents before $group, $bucket, and $bucketAuto
                stages. Set a limit to make the preview run faster.
              </Description>
              <Description className={descriptionStyles}>
                Note: this setting is only applied for the document previews, it
                is not applied when the pipeline is run.
              </Description>
            </div>
          </div>
          <div className={inputControlStyles}>
            <TextInput
              data-testid="aggregation-settings-limit-input"
              id={aggregationLimitId}
              aria-labelledby={aggregationLimitLabelId}
              aria-describedby={aggregationLimitDescriptionId}
              type="number"
              min="0"
              placeholder={`${DEFAULT_LARGE_LIMIT}`}
              value={limitValue}
              state={isLimitValid ? 'none' : 'error'}
              errorMessage="Enter 1 or more"
              onChange={onLimitChanged}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default Settings;
