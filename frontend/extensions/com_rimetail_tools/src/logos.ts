import type { SoftwareId } from './software.ts';
import arclight from './logos/arclight.webp';
import bungeecord from './logos/bungeecord.webp';
import canvas from './logos/canvas.webp';
import fabric from './logos/fabric.webp';
import folia from './logos/folia.webp';
import forge from './logos/forge.webp';
import leaf from './logos/leaf.webp';
import mohist from './logos/mohist.webp';
import neoforge from './logos/neoforge.webp';
import nodejs from './logos/nodejs.svg';
import paper from './logos/paper.webp';
import purpur from './logos/purpur.webp';
import python from './logos/python.svg';
import quilt from './logos/quilt.webp';
import rust from './logos/rust.svg';
import spigot from './logos/spigot.webp';
import sponge from './logos/sponge.webp';
import vanilla from './logos/vanilla.webp';
import velocity from './logos/velocity.webp';
import waterfall from './logos/waterfall.webp';

export const softwareLogos: Record<SoftwareId, string> = { paper, purpur, folia, fabric, vanilla };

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
