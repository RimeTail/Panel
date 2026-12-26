type Localized = { en: string; sv: string };

interface OptionBase {
  key: string;
  label: Localized;
  hint: Localized;
  isRisky?: boolean;
}

export type ConfigOption = OptionBase &
  ({ kind: 'switch' } | { kind: 'number'; min: number; max: number } | { kind: 'select'; choices: string[] });

export type ConfigFileId = 'server' | 'paper-global' | 'paper-world' | 'purpur';

export interface ConfigFileDefinition {
  id: ConfigFileId;
  name: string;
  path: string;
  options: ConfigOption[];
}

const text = (en: string, sv: string): Localized => ({ en, sv });

const toggle = (key: string, label: Localized, hint: Localized, isRisky = false): ConfigOption => ({
  kind: 'switch',
  key,
  label,
  hint,
  isRisky,
});

const number = (key: string, min: number, max: number, label: Localized, hint: Localized): ConfigOption => ({
  kind: 'number',
  key,
  min,
  max,
  label,
  hint,
});

const select = (key: string, choices: string[], label: Localized, hint: Localized): ConfigOption => ({
  kind: 'select',
  key,
  choices,
  label,
  hint,
});

const world = (key: string): string => `world-settings.default.${key}`;

const serverOptions: ConfigOption[] = [
  number(
    'max-players',
    1,
    1000,
    text('Player slots', 'Spelarplatser'),
    text('How many players can be online at once.', 'Hur många spelare som kan vara online samtidigt.'),
  ),
  select(
    'gamemode',
    ['survival', 'creative', 'adventure', 'spectator'],
    text('Game mode', 'Spelläge'),
    text('What new players start in.', 'Läget nya spelare börjar i.'),
  ),
  toggle(
    'force-gamemode',
    text('Force game mode', 'Tvinga spelläge'),
    text(
      'Puts players back in that mode each time they join.',
      'Sätter tillbaka spelare i det läget varje gång de går med.',
    ),
  ),
  select(
    'difficulty',
    ['peaceful', 'easy', 'normal', 'hard'],
    text('Difficulty', 'Svårighetsgrad'),
    text(
      'Peaceful removes monsters. Hard makes them hit harder.',
      'Peaceful tar bort monster. Hard gör dem farligare.',
    ),
  ),
  toggle(
    'hardcore',
    text('Hardcore', 'Hardcore'),
    text('Players who die can only watch from then on.', 'Spelare som dör kan bara titta på efteråt.'),
    true,
  ),
  toggle(
    'pvp',
    text('Player fights', 'Strid mellan spelare'),
    text('Players can hurt each other.', 'Spelare kan skada varandra.'),
  ),
  toggle(
    'white-list',
    text('Whitelist', 'Vitlista'),
    text(
      'Only players on the whitelist can join. Add one with: whitelist add Name',
      'Bara spelare på vitlistan kan gå med. Lägg till en med: whitelist add Namn',
    ),
  ),
  toggle(
    'enforce-whitelist',
    text('Remove players not on the whitelist', 'Ta bort spelare utanför vitlistan'),
    text(
      'Also removes players who are online when the whitelist is reloaded.',
      'Tar även bort spelare som är online när vitlistan läses om.',
    ),
  ),
  toggle(
    'online-mode',
    text('Check Minecraft accounts', 'Kontrollera Minecraft-konton'),
    text(
      'Keep this on. When off, anyone can join under any name, also yours. Only turn it off behind a proxy.',
      'Låt detta vara på. Annars kan vem som helst gå med under vilket namn som helst, även ditt. Stäng bara av bakom en proxy.',
    ),
    true,
  ),
  number(
    'view-distance',
    3,
    32,
    text('View distance', 'Synavstånd'),
    text(
      'How many chunks players see. Lower uses less memory.',
      'Hur många chunks spelare ser. Lägre använder mindre minne.',
    ),
  ),
  number(
    'simulation-distance',
    3,
    32,
    text('Simulation distance', 'Simuleringsavstånd'),
    text(
      'How far from players mobs move and crops grow. Lower reduces lag.',
      'Hur långt från spelare mobbar rör sig och grödor växer. Lägre minskar lagg.',
    ),
  ),
  number(
    'entity-broadcast-range-percentage',
    10,
    1000,
    text('Mob view distance, %', 'Synavstånd för mobbar, %'),
    text(
      'How far away players see mobs and other players. 100 is normal.',
      'Hur långt bort spelare ser mobbar och andra spelare. 100 är normalt.',
    ),
  ),
  number(
    'spawn-protection',
    0,
    1000,
    text('Spawn protection', 'Skydd vid startplatsen'),
    text(
      'Blocks around spawn that only operators can change. 0 turns it off.',
      'Block runt startplatsen som bara operatörer kan ändra. 0 stänger av.',
    ),
  ),
  number(
    'player-idle-timeout',
    0,
    1440,
    text('Remove idle players after, minutes', 'Ta bort inaktiva spelare efter, minuter'),
    text('0 never removes them.', '0 tar aldrig bort dem.'),
  ),
  toggle(
    'allow-flight',
    text('Allow flying', 'Tillåt flygning'),
    text(
      'Stops the server from kicking players it thinks are flying. Turn on for flying plugins or mods.',
      'Servern sparkar inte ut spelare som verkar flyga. Slå på för tillägg eller moddar med flygning.',
    ),
  ),
  toggle(
    'allow-nether',
    text('Nether', 'Nether'),
    text('Players can enter the Nether.', 'Spelare kan gå till Nether.'),
  ),
  toggle(
    'spawn-monsters',
    text('Monsters', 'Monster'),
    text('Monsters appear in the dark.', 'Monster dyker upp i mörkret.'),
  ),
  toggle(
    'enable-command-block',
    text('Command blocks', 'Kommandoblock'),
    text('Needed by many adventure maps.', 'Behövs för många äventyrskartor.'),
  ),
  toggle(
    'generate-structures',
    text('Villages and other structures', 'Byar och andra byggnader'),
    text('Only counts for land nobody has visited yet.', 'Gäller bara mark som ingen har besökt än.'),
  ),
  toggle(
    'hide-online-players',
    text('Hide player names', 'Dölj spelarnamn'),
    text(
      'The server list shows how many play, but not who.',
      'Serverlistan visar hur många som spelar, men inte vilka.',
    ),
  ),
];

