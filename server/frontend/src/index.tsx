// Entry of the four SmartFarm apps. server/frontend/run.js builds this project once per app with REACT_APP_SYSTEM set to
// erp, mes, cps or server; the conditions below are constants in each build, so a bundle holds only its own app's pages.
// The Material UI theme (theme/muiTheme.ts) starts with the app's own accent; inside an app, ModuleShell switches it to
// the accent, scheme and density the user chose. MUI's styles are injected first, so index.css can still refine them.
import React from 'react';
import ReactDOM from 'react-dom';
import { StyledEngineProvider, ThemeProvider } from '@mui/material/styles';
import './index.css';
import App from './App';
import { APP_ACCENT, appTheme } from './theme/muiTheme';
import type { AppDef } from './appTypes';

const system = process.env.REACT_APP_SYSTEM || 'server';
let def: AppDef;
/* eslint-disable @typescript-eslint/no-var-requires */
if (system === 'erp') def = require('../../../erp/app').default;
else if (system === 'mes') def = require('../../../mes/app').default;
else if (system === 'cps') def = require('../../../cps/app').default;
else def = require('./console/app').default;
/* eslint-enable @typescript-eslint/no-var-requires */

ReactDOM.render(
  <StyledEngineProvider injectFirst>
    <ThemeProvider theme={appTheme({ accent: APP_ACCENT[system] || 'emerald' })}>
      <App def={def} />
    </ThemeProvider>
  </StyledEngineProvider>,
  document.getElementById('root')
);
