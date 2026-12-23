import type { MantineColorsTuple, MantineThemeOverride } from '@mantine/core';
import { Extension, ExtensionContext } from 'shared';
import Anchor from '@/elements/typography/Anchor.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import summit from './images/summit.webp';

const night: MantineColorsTuple = [
  '#e9eef4',
  '#c9d2dd',
  '#a0acba',
  '#75818f',
  '#2a323d',
  '#1f2630',
  '#131920',
  '#0b0f14',
  '#070a0e',
  '#040609',
];

const frost: MantineColorsTuple = [
  '#e8f3fd',
  '#cfe4fb',
  '#aed3f9',
  '#8fc3f7',
  '#64acf0',
  '#4497e9',
  '#2f80d2',
  '#2169b3',
  '#1c5a99',
  '#164a80',
];

const bodyFont = "'Figtree Variable', 'Segoe UI', system-ui, sans-serif";
const displayFont = "'Bricolage Grotesque Variable', 'Figtree Variable', system-ui, sans-serif";

function AuthBackground() {
  return <div className='rimetail-auth-background' style={{ backgroundImage: `url(${summit})` }} aria-hidden />;
}

function FooterLinks() {
  const { language } = useTranslations();

  return (
    <span className='flex flex-row gap-3'>
      <Anchor size='xs' href='https://billing.rimetail.com' target='_blank'>
        {language === 'sv' ? 'RimeTail kundområde' : 'RimeTail client area'}
      </Anchor>
      <Anchor size='xs' href='https://rimetail.com/support/' target='_blank'>
        Support
      </Anchor>
    </span>
  );
}

class RimeTailTheme extends Extension {
  public initialize(ctx: ExtensionContext): void {
    ctx.extensionRegistry.pages.auth.prependComponent(AuthBackground);
    ctx.extensionRegistry.elements.enterCopyright((copyright) => copyright.prependComponent(FooterLinks));
  }

  public initializeMantineTheme(_ctx: ExtensionContext): MantineThemeOverride {
    return {
      colors: { dark: night, blue: frost },
      primaryColor: 'blue',
      fontFamily: bodyFont,
      headings: { fontFamily: displayFont, fontWeight: '600' },
      defaultRadius: 'md',
      components: { ThemeIcon: { defaultProps: { variant: 'light', color: 'gray' } } },
    };
  }
}

export default new RimeTailTheme();
