import createDebug from 'debug';
import type {
  IpcEvents,
  MenuItemConstructorOptions,
  UUIDString,
} from './types';
import { transformAppMenu } from './types';
import { uuid } from './util';
import type { ApplicationMenuProvider, CompassAppMenu } from './';

const debug = createDebug('compass-electron-menu:ipc-provider-renderer');
export interface HadronIpcRenderer {
  on<K extends keyof IpcEvents>(
    event: K,
    listener: (event: unknown, payload: IpcEvents[K]) => void
  ): void;
  call<K extends keyof IpcEvents>(
    event: K,
    payload: IpcEvents[K]
  ): Promise<void>;
}

function translateCallsToHandlerIds(
  menu: CompassAppMenu
): [CompassAppMenu<UUIDString>, Map<string, () => void>] {
  const handlerIds = new Map<string, () => void>();
  const transformedMenu = transformAppMenu(menu, (item) => {
    if (!item.click) return { ...item, click: undefined };
    const id = uuid();
    handlerIds.set(id, item.click);
    return { ...item, click: id };
  });
  return [transformedMenu, handlerIds];
}

type HiddenMenu = { id: UUIDString; structure: string; handlerIds: string[] };

export class ApplicationMenu implements ApplicationMenuProvider {
  handlers = new Map<string, () => void>();
  // Menus that were hidden just now and are still shown by the main process
  private hiddenMenus = new Set<HiddenMenu>();
  ipcRenderer: HadronIpcRenderer | undefined;

  constructor(ipcRenderer: HadronIpcRenderer | undefined) {
    this.ipcRenderer = ipcRenderer;
    this.ipcRenderer?.on(
      'application-menu:invoke-handler',
      (event, { id }: { id: string }) => {
        const handler = this.handlers.get(id);
        if (!handler) debug('No handler found for menu item id', id);
        handler?.();
      }
    );
  }

  showApplicationMenu = (menu: CompassAppMenu): (() => void) => {
    const [translatedMenu, handlers] = translateCallsToHandlerIds(menu);
    const structure = JSON.stringify(
      transformAppMenu(menu, (item) => ({ ...item, click: !!item.click }))
    );
    // Switching between tabs of the same type hides a menu and shows the same
    // one with other handlers. Building the menu again takes the main process
    // a few milliseconds, so only the handlers are replaced
    let shownMenu = [...this.hiddenMenus].find((hiddenMenu) => {
      return hiddenMenu.structure === structure;
    });
    if (shownMenu) {
      this.hiddenMenus.delete(shownMenu);
    } else {
      shownMenu = { id: uuid(), structure, handlerIds: [...handlers.keys()] };
      void this.ipcRenderer?.call('application-menu:modify-application-menu', {
        id: shownMenu.id,
        menu: translatedMenu,
      });
    }
    const { id, handlerIds } = shownMenu;
    [...handlers.values()].forEach((handler, index) => {
      this.handlers.set(handlerIds[index], handler);
    });
    return () => {
      for (const handlerId of handlerIds) {
        this.handlers.delete(handlerId);
      }
      const hiddenMenu = { id, structure, handlerIds };
      this.hiddenMenus.add(hiddenMenu);
      queueMicrotask(() => {
        if (this.hiddenMenus.delete(hiddenMenu)) {
          void this.ipcRenderer?.call(
            'application-menu:modify-application-menu',
            { id, menu: undefined }
          );
        }
      });
    };
  };

  handleMenuRole = (
    role: MenuItemConstructorOptions['role'],
    handler: () => void
  ): (() => void) => {
    const id = uuid();
    this.handlers.set(id, handler);
    void this.ipcRenderer?.call('application-menu:modify-application-menu', {
      id,
      role,
    });
    return () => {
      void this.ipcRenderer?.call('application-menu:modify-application-menu', {
        id,
      });
      this.handlers.delete(id);
    };
  };
}