const paperGlobalOptions: ConfigOption[] = [
  toggle(
    'misc.enable-nether',
    text('Nether', 'Nether'),
    text('Turn off to run the server without a Nether.', 'Stäng av för att köra servern utan Nether.'),
  ),
  toggle(
    'collisions.enable-player-collisions',
    text('Players push each other', 'Spelare knuffar varandra'),
    text('Turn off so players can walk through each other.', 'Stäng av så att spelare kan gå genom varandra.'),
  ),
  number(
    'misc.max-joins-per-tick',
    1,
    100,
    text('Joins at once', 'Anslutningar samtidigt'),
    text(
      'Lower spreads the lag when many players join after a restart.',
      'Lägre sprider ut lagget när många går med efter en omstart.',
    ),
  ),
  number(
    'chunk-loading-basic.player-max-chunk-send-rate',
    -1,
    1000,
    text('Chunks sent per second', 'Skickade chunks per sekund'),
    text(
      'Per player. Lower helps slow connections. -1 has no limit.',
      'Per spelare. Lägre hjälper långsamma anslutningar. -1 har ingen gräns.',
    ),
  ),
  number(
    'chunk-loading-basic.player-max-chunk-generate-rate',
    -1,
    1000,
    text('New chunks per second', 'Nya chunks per sekund'),
    text(
      'Per player. Lower reduces lag when players explore. -1 has no limit.',
      'Per spelare. Lägre minskar lagg när spelare utforskar. -1 har ingen gräns.',
    ),
  ),
  toggle(
    'proxies.velocity.enabled',
    text('Behind a Velocity proxy', 'Bakom en Velocity-proxy'),
    text(
      'Only for servers behind Velocity. The secret must be set in the file too, or nobody can join.',
      'Bara för servrar bakom Velocity. Hemligheten måste också stå i filen, annars kan ingen gå med.',
    ),
    true,
  ),
];

