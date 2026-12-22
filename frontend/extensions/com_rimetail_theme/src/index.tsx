import type { MantineColorsTuple, MantineThemeOverride } from '@mantine/core';
import { Extension, ExtensionContext } from 'shared';
import Anchor from '@/elements/typography/Anchor.tsx';
import summit from './images/summit.webp';

const navy: MantineColorsTuple = [
  '#eaf2fb',
  '#cbd9ea',
  '#a3b6cc',
  '#7088a5',
  '#294261',
  '#1b3352',
  '#0f1f34',
  '#07111f',
  '#050c17',
  '#030810',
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
  return (
    <span className='flex flex-row gap-3'>
      <Anchor size='xs' href='https://billing.rimetail.com' target='_blank'>
        RimeTail client area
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
      colors: { dark: navy, blue: frost },
      primaryColor: 'blue',
      fontFamily: bodyFont,
      headings: { fontFamily: displayFont },
      defaultRadius: 'md',
    };
  }
}

export default new RimeTailTheme();
