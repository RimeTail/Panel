import type { TextKey } from './text.ts';

export interface AddonKind {
  directory: 'plugins' | 'mods';
  loaders: string[];
}

type SoftwareGroup = 'recommended' | 'established' | 'experimental' | 'more';
type SoftwareFamily = 'plugins' | 'mods' | 'hybrid' | 'vanilla' | 'proxy';

interface SoftwareEntry {
  name: string;
  about: TextKey;
  group: SoftwareGroup;
  family: SoftwareFamily;
  addons: AddonKind | null;
  catalogue?: string;
  status?: 'deprecated' | 'experimental';
}

const plugins = (...loaders: string[]): AddonKind => ({ directory: 'plugins', loaders });
const mods = (...loaders: string[]): AddonKind => ({ directory: 'mods', loaders });

const paperPlugins = plugins('paper', 'spigot', 'bukkit');
const purpurPlugins = plugins('purpur', 'paper', 'spigot', 'bukkit');
const spigotPlugins = plugins('spigot', 'bukkit');

const entries = {
  paper: { name: 'Paper', about: 'aboutPaper', group: 'recommended', family: 'plugins', addons: paperPlugins },
  purpur: { name: 'Purpur', about: 'aboutPurpur', group: 'recommended', family: 'plugins', addons: purpurPlugins },
  fabric: { name: 'Fabric', about: 'aboutFabric', group: 'recommended', family: 'mods', addons: mods('fabric') },
  forge: {
    name: 'Forge',
    about: 'aboutForge',
    group: 'recommended',
    family: 'mods',
    addons: mods('forge'),
    catalogue: 'FORGE',
  },
  neoforge: {
    name: 'NeoForge',
    about: 'aboutNeoforge',
    group: 'recommended',
    family: 'mods',
    addons: mods('neoforge'),
    catalogue: 'NEOFORGE',
  },
  vanilla: { name: 'Vanilla', about: 'aboutVanilla', group: 'recommended', family: 'vanilla', addons: null },
  velocity: {
    name: 'Velocity',
    about: 'aboutVelocity',
    group: 'recommended',
    family: 'proxy',
    addons: plugins('velocity'),
    catalogue: 'VELOCITY',
  },
  folia: { name: 'Folia', about: 'aboutFolia', group: 'established', family: 'plugins', addons: plugins('folia') },
  spigot: {
    name: 'Spigot',
    about: 'aboutSpigot',
    group: 'established',
    family: 'plugins',
    addons: spigotPlugins,
    catalogue: 'SPIGOT',
  },
  sponge: {
    name: 'Sponge',
    about: 'aboutSponge',
    group: 'established',
    family: 'mods',
    addons: mods('sponge'),
    catalogue: 'SPONGE',
    status: 'experimental',
  },
  pufferfish: {
    name: 'Pufferfish',
    about: 'aboutPufferfish',
    group: 'established',
    family: 'plugins',
    addons: paperPlugins,
    catalogue: 'PUFFERFISH',
    status: 'deprecated',
  },
  bungeecord: {
    name: 'BungeeCord',
    about: 'aboutBungeecord',
    group: 'established',
    family: 'proxy',
    addons: plugins('bungeecord'),
    catalogue: 'BUNGEECORD',
  },
  waterfall: {
    name: 'Waterfall',
    about: 'aboutWaterfall',
    group: 'established',
    family: 'proxy',
    addons: plugins('waterfall', 'bungeecord'),
    catalogue: 'WATERFALL',
    status: 'deprecated',
  },
  quilt: {
    name: 'Quilt',
    about: 'aboutQuilt',
    group: 'experimental',
    family: 'mods',
    addons: mods('quilt', 'fabric'),
    catalogue: 'QUILT',
    status: 'experimental',
  },
  canvas: {
    name: 'Canvas',
    about: 'aboutCanvas',
    group: 'experimental',
    family: 'plugins',
    addons: plugins('folia'),
    catalogue: 'CANVAS',
  },
  divinemc: {
    name: 'DivineMC',
    about: 'aboutDivinemc',
    group: 'experimental',
    family: 'plugins',
    addons: purpurPlugins,
    catalogue: 'DIVINEMC',
  },
  leaf: {
    name: 'Leaf',
    about: 'aboutLeaf',
    group: 'more',
    family: 'plugins',
    addons: purpurPlugins,
    catalogue: 'LEAF',
  },
  leaves: {
    name: 'Leaves',
    about: 'aboutLeaves',
    group: 'more',
    family: 'plugins',
    addons: paperPlugins,
    catalogue: 'LEAVES',
  },
  pluto: {
    name: 'Pluto',
    about: 'aboutPluto',
    group: 'more',
    family: 'plugins',
    addons: paperPlugins,
    catalogue: 'PLUTO',
  },
  aspaper: {
    name: 'ASPaper',
    about: 'aboutAspaper',
    group: 'more',
    family: 'plugins',
    addons: paperPlugins,
    catalogue: 'ASPAPER',
  },
  arclight: {
    name: 'Arclight',
    about: 'aboutArclight',
    group: 'more',
    family: 'hybrid',
    addons: spigotPlugins,
    catalogue: 'ARCLIGHT',
    status: 'experimental',
  },
  mohist: {
    name: 'Mohist',
    about: 'aboutMohist',
    group: 'more',
    family: 'hybrid',
    addons: spigotPlugins,
    catalogue: 'MOHIST',
  },
  youer: {
    name: 'Youer',
    about: 'aboutYouer',
    group: 'more',
    family: 'hybrid',
    addons: purpurPlugins,
    catalogue: 'YOUER',
  },
  magma: {
    name: 'Magma',
    about: 'aboutMagma',
    group: 'more',
    family: 'hybrid',
    addons: spigotPlugins,
    catalogue: 'MAGMA',
    status: 'deprecated',
  },
  legacyFabric: {
    name: 'Legacy Fabric',
    about: 'aboutLegacyFabric',
    group: 'more',
    family: 'mods',
    addons: mods('legacy-fabric'),
    catalogue: 'LEGACY_FABRIC',
  },
  velocityCtd: {
    name: 'Velocity-CTD',
    about: 'aboutVelocityCtd',
    group: 'more',
    family: 'proxy',
    addons: plugins('velocity'),
    catalogue: 'VELOCITY_CTD',
  },
} satisfies Record<string, SoftwareEntry>;

