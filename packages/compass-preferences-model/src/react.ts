import type { FunctionComponent } from 'react';
import {
  useState,
  useEffect,
  useLayoutEffect,
  createElement,
  createContext,
  useContext,
  useRef,
  useCallback,
} from 'react';
import { createServiceLocator } from '@mongodb-js/compass-app-registry';
import { pick } from 'lodash';
import type { PreferencesAccess } from './preferences';
import { ReadOnlyPreferenceAccess } from './read-only-preferences-access';
import { type AllPreferences } from './';

const PreferencesContext = createContext<PreferencesAccess | null>(null);
// Lazily initialized to avoid a cyclic dependency.
let defaultPreferences: ReadOnlyPreferenceAccess | null;

function getDefaultPreferences(): ReadOnlyPreferenceAccess {
  return (defaultPreferences ??= new ReadOnlyPreferenceAccess());
}

export const ReadOnlyWorkspaceContext = createContext(false);

function useWorkspacePreferenceOverrides():
  Partial<AllPreferences> | undefined {
  if (useContext(ReadOnlyWorkspaceContext)) {
    return { readOnly: true, enableIndexesManagement: false };
  }
}

export const PreferencesProvider = PreferencesContext.Provider;

export function usePreferencesContext(): PreferencesAccess {
  // We fall back to our read-only preference access but we expect
  // different runtimes to provide their own access implementation at render.
  return useContext(PreferencesContext) ?? getDefaultPreferences();
}

export const preferencesLocator = createServiceLocator(
  usePreferencesContext,
  'preferencesLocator'
);

export type { PreferencesAccess };

/** Use as: const enableMaps = usePreference('enableMaps', React); */
export function usePreference<K extends keyof AllPreferences>(
  key: K
): AllPreferences[K] {
  const preferences = usePreferencesContext();
  const [value, setValue] = useState(preferences.getPreferences()[key]);
  useEffect(() => {
    return preferences.onPreferenceValueChanged(key, (value) => {
      setValue(value);
    });
  }, [key, preferences]);
  return useWorkspacePreferenceOverrides()?.[key] ?? value;
}

/**
 * A version of usePreference hook that allows to get multiple preferences in a
 * single object for brevity
 *
 * @example
 * const {
 *   enableShell,
 *   readOnly,
 * } = usePreferences(['enableShell', 'readOnly']);
 *
 * @param keys list of preferences keys to return as an object
 */
export function usePreferences<K extends (keyof AllPreferences)[]>(
  keys: K
): Pick<AllPreferences, K[number]> {
  const preferences = usePreferencesContext();
  const keysRef = useRef(keys);
  const subscriptionKey = keys.join('');
  useLayoutEffect(() => {
    keysRef.current = keys;
  }, [keys]);
  const [values, setValues] = useState(() => {
    return pick(preferences.getPreferences(), keys);
  });
  const updateValue = useCallback(
    (
      key: keyof AllPreferences,
      newValue: AllPreferences[keyof AllPreferences]
    ) => {
      setValues((values) => {
        if (newValue === values[key]) {
          return values;
        }
        return {
          ...values,
          [key]: newValue,
        };
      });
    },
    []
  );
  useEffect(() => {
    const unsubscribe = keysRef.current.map((key) => {
      return preferences.onPreferenceValueChanged(key, (newValue) => {
        updateValue(key, newValue);
      });
    });
    return () => {
      unsubscribe.forEach((fn) => {
        fn();
      });
    };
  }, [subscriptionKey, preferences, updateValue]);
  const overrides = useWorkspacePreferenceOverrides();
  return overrides ? { ...values, ...pick(overrides, keys) } : values;
}

type FirstArgument<F> = F extends (...args: [infer A, ...any]) => any
  ? A
  : F extends { new (...args: [infer A, ...any]): any }
    ? A
    : never;

type OptionalOmit<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

/** Use as: const WrappedComponent = withPreferences(Component, ['enableMaps', 'trackUsageStatistics'], React); */
export function withPreferences<
  C extends ((...args: any[]) => any) | { new (...args: any[]): any },
  K extends keyof AllPreferences,
>(
  component: C,
  keys: K[]
): FunctionComponent<OptionalOmit<FirstArgument<C>, K>> {
  return function (props: OptionalOmit<FirstArgument<C>, K>) {
    const prefs = Object.fromEntries(
      keys.map((key) => [key, usePreference(key)])
    );

    return createElement(component, { ...prefs, ...props });
  };
}
