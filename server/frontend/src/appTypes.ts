// One SmartFarm app (ERP, MES, CPS or the server console): what src/index.js renders for the app it was built for.
import { ComponentType, ReactNode } from 'react';

export type AppKey = 'erp' | 'mes' | 'cps' | 'server';
/** key: the menu permission (one key, or a list of which any one is enough); null = every signed-in user */
export interface AppRoute { path: string; key: string | string[] | null; component: ComponentType<any> }
export interface AppDef {
  app: AppKey;
  /** the sign-in page's description of the app */
  tagline: string;
  routes: AppRoute[];
  /** the frame of the app around its pages; by default the shared top bar, side navigation and breadcrumb */
  shell?: ComponentType<{ user: any; onLogout: () => void; children: ReactNode }>;
  /** shown instead of the sign-in page when the app opens without a connection to the server (MES field work) */
  offline?: ComponentType<{ user: any; standalone?: boolean }>;
}
