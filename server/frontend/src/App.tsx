// SmartFarm front end: the shell of one app - ERP, MES, CPS or the server console (src/index.tsx picks it when the app
// is built). Each app has its own address (/erp, /mes, /cps; the server console at /), sign-in page, menu and pages.
// One account works in all of them: they share the server, so a sign-in in one app is valid in the others.
// An address of another app (a link from one app to another's page) is opened in that app with a full page load.
import React, { ReactElement, useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Redirect, Route, RouteComponentProps, Switch } from 'react-router-dom';
import Button from '@mui/material/Button';
import Alert from '@mui/material/Alert';
import { api, setToken, getToken, LOGOUT_EVENT, ApiError } from './api';
import { startRealtime, stopRealtime } from './realtime';
import { Header, Nav, Breadcrumb, allowed, appOf, appSystem, systemPages, APP_TITLES } from './components/Shell';
import { Notifier, Loading } from './components/ui';
import Login from './pages/Login';
import type { AppDef, AppKey } from './appTypes';

/* eslint-disable @typescript-eslint/no-explicit-any */
type User = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

function NoAccess(): ReactElement {
  return <Alert severity="warning" className="sf-warning">Your account does not have permission for this page.</Alert>;
}

// the app has no page for this account: say so and offer the apps it may use
function NoAppAccess({ user, app, onLogout }: { user: User; app: AppKey; onLogout: () => void }): ReactElement {
  const others = (['server', 'erp', 'mes', 'cps'] as AppKey[]).filter((a) => a !== app && systemPages(user, appSystem(a)).length);
  return (
    <Alert severity="warning" sx={{ m: 5 }}>
      <p><b>{user.full_name}</b> ({user.username}) has no page in SmartFarm {APP_TITLES[app]}.</p>
      {others.length > 0 && <p>Open: {others.map((a) => <a key={a} href={appSystem(a).path} style={{ marginRight: 12 }}>SmartFarm {APP_TITLES[a]}</a>)}</p>}
      <Button className="btn" onClick={onLogout}>Log out</Button>
    </Alert>
  );
}

// an address of another app: load that app
function OtherApp({ location }: { location: RouteComponentProps['location'] }): ReactElement {
  useEffect(() => { window.location.assign(location.pathname + location.search + location.hash); }, [location]);
  return <Loading text="Opening the page..." />;
}

export default function App({ def }: { def: AppDef }): ReactElement {
  const { app, routes } = def;
  const [user, setUser] = useState<User>(null);
  const [checking, setChecking] = useState(!!getToken());
  // no connection when the app opened: the app's offline page (if it has one) instead of the sign-in page
  const [offline, setOffline] = useState(false);

  const logout = useCallback(() => { stopRealtime(); setToken(''); setUser(null); }, []);

  useEffect(() => { document.title = 'SmartFarm ' + APP_TITLES[app]; }, [app]);
  useEffect(() => {
    window.addEventListener(LOGOUT_EVENT, logout);
    if (getToken()) {
      // a refused sign-in signs out; a server out of reach keeps the sign-in for when it is back
      api('/auth/me').then((r: { user: User }) => setUser(r.user)).catch((e: ApiError) => {
        if (e && e.status) setToken('');
        else if (def.offline) setOffline(true);
      }).finally(() => setChecking(false));
    }
    return () => window.removeEventListener(LOGOUT_EVENT, logout);
  }, [logout, def]);

  useEffect(() => { if (user) startRealtime(); }, [user]);

  if (checking) return <Loading text="Connecting to the SmartFarm server..." />;
  const Offline = def.offline;
  if (!user && offline && Offline) return (<><main className="main field-standalone"><Offline user={null} standalone /></main><Notifier /></>);
  if (!user) return (<><Login app={app} tagline={def.tagline} onLogin={(u: User) => setUser(u)} /><Notifier /></>);

  const pages = systemPages(user, appSystem(app));
  if (!pages.length) return <NoAppAccess user={user} app={app} onLogout={logout} />;
  const home: string = pages[0].path.split('?')[0];
  const pagesEl = (
    <Switch>
      {routes.map((r) => (
        <Route key={r.path} path={r.path} exact
          render={() => (r.key === null || allowed(user, r.key) ? <r.component user={user} />
            : (r.path === appSystem(app).path && home !== r.path ? <Redirect to={home} /> : <NoAccess />))} />
      ))}
      {/* addresses of the former separate MES app */}
      <Route path="/edit-requests" render={() => <Redirect to="/mes/edit-requests" />} />
      <Route path={['/layout', '/plans', '/weather', '/fulfilment', '/quality', '/power', '/equipment', '/machinery-map', '/irrigation', '/diary', '/orders']}
        render={({ location }) => <Redirect to={'/mes' + location.pathname} />} />
      {/* the simulators of the former CPS app are tabs of Prediction & simulation now */}
      <Route path="/cps/growth" render={() => <Redirect to="/cps/simulation?page=simulation&tab=growth" />} />
      <Route path="/cps/response" render={() => <Redirect to="/cps/simulation?page=simulation&tab=response" />} />
      <Route path="/cps/pests" render={() => <Redirect to="/cps/simulation?page=simulation&tab=pest" />} />
      <Route path="/cps/plan" render={() => <Redirect to="/cps/simulation?page=simulation&tab=plan" />} />
      <Route path="/decision" render={() => <Redirect to="/erp/decision" />} />
      <Route path="/server/migrations" render={() => <Redirect to="/server/database" />} />
      {/* the authorization page of the prototype became ERP authority management */}
      <Route path={['/admin', '/server/admin']} render={() => <Redirect to="/erp/am" />} />
      <Route render={({ location }) => (appOf(location.pathname) !== app ? <OtherApp location={location} /> : <Redirect to={home} />)} />
    </Switch>
  );
  const Frame = def.shell;
  return (
    <BrowserRouter>
      {Frame ? <Frame user={user} onLogout={logout}>{pagesEl}</Frame> : (
        <div className="app">
          <Header user={user} onLogout={logout} app={app} />
          <Nav user={user} app={app} />
          <main className="main">
            <Breadcrumb app={app} />
            {pagesEl}
          </main>
        </div>
      )}
      <Notifier />
    </BrowserRouter>
  );
}
