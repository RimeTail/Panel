import type { ServerRouteDefinition } from 'shared';
import { faChevronDown } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { UnstyledButton } from '@mantine/core';
import classNames from 'classnames';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { matchPath, useLocation } from 'react-router';
import Collapse from '@/elements/layout/Collapse.tsx';
import Sidebar from '@/elements/navigation/Sidebar.tsx';
import { type LazyString, resolveString } from '@/lib/lazy.ts';
import { to } from '@/lib/routes.ts';
import { useServerPermissions } from '@/plugins/usePermissions.ts';

interface Props {
  routes: ServerRouteDefinition[];
  serverId: string;
}

interface Section {
  id: string;
  name: LazyString | undefined;
  routes: ServerRouteDefinition[];
}

const actionsOf = (route: ServerRouteDefinition): string[] => (route.permission ? [route.permission].flat() : []);

function isRouteActive(route: ServerRouteDefinition, base: string, pathname: string): boolean {
  return (
    !!matchPath({ path: to(route.path, base), end: !!route.exact }, pathname) ||
    (route.activeMatches?.some((pattern) => matchPath({ path: pattern, end: false }, pathname)) ?? false)
  );
}

function RouteLinks({ routes, base }: { routes: ServerRouteDefinition[]; base: string }) {
  return routes.map((route) => (
    <Sidebar.Link
      key={route.path}
      to={to(route.path, base)}
      end={route.exact}
      icon={route.icon}
      name={resolveString(route.name)!}
      activeMatches={route.activeMatches}
    />
  ));
}

function NavigationSection({ section, base, pathname }: { section: Section; base: string; pathname: string }) {
  const contentId = useId();
  const hasActiveRoute = section.routes.some((route) => isRouteActive(route, base, pathname));
  const [opened, setOpened] = useState(hasActiveRoute);

  useEffect(() => {
    if (hasActiveRoute) setOpened(true);
  }, [hasActiveRoute]);

  return (
    <div className='mt-1'>
      <UnstyledButton
        aria-expanded={opened}
        aria-controls={contentId}
        onClick={() => setOpened(!opened)}
        className='flex! w-full items-center justify-between min-h-10 rounded-md! px-3.5! text-sm! font-medium! text-(--mantine-color-text)! transition-colors hover:bg-(--mantine-color-default-hover)!'
      >
        <span>{resolveString(section.name)}</span>
        <FontAwesomeIcon
          icon={faChevronDown}
          size='sm'
          className={classNames('transition-transform motion-reduce:transition-none', !opened && '-rotate-90')}
        />
      </UnstyledButton>
      <Collapse expanded={opened} id={contentId}>
        <RouteLinks routes={section.routes} base={base} />
      </Collapse>
    </div>
  );
}

export default function ServerNavigation({ routes, serverId }: Props) {
  const { pathname } = useLocation();
  const container = useRef<HTMLElement>(null);
  const { serverRouteCategories } = window.extensionContext.extensionRegistry.routes;
  const base = `/server/${serverId}`;

  const actions = useMemo(() => [...new Set(routes.flatMap(actionsOf))], [routes]);
  const permissions = useServerPermissions(actions);
  const visible = routes.filter((route) => {
    const required = actionsOf(route);
    return required.length === 0 || required.some((action) => permissions[actions.indexOf(action)]);
  });

  const categoryIds = new Set(serverRouteCategories.map(({ id }) => id));
  const uncategorized = visible.filter((route) => !route.category || !categoryIds.has(route.category));
  const sections = serverRouteCategories
    .map(({ id, name }) => ({ id, name, routes: visible.filter((route) => route.category === id) }))
    .filter((section) => section.routes.length > 0);

  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      container.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  return (
    <nav ref={container} className='server-navigation pb-2'>
      <RouteLinks routes={uncategorized} base={base} />
      {sections.map((section) => (
        <NavigationSection key={section.id} section={section} base={base} pathname={pathname} />
      ))}
    </nav>
  );
}
