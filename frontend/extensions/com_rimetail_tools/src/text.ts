import { globalTranslationHandle } from 'shared';
import { useTranslations } from '@/providers/TranslationProvider.tsx';

const english = {
  addons: 'Plugins',
  software: 'Software',
  addonsTitle: 'Plugins and mods',
  searchAddons: 'Search Modrinth',
  allVersions: 'All Minecraft versions',
  minecraftVersion: 'Minecraft version',
  install: 'Install',
  installed: 'Installed',
  browse: 'Browse',
  remove: 'Remove',
  enable: 'Enable',
  disable: 'Disable',
  disabled: 'Disabled',
  downloads: 'downloads',
  by: 'by',
  chooseVersion: 'Version',
  noCompatible: 'No version fits this server.',
  requires: 'Also needs: {names}. Install these too.',
  installedToast: '{name} installed. Restart the server to load it.',
  changedToast: 'Saved. Restart the server to apply it.',
  removedToast: '{name} moved to the file trash.',
  replaceNotice: '{name} already exists. Remove it first.',
  noneFound: 'Nothing found',
  noneFoundHint: 'Try another word or Minecraft version.',
  noneInstalled: 'Nothing installed yet',
  noneInstalledHint: 'Files you install or upload to /{directory} show up here.',
  noAddons: 'Vanilla has no plugins',
  noAddonsHint: 'Switch to Paper, Purpur, Folia or Fabric under Software first.',
  unsupported: 'Not available for this server type',
  unsupportedHint: 'Change the version under Startup instead.',
  current: 'Current',
  softwareHint: 'Pick what the server runs on. Worlds, settings and plugins stay in place.',
  switchTo: 'Switch to {name}',
  switchTitle: 'Change server software?',
  switchWarning:
    'The server file is replaced by {name}. The old file goes to the file trash. Make a backup first: a world opened in a newer Minecraft version cannot go back to an older one.',
  stopFirst: 'Stop the server first.',
  switchedToast: '{name} is ready. Start the server.',
  javaMissing: '{name} needs Java {java}. Choose it under Startup.',
  reinstallHint: 'Reinstalling the server under Settings brings back its original software.',
  logs: 'Sorted log',
  all: 'All',
  errors: 'Errors',
  warnings: 'Warnings',
  messages: 'Messages',
  copy: 'Copy',
  share: 'Upload to mclo.gs',
  shareHint: 'Creates a link that anyone who has it can open.',
  shared: 'Link copied: {url}',
  sharedNoCopy: 'Uploaded: {url}',
  open: 'Open',
  emptyLog: 'No lines here.',
  refresh: 'Refresh',
};

const swedish: typeof english = {
  addons: 'Plugins',
  software: 'Programvara',
  addonsTitle: 'Plugins och moddar',
  searchAddons: 'Sök på Modrinth',
  allVersions: 'Alla Minecraft-versioner',
  minecraftVersion: 'Minecraft-version',
  install: 'Installera',
  installed: 'Installerade',
  browse: 'Bläddra',
  remove: 'Ta bort',
  enable: 'Aktivera',
  disable: 'Inaktivera',
  disabled: 'Inaktiverad',
  downloads: 'nedladdningar',
  by: 'av',
  chooseVersion: 'Version',
  noCompatible: 'Ingen version passar den här servern.',
  requires: 'Behöver även: {names}. Installera dem också.',
  installedToast: '{name} är installerad. Starta om servern för att ladda den.',
  changedToast: 'Sparat. Starta om servern för att använda ändringen.',
  removedToast: '{name} flyttades till papperskorgen.',
  replaceNotice: '{name} finns redan. Ta bort den först.',
  noneFound: 'Inget hittades',
  noneFoundHint: 'Prova ett annat ord eller en annan Minecraft-version.',
  noneInstalled: 'Inget installerat ännu',
  noneInstalledHint: 'Filer som du installerar eller laddar upp till /{directory} visas här.',
  noAddons: 'Vanilla har inga plugins',
  noAddonsHint: 'Byt först till Paper, Purpur, Folia eller Fabric under Programvara.',
  unsupported: 'Finns inte för den här servertypen',
  unsupportedHint: 'Ändra versionen under Uppstart i stället.',
  current: 'Nuvarande',
  softwareHint: 'Välj vad servern ska köra. Världar, inställningar och plugins finns kvar.',
  switchTo: 'Byt till {name}',
  switchTitle: 'Byta programvara?',
  switchWarning:
    'Serverfilen ersätts av {name}. Den gamla filen hamnar i papperskorgen. Gör en säkerhetskopia först: en värld som öppnats i en nyare Minecraft-version kan inte gå tillbaka till en äldre.',
  stopFirst: 'Stoppa servern först.',
  switchedToast: '{name} är klar. Starta servern.',
  javaMissing: '{name} behöver Java {java}. Välj det under Uppstart.',
  reinstallHint: 'Om du installerar om servern under Inställningar återställs den ursprungliga programvaran.',
  logs: 'Sorterad logg',
  all: 'Alla',
  errors: 'Fel',
  warnings: 'Varningar',
  messages: 'Meddelanden',
  copy: 'Kopiera',
  share: 'Ladda upp till mclo.gs',
  shareHint: 'Skapar en länk som alla som har den kan öppna.',
  shared: 'Länken är kopierad: {url}',
  sharedNoCopy: 'Uppladdad: {url}',
  open: 'Öppna',
  emptyLog: 'Inga rader här.',
  refresh: 'Uppdatera',
};

export type TextKey = keyof typeof english;

function translate(language: string, key: TextKey, values: Record<string, string | number> = {}): string {
  const template = (language === 'sv' ? swedish : english)[key];

  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(values[name] ?? placeholder));
}

export const staticText = (key: TextKey): string => translate(globalTranslationHandle?.language ?? 'en', key);

export function useText() {
  const { language } = useTranslations();

  return (key: TextKey, values?: Record<string, string | number>) => translate(language, key, values);
}
