import type { SoftwareId } from './softwareCatalog.ts';
import arclight from './logos/arclight.webp';
import aspaper from './logos/aspaper.webp';
import bungeecord from './logos/bungeecord.webp';
import canvas from './logos/canvas.webp';
import divinemc from './logos/divinemc.webp';
import fabric from './logos/fabric.webp';
import folia from './logos/folia.webp';
import forge from './logos/forge.webp';
import leaf from './logos/leaf.webp';
import leaves from './logos/leaves.webp';
import legacyFabric from './logos/legacy-fabric.webp';
import magma from './logos/magma.webp';
import mohist from './logos/mohist.webp';
import neoforge from './logos/neoforge.webp';
import nodejs from './logos/nodejs.svg';
import paper from './logos/paper.webp';
import pluto from './logos/pluto.webp';
import pufferfish from './logos/pufferfish.webp';
import purpur from './logos/purpur.webp';
import python from './logos/python.svg';
import quilt from './logos/quilt.webp';
import rust from './logos/rust.svg';
import spigot from './logos/spigot.webp';
import sponge from './logos/sponge.webp';
import vanilla from './logos/vanilla.webp';
import velocityCtd from './logos/velocity-ctd.webp';
import velocity from './logos/velocity.webp';
import waterfall from './logos/waterfall.webp';
import youer from './logos/youer.webp';

export const softwareLogos: Record<SoftwareId, string> = {
  paper,
  purpur,
  fabric,
  forge,
  neoforge,
  vanilla,
  velocity,
  folia,
  spigot,
  sponge,
  pufferfish,
  bungeecord,
  waterfall,
  quilt,
  canvas,
  divinemc,
  leaf,
  leaves,
  pluto,
  aspaper,
  arclight,
  mohist,
  youer,
  magma,
  legacyFabric,
  velocityCtd,
};

const eggLogos: Record<string, string> = {
  Arclight: arclight,
  Bungeecord: bungeecord,
  CanvasMC: canvas,
  Fabric: fabric,
  Folia: folia,
  'Forge Enhanced': forge,
  Leaf: leaf,
  MohistMC: mohist,
  NeoForge: neoforge,
  'Node.js': nodejs,
  Paper: paper,
  Purpur: purpur,
  'Purpur-Geyser-Floodgate': purpur,
  Python: python,
  Quilt: quilt,
  Rust: rust,
  Spigot: spigot,
  SpongeVanilla: sponge,
  'Vanilla Bedrock': vanilla,
  'Vanilla Minecraft': vanilla,
  Velocity: velocity,
  Waterfall: waterfall,
};

export const logoOfEgg = (eggName: string): string | null => eggLogos[eggName] ?? null;

export const needsLightBackground = (logo: string): boolean => logo === rust;
