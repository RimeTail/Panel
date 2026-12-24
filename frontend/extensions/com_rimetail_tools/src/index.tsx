import {
  faArrowRightArrowLeft,
  faBoxOpen,
  faCube,
  faEarthEurope,
  faGamepad,
  faPuzzlePiece,
  faSignature,
  faTableCells,
} from '@fortawesome/free-solid-svg-icons';
import { lazy } from 'react';
import { Extension, ExtensionContext } from 'shared';
import { releaseTerminal, trackTerminal } from './consoleLog.ts';
import CrashHelper from './CrashHelper.tsx';
import MemoryWarning from './MemoryWarning.tsx';
import MinecraftCustomization from './MinecraftCustomization.tsx';
import { canHaveAddress, canSwitchSoftware, hasWorlds, isModpackEgg, isSupportedEgg } from './software.ts';
import SortedLog from './SortedLog.tsx';
import { staticText } from './text.ts';

const AddressPage = lazy(() => import('./AddressPage.tsx'));
const AddonsPage = lazy(() => import('./AddonsPage.tsx'));
const ModpacksPage = lazy(() => import('./ModpacksPage.tsx'));
const WorldsPage = lazy(() => import('./WorldsPage.tsx'));
const SoftwarePage = lazy(() => import('./SoftwarePage.tsx'));
const SplitPage = lazy(() => import('./SplitPage.tsx'));
const PlayersPage = lazy(() => import('./PlayersPage.tsx'));
const TransferPage = lazy(() => import('./TransferPage.tsx'));

const SCROLLBACK_LINES = 5_000;
const TOOL_PATHS = ['/players', '/addons', '/software', '/modpacks', '/worlds', '/address', '/split', '/transfer'];
const PATH_BELOW_TOOLS = '/backups';

class RimeTailTools extends Extension {
  public initialize(ctx: ExtensionContext): void {
    ctx.extensionRegistry.routes
      .addServerRoute({
        name: () => staticText('players'),
        icon: faGamepad,
        path: '/players',
        element: PlayersPage,
        permission: 'files.read',
        filter: (server) => !server || hasWorlds(server.egg.name),
      })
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
      })
      .addServerRoute({
        name: () => staticText('modpacks'),
        icon: faBoxOpen,
        path: '/modpacks',
        element: ModpacksPage,
        permission: 'startup.read',
        filter: (server) => !server || isModpackEgg(server.egg.name),
      })
      .addServerRoute({
        name: () => staticText('worlds'),
        icon: faEarthEurope,
        path: '/worlds',
        element: WorldsPage,
        permission: 'files.read',
        filter: (server) => !server || hasWorlds(server.egg.name),
      })
      .addServerRoute({
        name: () => staticText('address'),
        icon: faSignature,
        path: '/address',
        element: AddressPage,
        permission: 'allocations.read',
        filter: (server) => this.getIndexVariable('addresses') === true && (!server || canHaveAddress(server.egg.name)),
      })
      .addServerRoute({
        name: () => staticText('split'),
        icon: faTableCells,
        path: '/split',
        element: SplitPage,
        permission: 'startup.read',
        filter: (server) => !server || server.isOwner,
      })
      .addServerRoute({
        name: () => staticText('transfer'),
        icon: faArrowRightArrowLeft,
        path: '/transfer',
        element: TransferPage,
        permission: 'files.read',
      })
      .addServerRouteInterceptor((routes) => {
        const tools = routes.filter((route) => TOOL_PATHS.includes(route.path));
        const others = routes.filter((route) => !TOOL_PATHS.includes(route.path));
        const position = others.findIndex((route) => route.path === PATH_BELOW_TOOLS);
        if (position === -1) return;
        others.splice(position, 0, ...tools);
        routes.splice(0, routes.length, ...others);
      });

    ctx.extensionRegistry.pages.server.settings.enterSettingContainers((containers) =>
      containers.appendComponent(MinecraftCustomization),
    );

    ctx.extensionRegistry.pages.server.console
      .enterContainer((container) => container.prependContentComponent(MemoryWarning))
      .enterTerminalHeaderRightComponents((header) => header.prependComponent(SortedLog))
      .enterCrashes((crashes) => crashes.enterDetailComponents((detail) => detail.prependComponent(CrashHelper)))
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
