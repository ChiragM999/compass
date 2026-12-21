import { createdActions, createdStores } from 'reflux-core/lib/Keep';

// Reflux keeps every store and action it ever created in these arrays for
// debugging and nothing reads them. They would keep the documents of every
// closed tab in memory until the app quits.
createdStores.push = () => 0;
createdActions.push = () => 0;