const paperWorldOptions: ConfigOption[] = [
  toggle(
    'anticheat.anti-xray.enabled',
    text('Hide ores from X-ray', 'Dölj malm för X-ray'),
    text('Cheaters cannot see ores through walls.', 'Fuskare kan inte se malm genom väggar.'),
  ),
  select(
    'anticheat.anti-xray.engine-mode',
    ['1', '2', '3'],
    text('X-ray protection mode', 'Läge för X-ray-skydd'),
    text(
      '1 hides ores. 2 and 3 add fake ores, which is stronger but sends more data.',
      '1 döljer malm. 2 och 3 lägger till falsk malm, vilket är starkare men skickar mer data.',
    ),
  ),
  toggle(
    'entities.spawning.per-player-mob-spawns',
    text('Fair mob spawning', 'Rättvis mobfördelning'),
    text('Each player gets their own share of mobs.', 'Varje spelare får sin egen del av mobbarna.'),
  ),
  number(
    'collisions.max-entity-collisions',
    0,
    100,
    text('Mob pushing limit', 'Gräns för knuffande mobbar'),
    text('Lower reduces lag from crowded farms.', 'Lägre minskar lagg från trånga farmer.'),
  ),
  toggle(
    'chunks.prevent-moving-into-unloaded-chunks',
    text('Stop players at unloaded land', 'Stoppa spelare vid oladdad mark'),
    text(
      'Prevents lag when players move faster than the world loads.',
      'Förhindrar lagg när spelare rör sig snabbare än världen laddas.',
    ),
  ),
  toggle(
    'environment.optimize-explosions',
    text('Faster explosions', 'Snabbare explosioner'),
    text('Less lag when a lot of TNT goes off.', 'Mindre lagg när mycket TNT exploderar.'),
  ),
  toggle(
    'environment.disable-explosion-knockback',
    text('No explosion knockback', 'Ingen knuff från explosioner'),
    text('Explosions no longer throw players and mobs.', 'Explosioner kastar inte längre iväg spelare och mobbar.'),
  ),
  toggle(
    'environment.disable-thunder',
    text('No thunderstorms', 'Inga åskväder'),
    text('Lightning never strikes.', 'Blixten slår aldrig ner.'),
  ),
  toggle(
    'environment.disable-ice-and-snow',
    text('No new ice and snow', 'Ingen ny is och snö'),
    text('Weather does not freeze water or pile up snow.', 'Vädret fryser inte vatten och bygger inte upp snö.'),
  ),
  toggle(
    'entities.behavior.phantoms-only-attack-insomniacs',
    text('Phantoms only attack sleepless players', 'Fantomer anfaller bara sömnlösa'),
    text('Players who slept are left alone.', 'Spelare som har sovit lämnas i fred.'),
  ),
  toggle(
    'entities.spawning.all-chunks-are-slime-chunks',
    text('Slimes everywhere', 'Slajm överallt'),
    text('Slimes can appear under any chunk.', 'Slajm kan dyka upp under vilken chunk som helst.'),
  ),
  toggle(
    'lootables.auto-replenish',
    text('Refill treasure chests', 'Fyll på skattkistor'),
    text('Chests in structures get new loot after a while.', 'Kistor i byggnader får nytt innehåll efter ett tag.'),
  ),
  toggle(
    'hopper.disable-move-event',
    text('Faster hoppers', 'Snabbare trattar'),
    text(
      'Less lag, but plugins that filter or protect hoppers stop working.',
      'Mindre lagg, men tillägg som filtrerar eller skyddar trattar slutar fungera.',
    ),
    true,
  ),
];

