// The SmartFarm ERP app (built with REACT_APP_SYSTEM=erp, served at /erp): the 13 ERP areas and the ERP dashboard, in the light ERP frame (ErpShell).
import { AppDef } from '../server/frontend/src/appTypes';
import ErpShell from './ErpShell';
import ErpDashboard from './ErpDashboard';
import AuthorityPage from './AuthorityPage';
import LandPage from './LandPage';
import PlanningPage from './PlanningPage';
import HrPage from './areas/HrPage';
import TmPage from './areas/TmPage';
import WmPage from './areas/WmPage';
import SfmPage from './areas/SfmPage';
import FemPage from './areas/FemPage';
import PoPage from './areas/PoPage';
import PmPage from './areas/PmPage';
import QmPage from './areas/QmPage';
import FiPage from './areas/FiPage';
import MrPage from './areas/MrPage';
import Decision from '../mes/Decision';

const erp: AppDef = {
  app: 'erp',
  tagline: 'Enterprise resource planning for the seed farm: planning, land, water, seed and materials, equipment, labour, quality, technology, finance and review.',
  shell: ErpShell,
  routes: [
    { path: '/erp', key: 'dashboard', component: ErpDashboard },
    { path: '/erp/planning', key: ['erp_pl', 'erp_pl_approve'], component: PlanningPage },
    { path: '/erp/land', key: 'erp_lm', component: LandPage },
    { path: '/erp/am', key: 'erp_am', component: AuthorityPage },
    { path: '/erp/decision', key: 'decision', component: Decision },
    { path: '/erp/hr', key: 'erp_hr', component: HrPage },
    { path: '/erp/tm', key: 'erp_tm', component: TmPage },
    { path: '/erp/water', key: 'erp_wm', component: WmPage },
    { path: '/erp/sfm', key: 'erp_sfm', component: SfmPage },
    { path: '/erp/equipment', key: 'erp_fem', component: FemPage },
    { path: '/erp/production', key: 'erp_po', component: PoPage },
    { path: '/erp/products', key: 'erp_pm', component: PmPage },
    { path: '/erp/quality', key: 'erp_qm', component: QmPage },
    { path: '/erp/finance', key: 'erp_fi', component: FiPage },
    { path: '/erp/review', key: 'erp_mr', component: MrPage }
  ]
};
export default erp;
