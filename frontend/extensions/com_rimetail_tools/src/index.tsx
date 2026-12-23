import { faCube, faPuzzlePiece } from '@fortawesome/free-solid-svg-icons';
import { lazy } from 'react';
import { Extension, ExtensionContext } from 'shared';
import { releaseTerminal, trackTerminal } from './consoleLog.ts';
import { canSwitchSoftware, isSupportedEgg } from './software.ts';
import SortedLog from './SortedLog.tsx';
import { staticText } from './text.ts';

const AddonsPage = lazy(() => import('./AddonsPage.tsx'));
const SoftwarePage = lazy(() => import('./SoftwarePage.tsx'));

const SCROLLBACK_LINES = 5_000;

class RimeTailTools extends Extension {
  public initialize(ctx: ExtensionContext): void {
    ctx.extensionRegistry.routes
      .addServerRoute({
        name: () => staticText('addons'),
        icon: faPuzzlePiece,
        path: '/addons',
        element: AddonsPage,
        permission: 'files.read',
        filter: (server) => !server || isSupportedEgg(server.egg.name),
      })
      .addServerRoute({
        name: () => staticText('software'),
        icon: faCube,
        path: '/software',
        element: SoftwarePage,
        permission: 'files.read',
        filter: (server) => !server || canSwitchSoftware(server.egg.name),
      });

    ctx.extensionRegistry.pages.server.console
      .enterTerminalHeaderRightComponents((header) => header.prependComponent(SortedLog))
      .enterXTerm((xterm) =>
        xterm
          .addInitHandler((options) => {
            options.scrollback = SCROLLBACK_LINES;
          })
          .addAfterOpenHandler(trackTerminal)
          .addOnUnmountHandler(releaseTerminal),
      );
  }
}

export default new RimeTailTools();