const purpurOptions: ConfigOption[] = [
  number(
    'settings.blocks.barrel.rows',
    1,
    6,
    text('Barrel rows', 'Rader i tunnor'),
    text('3 is normal. Take items out before you lower this.', '3 är normalt. Töm tunnorna innan du sänker värdet.'),
  ),
  toggle(
    'settings.blocks.ender_chest.six-rows',
    text('Bigger ender chests', 'Större enderkistor'),
    text(
      'Six rows instead of three. Empty them before you turn this off.',
      'Sex rader i stället för tre. Töm dem innan du stänger av.',
    ),
  ),
  toggle(
    world('blocks.farmland.disable-trampling'),
    text('Protect farmland', 'Skydda åkermark'),
    text('Jumping no longer destroys crops.', 'Hopp förstör inte längre grödor.'),
  ),
  toggle(
    world('blocks.bed.explode'),
    text('Beds explode in the Nether and End', 'Sängar exploderar i Nether och End'),
    text('On is normal Minecraft.', 'På är vanliga Minecraft.'),
  ),
  toggle(
    world('blocks.respawn_anchor.explode'),
    text('Respawn anchors explode', 'Återfödelseankare exploderar'),
    text('On is normal Minecraft.', 'På är vanliga Minecraft.'),
  ),
  toggle(
    world('blocks.sign.allow-colors'),
    text('Colours on signs', 'Färger på skyltar'),
    text('Players with permission can use & codes.', 'Spelare med behörighet kan använda &-koder.'),
  ),
  toggle(
    world('mobs.creeper.allow-griefing'),
    text('Creepers destroy blocks', 'Creepers förstör block'),
    text('Turn off to keep buildings safe.', 'Stäng av för att skydda byggen.'),
  ),
  toggle(
    world('mobs.enderman.allow-griefing'),
    text('Endermen take blocks', 'Endermen tar block'),
    text('Turn off to keep the land whole.', 'Stäng av för att hålla marken hel.'),
  ),
  toggle(
    world('mobs.villager.can-be-leashed'),
    text('Leash villagers', 'Koppla bybor'),
    text('Makes moving villagers easy.', 'Gör det lätt att flytta bybor.'),
  ),
  toggle(
    world('mobs.villager.lobotomize.enabled'),
    text('Less lag from trapped villagers', 'Mindre lagg från instängda bybor'),
    text(
      'Villagers who cannot move stop looking for a way out. They still trade.',
      'Bybor som inte kan röra sig slutar leta efter en väg ut. De handlar ändå.',
    ),
  ),
  toggle(
    world('gameplay-mechanics.use-better-mending'),
    text('Better Mending', 'Bättre Mending'),
    text('Experience repairs the most damaged item first.', 'Erfarenhet lagar det mest skadade föremålet först.'),
  ),
  toggle(
    world('gameplay-mechanics.infinity-bow.works-without-arrows'),
    text('Infinity without arrows', 'Infinity utan pilar'),
    text('Infinity bows need no arrow in the inventory.', 'Infinity-bågar behöver ingen pil i inventariet.'),
  ),
  toggle(
    world('gameplay-mechanics.silk-touch.enabled'),
    text('Pick up spawners', 'Plocka upp spawners'),
    text('Silk Touch can move monster spawners.', 'Silk Touch kan flytta monsterspawners.'),
  ),
  toggle(
    world('gameplay-mechanics.player.totem-of-undying-works-in-inventory'),
    text('Totems work in the inventory', 'Totem fungerar i inventariet'),
    text('Players do not have to hold the totem.', 'Spelare behöver inte hålla i totemet.'),
  ),
  toggle(
    world('gameplay-mechanics.player.sleep-ignore-nearby-mobs'),
    text('Sleep with monsters nearby', 'Sov med monster i närheten'),
    text('Monsters no longer block the bed.', 'Monster hindrar inte längre sömn.'),
  ),
];

export const configFiles: ConfigFileDefinition[] = [
  { id: 'server', name: 'server.properties', path: '/server.properties', options: serverOptions },
  { id: 'paper-global', name: 'Paper', path: '/config/paper-global.yml', options: paperGlobalOptions },
  { id: 'paper-world', name: 'Paper worlds', path: '/config/paper-world-defaults.yml', options: paperWorldOptions },
  { id: 'purpur', name: 'Purpur', path: '/purpur.yml', options: purpurOptions },
];
