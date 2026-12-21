// The CPS areas that gather several pages under tabs, in the layout of the CPS screens: the area overview first (tiles
// and charts from GET /api/cps/summary/:area), then the tools of the area. ?page= keeps the open tab in the address
// (the pages keep their own ?tab=).
import React from 'react';
import Hub from '../server/frontend/src/components/Hub';
import { GrowthOverview, ModelsOverview, ScenariosOverview, SourcesOverview, YieldOverview } from './CpsScreens';
import GrowthPage from './GrowthPage';
import TwinPage from './TwinPage';
import DecisionPage from './DecisionPage';
import SimulationPage, { HistoryTab, PredictionsTab, ScenariosTab } from './SimulationPage';
import DataSourcesPage from './DataSourcesPage';
import EnvironmentPage from './EnvironmentPage';
import SensorsPage from './SensorsPage';
import ModelsPage from './ModelsPage';
import { FormulaLibrary, GreenhouseClimateTab, SensorHealthTab, WaterBalanceTab } from './EnginePage';

type U = { user: any };

export function GrowthHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'cps', render: () => <GrowthOverview /> },
    { key: 'monitoring', label: 'Growth Monitoring', icon: 'sprout', need: 'cps', render: () => <GrowthPage user={user} /> },
    { key: 'twin', label: 'Digital Twin', icon: 'map', need: 'cps', render: () => <TwinPage /> },
    { key: 'decision', label: 'Alerts & Decisions', icon: 'bell', need: 'cps', render: () => <DecisionPage user={user} /> }
  ]} />;
}

export function YieldHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'cps', render: () => <YieldOverview /> },
    { key: 'predictions', label: 'Predictions', icon: 'chart', need: 'cps', render: () => <PredictionsTab /> },
    { key: 'simulation', label: 'Simulation Setup', icon: 'flask', need: 'cps', render: () => <SimulationPage /> },
    { key: 'history', label: 'History', icon: 'history', need: 'cps', render: () => <HistoryTab /> }
  ]} />;
}

export function SourcesHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'cps', render: () => <SourcesOverview /> },
    { key: 'register', label: 'Source Register', icon: 'list', need: 'cps', render: () => <DataSourcesPage /> },
    { key: 'environment', label: 'Weather & Micro-Climate', icon: 'thermo', need: 'cps', render: () => <EnvironmentPage /> },
    { key: 'sensors', label: 'Field Sensors', icon: 'gauge', need: 'cps', render: () => <SensorsPage user={user} /> },
    { key: 'water', label: 'Water Balance', icon: 'droplet', need: 'cps', render: () => <WaterBalanceTab /> },
    { key: 'greenhouse', label: 'Greenhouse Climate', icon: 'thermo', need: 'cps', render: () => <GreenhouseClimateTab /> },
    { key: 'health', label: 'Sensor Health', icon: 'activity', need: 'cps', render: () => <SensorHealthTab /> }
  ]} />;
}

export function ModelsHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Model Overview', icon: 'overview', need: 'cps', render: () => <ModelsOverview /> },
    { key: 'evaluation', label: 'Model Evaluation', icon: 'target', need: 'cps', render: () => <ModelsPage /> },
    { key: 'formulas', label: 'Formula Library', icon: 'flask', need: 'cps', render: () => <FormulaLibrary /> }
  ]} />;
}

export function ScenariosHub({ user }: U) {
  return <Hub user={user} param="page" tabs={[
    { key: 'overview', label: 'Overview', icon: 'overview', need: 'cps', render: () => <ScenariosOverview /> },
    { key: 'create', label: 'Create & Compare', icon: 'target', need: 'cps', render: () => <ScenariosTab /> },
    { key: 'library', label: 'Library', icon: 'history', need: 'cps', render: () => <HistoryTab /> }
  ]} />;
}

export { moved } from '../server/frontend/src/components/Hub';
