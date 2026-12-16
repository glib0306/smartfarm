// The overview of an ERP area (components/AreaOverview): four key-figure tiles, a breakdown donut, plan against actual
// by month, the latest records and progress bars, from GET /api/erp/summary/:area (the records of the area). The area's
// own figures, maps and analyses follow below it on the overview tab.
import React from 'react';
import SummaryOverview, { SummaryKpis } from '../server/frontend/src/components/AreaOverview';

export type { SummaryKpi, SummaryColumn, AreaSummary } from '../server/frontend/src/components/AreaOverview';
export { KpiTile, kpiValue } from '../server/frontend/src/components/AreaOverview';

const KPI_ICONS: Record<string, string[]> = {
  am: ['org', 'users', 'key', 'lock'], pl: ['clipboard', 'check', 'history', 'map'], hr: ['users', 'check', 'history', 'badge'],
  tm: ['flask', 'trend', 'coins', 'log'], lm: ['map', 'sprout', 'layers', 'leaf'], wm: ['droplet', 'gauge', 'trend', 'calendar'],
  sfm: ['box', 'money', 'alert', 'truck'], fem: ['tractor', 'check', 'wrench', 'clipboard'], po: ['sprout', 'clipboard', 'history', 'target'],
  pm: ['package', 'trend', 'truck', 'settings'], qm: ['check', 'badge', 'alert', 'log'], fi: ['coins', 'money', 'trend', 'gauge'],
  mr: ['log', 'coins', 'target', 'badge']
};

export default function AreaOverview({ area }: { area: string }) {
  return <SummaryOverview path={'/erp/summary/' + area} icons={KPI_ICONS[area] || KPI_ICONS.am} />;
}

/** only the key-figure tiles of an area (areas whose first tab is not an overview) */
export function AreaKpis({ area }: { area: string }) {
  return <SummaryKpis path={'/erp/summary/' + area} icons={KPI_ICONS[area] || KPI_ICONS.am} />;
}
