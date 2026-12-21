import React, { useCallback, useEffect, useRef } from 'react';
import {
  css,
  DrawerSection,
  Icon,
  Link,
  showConfirmation,
  spacing,
} from '@mongodb-js/compass-components';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { useIsVisibleWorkspaceTab } from '@mongodb-js/compass-workspaces/provider';
import { connect } from 'react-redux';
import { useLoadIndexes } from './stores/store';
import type { RootState } from './modules';
import IndexesListDrawerView from './components/drawer-views/indexes-list-drawer-view';
import type { CollectionSubtab } from '@mongodb-js/workspace-info';
import type LazyCreateSearchIndexView from './components/drawer-views/create-search-index-drawer-view';
import type LazyEditSearchIndexView from './components/drawer-views/edit-search-index-drawer-view';
import { openIndexesListDrawerView } from './modules/indexes-drawer';
import type { IndexesDrawerViewType } from './modules/indexes-drawer';
import type { SearchIndexDraft } from './components/drawer-views/drawer-view-hooks';
import CreateIndexModal from './components/create-index-modal/create-index-modal';

const CreateSearchIndexView = React.lazy<typeof LazyCreateSearchIndexView>(
  // @ts-expect-error the bundler resolves this path, see compass/src/main/index.ts
  () => import('./components/drawer-views/create-search-index-drawer-view')
);

const EditSearchIndexView = React.lazy<typeof LazyEditSearchIndexView>(
  // @ts-expect-error the bundler resolves this path, see compass/src/main/index.ts
  () => import('./components/drawer-views/edit-search-index-drawer-view')
);

function LoadDrawerIndexes() {
  useLoadIndexes();
  return null;
}

const indexesTitleLinkStyles = css({
  width: 'fit-content',
});

const indexesTitleLinkContentStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
  fontSize: '16px',
  fontWeight: 'semibold',
});

export const INDEXES_DRAWER_ID = 'compass-indexes-drawer';
const INDEXES_DRAWER_ID_DISABLED = 'compass-indexes-drawer-disabled';

type DrawerProps = {
  currentView: IndexesDrawerViewType;
  isDirty: boolean;
  subTab?: CollectionSubtab;
  openIndexesListDrawerView: () => void;
};

/**
 * Drawer component that wraps search indexes management in a DrawerSection.
 */
const Drawer = ({
  currentView,
  isDirty,
  subTab,
  openIndexesListDrawerView,
}: DrawerProps) => {
  const enableAtlasSearchIndexes = usePreference('enableAtlasSearchIndexes');
  const isVisible = useIsVisibleWorkspaceTab();

  const draftRef = useRef<SearchIndexDraft | null>(null);
  useEffect(() => {
    if (currentView === 'indexes-list') {
      draftRef.current = null;
    }
  }, [currentView]);

  const beforeSectionHide = useCallback(async () => {
    if (!isDirty) {
      return true;
    }

    return await showConfirmation({
      title: 'Any unsaved progress will be lost',
      buttonText: 'Discard',
      variant: 'danger',
      description: 'Are you sure you want to continue?',
    });
  }, [isDirty]);

  if (!enableAtlasSearchIndexes) {
    return null;
  }

  return (
    <>
      <DrawerSection
        id={
          subTab === 'Indexes' ? INDEXES_DRAWER_ID_DISABLED : INDEXES_DRAWER_ID
        }
        title={
          currentView === 'indexes-list' ? (
            'Indexes'
          ) : (
            <div className={indexesTitleLinkStyles}>
              <Link onClick={openIndexesListDrawerView}>
                <div className={indexesTitleLinkContentStyles}>
                  <Icon glyph="ArrowLeft" />
                  Back to All Indexes
                </div>
              </Link>
            </div>
          )
        }
        label={
          subTab === 'Indexes'
            ? 'You are already on the indexes page'
            : 'Indexes'
        }
        glyph="SearchIndex"
        disabled={subTab === 'Indexes'}
        beforeSectionHide={beforeSectionHide}
      >
        <LoadDrawerIndexes />
        {currentView === 'indexes-list' && <IndexesListDrawerView />}
        <React.Suspense fallback={null}>
          {currentView === 'create-search-index' && (
            <CreateSearchIndexView draftRef={draftRef} />
          )}
          {currentView === 'edit-search-index' && (
            <EditSearchIndexView draftRef={draftRef} />
          )}
        </React.Suspense>
      </DrawerSection>
      {/* The drawer tab will re-use this modal for creating regular indexes */}
      {isVisible && subTab !== 'Indexes' && <CreateIndexModal />}
    </>
  );
};

const mapState = ({ indexesDrawer }: RootState) => ({
  currentView: indexesDrawer.currentView,
  isDirty: indexesDrawer.isDirty,
});

const mapDispatch = {
  openIndexesListDrawerView,
};

export const IndexesDrawer = connect(mapState, mapDispatch)(Drawer);