export type SoftwareId = keyof typeof entries;

export const softwareCatalog: Record<SoftwareId, SoftwareEntry> = entries;
export const softwareIds = Object.keys(entries) as SoftwareId[];
export const softwareGroups: { id: SoftwareGroup; label: TextKey }[] = [
  { id: 'recommended', label: 'groupRecommended' },
  { id: 'established', label: 'groupEstablished' },
  { id: 'experimental', label: 'groupExperimental' },
  { id: 'more', label: 'groupMore' },
];

const eggSoftware: Record<string, SoftwareId> = {
  Paper: 'paper',
  Purpur: 'purpur',
  'Purpur-Geyser-Floodgate': 'purpur',
  Folia: 'folia',
  Fabric: 'fabric',
  'Vanilla Minecraft': 'vanilla',
  Leaf: 'leaf',
  CanvasMC: 'canvas',
  Spigot: 'spigot',
  Arclight: 'arclight',
  MohistMC: 'mohist',
  Quilt: 'quilt',
  SpongeVanilla: 'sponge',
  'Forge Enhanced': 'forge',
  Velocity: 'velocity',
  Bungeecord: 'bungeecord',
  Waterfall: 'waterfall',
};

export const softwareOfEgg = (eggName: string): SoftwareId | null => eggSoftware[eggName] ?? null;

const bungeeSoftware: SoftwareId[] = ['bungeecord', 'waterfall'];

export function softwareForEgg(eggName: string): SoftwareId[] {
  const own = softwareOfEgg(eggName);
  if (!own) return [];
  if (softwareCatalog[own].family !== 'proxy') {
    return softwareIds.filter((id) => softwareCatalog[id].family !== 'proxy');
  }

  return bungeeSoftware.includes(own) ? bungeeSoftware : ['velocity', 'velocityCtd'];
}

export function changesWorldFormat(from: SoftwareId | null, to: SoftwareId): boolean {
  if (!from || from === to) return false;
  const [previous, next] = [softwareCatalog[from].family, softwareCatalog[to].family];

  return (
    (previous === 'plugins') !== (next === 'plugins') ||
    previous === 'hybrid' ||
    (previous === 'mods' && next !== 'mods')
  );
}
