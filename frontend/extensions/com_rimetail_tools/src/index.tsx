import {
  faArrowRightArrowLeft,
  faBell,
  faBoxOpen,
  faChartPie,
  faCodeBranch,
  faFileImport,
  faCube,
  faEarthEurope,
  faGamepad,
  faGaugeHigh,
  faGlobe,
  faPalette,
  faPuzzlePiece,
  faSignature,
  faSliders,
  faTableCells,
} from '@fortawesome/free-solid-svg-icons';
import { lazy } from 'react';
import { Extension, ExtensionContext } from 'shared';
import AddressCard from './AddressCard.tsx';
import CapacityWarning from './CapacityWarning.tsx';
import { releaseTerminal, trackTerminal } from './consoleLog.ts';
import CrashHelper from './CrashHelper.tsx';
import CrashNotice from './CrashNotice.tsx';
import MemoryWarning from './MemoryWarning.tsx';
import { arrangeRoutes, categories } from './navigation.ts';
import SetupHelper from './SetupHelper.tsx';
import { canHaveAddress, canSwitchSoftware, hasWorlds, isBotEgg, isModpackEgg, isSupportedEgg } from './software.ts';
import SortedLog from './SortedLog.tsx';
import { staticText } from './text.ts';

const AddressPage = lazy(() => import('./AddressPage.tsx'));
const AddonsPage = lazy(() => import('./AddonsPage.tsx'));
const ListingPage = lazy(() => import('./ListingPage.tsx'));
const ModpacksPage = lazy(() => import('./ModpacksPage.tsx'));
const WorldsPage = lazy(() => import('./WorldsPage.tsx'));
const SoftwarePage = lazy(() => import('./SoftwarePage.tsx'));
const SplitPage = lazy(() => import('./SplitPage.tsx'));
const CustomizationPage = lazy(() => import('./CustomizationPage.tsx'));
const PlayersPage = lazy(() => import('./PlayersPage.tsx'));
const PartialRestorePage = lazy(() => import('./PartialRestorePage.tsx'));
const LagPage = lazy(() => import('./LagPage.tsx'));
const ConfigPage = lazy(() => import('./ConfigPage.tsx'));
const AlertsPage = lazy(() => import('./AlertsPage.tsx'));
const DeployPage = lazy(() => import('./DeployPage.tsx'));
const CapacityPage = lazy(() => import('./CapacityPage.tsx'));
const TransferPage = lazy(() => import('./TransferPage.tsx'));

const SCROLLBACK_LINES = 5_000;

class RimeTailTools extends Extension {
  public initialize(ctx: ExtensionContext): void {
    ctx.extensionRegistry.routes
      .addServerRoute({
        name: () => staticText('customization'),
        icon: faPalette,
        path: '/customization',
        element: CustomizationPage,
        permission: 'files.read',
        filter: (server) => !server || hasWorlds(server.egg.name),
      })
      .addServerRoute({
        name: () => staticText('config'),
        icon: faSliders,
        path: '/config',
        element: ConfigPage,
        permission: 'files.read-content',
        filter: (server) => !server || hasWorlds(server.egg.name),
      })
      .addServerRoute({
        name: () => staticText('alerts'),
        icon: faBell,
        path: '/alerts',
        element: AlertsPage,
        permission: 'activity.read',
        filter: (server) => !server || server.isOwner,
      })
      .addServerRoute({
        name: () => staticText('deploy'),
        icon: faCodeBranch,
        path: '/deploy',
        element: DeployPage,
        permission: 'files.update',
        filter: (server) => !server || (server.isOwner && isBotEgg(server.egg.name)),
      })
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
        name: () => staticText('listing'),
        icon: faGlobe,
        path: '/listing',
        element: ListingPage,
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
      .addServerRoute({
        name: () => staticText('lag'),
        icon: faGaugeHigh,
        path: '/lag',
        element: LagPage,
        permission: 'control.console',
        filter: (server) => !server || hasWorlds(server.egg.name),
      })
      .addServerRoute({
        name: undefined,
        path: '/backups/partial',
        element: PartialRestorePage,
        permission: 'backups.read',
      })
      .addAdminRoute({
        name: () => staticText('capacity'),
        icon: faChartPie,
        path: '/rimetail-capacity',
        element: CapacityPage,
        permission: ['nodes.read'],
        category: 'infrastructure',
      })
      .addServerRouteInterceptor(arrangeRoutes);
    for (const category of categories) ctx.extensionRegistry.routes.addServerRouteCategory(category);

    ctx.extensionRegistry.pages.server.backups.enterSubNavigation((navigation) =>
      navigation.addItemInterceptor((items) => {
        items.push({
          name: () => staticText('partialTitle'),
          icon: faFileImport,
          link: `${items[0].link}/partial`,
        });
      }),
    );

    ctx.extensionRegistry.pages.admin.home.enterContainer((container) =>
      container.prependContentComponent(CapacityWarning),
    );

    if (this.getIndexVariable('addresses') === true) {
      ctx.extensionRegistry.pages.server.console.addStatCard(AddressCard);
    }

    ctx.extensionRegistry.pages.server.console
      .enterContainer((container) =>
        container
          .prependContentComponent(MemoryWarning)
          .prependContentComponent(CrashNotice)
          .prependContentComponent(SetupHelper),
      )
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
