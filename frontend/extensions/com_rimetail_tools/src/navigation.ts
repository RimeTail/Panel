import type { ServerRouteCategory, ServerRouteDefinition } from 'shared';
import { staticText } from './text.ts';

const topRoutes = ['/', '/files'];

const layout: { id: string; name: string | (() => string); routes: string[] }[] = [
  {
    id: 'configuration',
    name: () => staticText('navConfiguration'),
    routes: ['/split', '/transfer', '/deploy'],
  },
  {
    id: 'minecraft',
    name: 'Minecraft',
    routes: ['/software', '/addons', '/modpacks', '/worlds', '/players', '/config', '/customization', '/lag'],
  },
  {
    id: 'operations',
    name: () => staticText('navOperations'),
    routes: ['/schedules', '/databases', '/backups', '/alerts'],
  },
  {
    id: 'network',
    name: () => staticText('navNetwork'),
    routes: ['/network', '/address', '/listing'],
  },
  {
    id: 'environment',
    name: () => staticText('navEnvironment'),
    routes: ['/settings', '/startup', '/mounts'],
  },
  {
    id: 'access',
    name: () => staticText('navAccess'),
    routes: ['/subusers', '/activity'],
  },
];

export const categories: ServerRouteCategory[] = layout.map(({ id, name }) => ({ id, name }));

export function arrangeRoutes(routes: ServerRouteDefinition[]): void {
  const remaining = new Map(routes.map((route) => [route.path, route]));
  const place = (paths: string[], category?: string): ServerRouteDefinition[] =>
    paths.flatMap((path) => {
      const route = remaining.get(path);
      remaining.delete(path);

      return route ? [{ ...route, category }] : [];
    });
  const arranged = [...place(topRoutes), ...layout.flatMap(({ id, routes: paths }) => place(paths, id))];

  routes.splice(0, routes.length, ...arranged, ...remaining.values());
}
